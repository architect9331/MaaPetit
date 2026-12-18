use chrono::{DateTime, Utc};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::sync::LazyLock;

#[derive(Clone, Copy)]
pub enum FishingMetric {
    Duration,
    Gold,
    Purple,
    GoldEdge,
    Radiant,
    New,
    Escaped,
    Timeouts,
    Eats,
    Unidentified,
}

impl FishingMetric {
    fn key(self) -> &'static str {
        match self {
            Self::Duration => "duration_secs",
            Self::Gold => "gold_rarity_catches",
            Self::Purple => "purple_catches",
            Self::GoldEdge => "gold_catches",
            Self::Radiant => "radiant_catches",
            Self::New => "new_catches",
            Self::Escaped => "escaped",
            Self::Timeouts => "timeouts",
            Self::Eats => "eats",
            Self::Unidentified => "unidentified_catches",
        }
    }
}

#[derive(Clone, Copy)]
pub enum FishingStop {
    Manual,
    Stamina,
    CoopEnergy,
    TimeLimit { minutes: std::num::NonZeroU64 },
}

#[derive(Clone, Copy, Debug)]
pub struct FishingProfitEstimate {
    pub direct_weighted: f64,
    pub soup_strategy_weighted: f64,
    pub soup_net_gain: f64,
    pub priced_count: u64,
}

#[derive(Debug)]
struct PriceInfo {
    sell: [f64; 3],
    quality: u8,
    soup: bool,
}

static AQUATIC_PRICES: LazyLock<HashMap<String, PriceInfo>> = LazyLock::new(|| {
    let mut prices = HashMap::new();
    let Ok(doc) = serde_json::from_str::<Value>(include_str!(
        "../../../../../resource/data/material_prices.json"
    )) else {
        return prices;
    };
    for item in doc["items"].as_array().into_iter().flatten() {
        if item["category"].as_str() != Some("aquatic") {
            continue;
        }
        let Some(name) = item["name"].as_str() else {
            continue;
        };
        let Some(sell_prices) = item["sellPrices"].as_array() else {
            continue;
        };
        let mut sell = [0.0; 3];
        for (index, slot) in sell.iter_mut().enumerate() {
            *slot = sell_prices
                .get(index)
                .or_else(|| sell_prices.last())
                .and_then(Value::as_f64)
                .unwrap_or(0.0);
        }
        prices.insert(
            name.to_owned(),
            PriceInfo {
                sell,
                quality: item["quality"].as_u64().unwrap_or(0) as u8,
                soup: item["cookingTags"]
                    .as_array()
                    .map(|tags| tags.iter().any(|tag| tag.as_str() == Some("any_fish")))
                    .unwrap_or(false),
            },
        );
    }
    prices
});

fn fishing_profit(stats: &SessionStats<'_>) -> Option<FishingProfitEstimate> {
    let fish = stats.agreed("fish")?.as_object()?;
    let radiant = stats.agreed("radiant_fish").and_then(Value::as_object);
    let mut direct = 0.0_f64;
    let mut priced = 0_u64;
    let mut cookable: Vec<(u64, f64)> = Vec::new();
    for (raw_name, raw_qty) in fish {
        let Some(qty) = raw_qty.as_u64() else {
            continue;
        };
        if qty == 0 {
            continue;
        }
        let name = match raw_name.trim() {
            "黄金突额隆头鱼" => "金黄突额隆头鱼",
            "云果的草鱼" => "草鱼",
            trimmed => trimmed,
        };
        let Some(info) = AQUATIC_PRICES.get(name) else {
            continue;
        };
        let radiant_qty = radiant
            .and_then(|map| map.get(raw_name))
            .and_then(Value::as_u64)
            .unwrap_or(0)
            .min(qty);
        let regular = qty - radiant_qty;
        if regular == 0 {
            continue;
        }
        let unit = info.sell[0] * 0.65 + info.sell[1] * 0.30 + info.sell[2] * 0.05;
        direct += regular as f64 * unit;
        priced += regular;
        if info.soup && info.quality == 0 {
            cookable.push((regular, unit));
        }
    }
    if priced == 0 {
        return None;
    }
    cookable.sort_by(|a, b| a.1.total_cmp(&b.1));
    let total_cookable: u64 = cookable.iter().map(|(count, _)| *count).sum();
    let mut leftover = total_cookable % 2;
    let mut cooked_base = 0.0_f64;
    for (count, unit) in cookable {
        let skipped = count.min(leftover);
        leftover -= skipped;
        cooked_base += (count - skipped) as f64 * unit;
    }
    let soup_net_gain = cooked_base * 0.2;
    Some(FishingProfitEstimate {
        direct_weighted: direct,
        soup_strategy_weighted: direct + soup_net_gain,
        soup_net_gain,
        priced_count: priced,
    })
}

