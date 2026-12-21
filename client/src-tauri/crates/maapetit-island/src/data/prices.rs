use super::{n, s, tr};
use serde_json::Value;

struct Row {
    name: String,
    rank: u8,
    count: u64,
    cook: u64,
    unit: f64,
    total: Option<f64>,
}
pub(super) fn number(v: u64, lang: &str) -> String {
    let sep = if lang == "vi-VN" { '.' } else { ',' };
    let text = v.to_string();
    let mut result = String::new();
    for (i, c) in text.chars().enumerate() {
        if i != 0 && (text.len() - i).is_multiple_of(3) {
            result.push(sep)
        }
        result.push(c)
    }
    result
}
pub(super) fn lookup<'a>(c: &'a Value, name: &str) -> &'a Value {
    let key = name.trim();
    if let Some(item) = c["prices"].get(key) {
        return item;
    }
    let normalized: String = key
        .chars()
        .map(|ch| {
            c["variants"][ch.to_string()]
                .as_str()
                .and_then(|v| v.chars().next())
                .unwrap_or(ch)
        })
        .collect();
    &c["prices"][c["aliases"][&normalized].as_str().unwrap_or(&normalized)]
}
fn items(doc: &Value) -> impl Iterator<Item = (&String, &Value)> {
    doc["fish"]
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(_, qty)| qty.as_u64().unwrap_or_default() > 0)
}
pub(super) fn history(doc: &Value, c: &Value) -> f64 {
    items(doc)
        .map(|(name, q)| {
            (n(lookup(c, name), "book") * 0.8 * q.as_f64().unwrap_or_default()).round()
        })
        .sum()
}
pub(super) fn estimate(doc: &Value, day: &Value, c: &Value) -> (String, Vec<String>) {
    let mut rows = vec![];
    let mut priced = false;
    let lang = s(c, "lang");
    for (name, q) in items(doc) {
        let item = lookup(c, name);
        let qty = q.as_u64().unwrap_or_default();
        let rarity = item["rarity"]
            .as_str()
            .or(doc["fish_rarity"][name].as_str())
            .or(day["fish_rarity"][name].as_str())
            .unwrap_or_default();
        let rank = match rarity {
            "gold" => 0,
            "purple" => 1,
            _ => 2,
        };
        let radiant = qty.min(doc["radiant_fish"][name].as_u64().unwrap_or_default());
        let regular = qty - radiant;
        let sell = if c["sellRadiant"] == true { radiant } else { 0 };
        let unit = (0..3)
            .map(|i: usize| {
                item["prices"][i].as_f64().unwrap_or_default()
                    * c["weights"][i].as_f64().unwrap_or_default()
            })
            .sum::<f64>();
        let total = item["prices"][2].as_f64().map(|max| {
            priced |= regular + sell > 0;
            regular as f64 * unit + sell as f64 * max
        });
        let cook = if item["soup"] == true && (rank == 2 || c["all"] == true) {
            regular
        } else {
            0
        };
        rows.push(Row {
            name: item["name"].as_str().unwrap_or(name).to_owned(),
            rank,
            count: qty,
            cook,
            unit,
            total,
        });
    }
    if rows.iter().map(|r| r.cook as u128).sum::<u128>() % 2 == 1 {
        if let Some(low) = rows
            .iter_mut()
            .filter(|r| r.cook > 0)
            .min_by(|a, b| a.unit.total_cmp(&b.unit))
        {
            low.cook -= 1;
        }
    }
    let mut sum = 0.;
    for row in &mut rows {
        if let Some(v) = &mut row.total {
            *v += row.cook as f64 * row.unit * (n(c, "multiplier").clamp(1., 5.) - 1.);
            sum += *v;
        }
    }
    rows.sort_by(|a, b| {
        a.rank
            .cmp(&b.rank)
            .then(b.count.cmp(&a.count))
            .then_with(|| {
                b.total
                    .partial_cmp(&a.total)
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
    });
    let rows = rows
        .into_iter()
        .take(512)
        .map(|r| {
            format!(
                "{}   ·   × {}{}",
                r.name,
                r.count,
                r.total
                    .map(|v| format!("   ·   ≈{}", number(v.round() as u64, lang)))
                    .unwrap_or_default()
            )
        })
        .collect();
    (
        if priced {
            format!("≈{}", number(sum.round() as u64, lang))
        } else {
            tr(c, "unpriced").to_owned()
        },
        rows,
    )
}