#[derive(Debug)]
pub(super) struct SessionStats<'a> {
    copies: Vec<&'a Value>,
}

/// Aggregated facts from a verified set of journal sessions. No raw journal text is exposed.
pub struct FishingReportStats {
    counts: (u64, u64),
    sessions: usize,
    metrics: BTreeMap<&'static str, (Option<u64>, usize)>,
    names: [BTreeMap<String, u64>; 2],
    recognition: (usize, usize),
    stop: Option<(DateTime<Utc>, FishingStop)>,
    started_at: Option<String>,
    profit: Option<FishingProfitEstimate>,
}

impl<'a> SessionStats<'a> {
    pub(super) fn new(entry: &'a Value) -> Self {
        Self {
            copies: vec![entry],
        }
    }

    pub(super) fn add_copy(&mut self, entry: &'a Value) {
        self.copies.push(entry);
    }

    fn agreed(&self, key: &str) -> Option<&Value> {
        let value = &self.copies[0][key];
        self.copies
            .iter()
            .all(|copy| &copy[key] == value)
            .then_some(value)
    }
}

const METRICS: [FishingMetric; 10] = [
    FishingMetric::Duration,
    FishingMetric::Gold,
    FishingMetric::Purple,
    FishingMetric::GoldEdge,
    FishingMetric::Radiant,
    FishingMetric::New,
    FishingMetric::Escaped,
    FishingMetric::Timeouts,
    FishingMetric::Eats,
    FishingMetric::Unidentified,
];

impl FishingReportStats {
    pub(super) fn aggregate<'a>(
        sessions: impl IntoIterator<Item = ((u64, u64), &'a SessionStats<'a>)>,
    ) -> Option<Self> {
        let mut result = Self {
            counts: (0, 0),
            sessions: 0,
            metrics: BTreeMap::new(),
            names: Default::default(),
            recognition: (0, 0),
            stop: None,
            started_at: None,
            profit: None,
        };
        for ((casts, catches), stats) in sessions {
            result.counts.0 = result.counts.0.checked_add(casts)?;
            result.counts.1 = result.counts.1.checked_add(catches)?;
            result.sessions += 1;
            if result.sessions == 1 {
                result.started_at = stats
                    .agreed("started_at")
                    .and_then(Value::as_str)
                    .map(str::to_owned);
                result.profit = fishing_profit(stats);
            } else {
                result.started_at = None;
                result.profit = None;
            }
            let recognition = stats.agreed("record_harvest").and_then(Value::as_bool);
            for metric in METRICS {
                if matches!(metric, FishingMetric::Unidentified) && recognition != Some(true) {
                    continue;
                }
                if let Some(value) = stats.agreed(metric.key()).and_then(Value::as_u64) {
                    let (sum, recorded) =
                        result.metrics.entry(metric.key()).or_insert((Some(0), 0));
                    *sum = sum.and_then(|total| total.checked_add(value));
                    *recorded += 1;
                }
            }
            match recognition {
                Some(true) => {
                    result.recognition.0 += 1;
                    result.add_names(stats, catches)?;
                }
                Some(false) => result.recognition.1 += 1,
                None => (),
            }
            if let Some(stop) = confirmed_stop(stats) {
                if result.stop.as_ref().is_none_or(|prior| stop.0 >= prior.0) {
                    result.stop = Some(stop);
                }
            }
        }
        Some(result)
    }

    fn add_names(&mut self, stats: &SessionStats<'_>, catches: u64) -> Option<()> {
        let (Some(fish), Some(rarity)) = (
            stats.agreed("fish").and_then(Value::as_object),
            stats.agreed("fish_rarity"),
        ) else {
            return Some(());
        };
        for (name, count) in fish {
            // Rarity comes from the agent's classified journal. Accept only short
            // Han display names, which cannot contain markup, URLs or account IDs.
            if name.is_empty()
                || name.chars().count() > 24
                || !name.chars().all(|c| matches!(c, '\u{3400}'..='\u{9fff}'))
            {
                continue;
            }
            let tier = match rarity[name.as_str()].as_str() {
                Some("gold") => 0,
                Some("purple") => 1,
                _ => continue,
            };
            if let Some(count) = count.as_u64().filter(|count| (1..=catches).contains(count)) {
                let sum = self.names[tier].entry(name.to_owned()).or_default();
                *sum = sum.checked_add(count)?;
            }
        }
        Some(())
    }

    pub fn counts(&self) -> (u64, u64) {
        self.counts
    }
    pub fn sessions(&self) -> usize {
        self.sessions
    }
    pub fn started_at(&self) -> Option<&str> {
        self.started_at.as_deref()
    }
    pub fn profit(&self) -> Option<FishingProfitEstimate> {
        self.profit
    }
    pub fn metric(&self, metric: FishingMetric) -> Option<(u64, usize)> {
        let &(sum, recorded) = self.metrics.get(metric.key())?;
        Some((sum?, recorded))
    }
    pub fn recognition(&self) -> (usize, usize) {
        self.recognition
    }
    pub fn stop(&self) -> Option<FishingStop> {
        self.stop.map(|(_, stop)| stop)
    }

    pub fn rare_names(&self, tier: FishingMetric) -> Vec<(&str, u64)> {
        let names = match tier {
            FishingMetric::Gold => &self.names[0],
            FishingMetric::Purple => &self.names[1],
            _ => return Vec::new(),
        };
        let mut names: Vec<_> = names
            .iter()
            .map(|(name, &count)| (name.as_str(), count))
            .collect();
        names.sort_unstable_by_key(|&(name, count)| (std::cmp::Reverse(count), name));
        names
    }
}

fn confirmed_stop(stats: &SessionStats<'_>) -> Option<(DateTime<Utc>, FishingStop)> {
    let ended = stats.agreed("ended_at")?.as_str()?.parse().ok()?;
    let stop = match stats.agreed("stop_reason")?.as_str()? {
        "手动停止" => FishingStop::Manual,
        "体力耗尽" => FishingStop::Stamina,
        "联机生机值已耗尽" => FishingStop::CoopEnergy,
        reason => {
            // FishingStopController records this fixed label with the policy's integer minutes.
            let minutes = reason.strip_prefix("已达到 ")?.strip_suffix(" 分钟")?;
            if !minutes.bytes().all(|byte| byte.is_ascii_digit()) {
                return None;
            }
            FishingStop::TimeLimit {
                minutes: minutes.parse().ok()?,
            }
        }
    };
    Some((ended, stop))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn time_limit_requires_a_positive_integer_and_confirmed_settlement() {
        let entry = |reason: &str| {
            json!({
                "ended_at":"2026-12-16T10:21:56+08:00",
                "stop_reason":reason,
            })
        };
        let recorded = entry("已达到 3 分钟");
        let mut stats = SessionStats::new(&recorded);
        assert!(
            matches!(confirmed_stop(&stats), Some((_, FishingStop::TimeLimit { minutes })) if minutes.get() == 3)
        );

        let conflicting = entry("已达到 4 分钟");
        stats.add_copy(&conflicting);
        assert!(confirmed_stop(&stats).is_none());
        for reason in [
            "已达到 0 分钟",
            "已达到 +3 分钟",
            "已达到 3 分钟\n额外文本",
            "已达到 18446744073709551616 分钟",
        ] {
            assert!(confirmed_stop(&SessionStats::new(&entry(reason))).is_none());
        }
        let unfinished = json!({"stop_reason":"已达到 3 分钟"});
        assert!(confirmed_stop(&SessionStats::new(&unfinished)).is_none());
    }
}
