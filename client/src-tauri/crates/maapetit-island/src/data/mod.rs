//! Read-only projection. No account identifiers or ledger documents in the output.
use chrono::{DateTime, Duration, Timelike, Utc};
use serde_json::{json, Value};
mod analysis;
pub mod live;
mod prices;

#[derive(Default, serde::Serialize, Debug, Clone, Copy, PartialEq, Eq)]
pub struct Selection {
    pub tab: u8,
    pub mode: u8,
    pub b: u64,
    pub scope: u32,
    pub goal: u8,
    pub view: u32,
    pub today: bool,
}
fn n(v: &Value, k: &str) -> f64 {
    v[k].as_f64().unwrap_or_default().max(0.)
}
fn s<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or_default()
}
fn tr<'a>(w: &'a Value, k: &str) -> &'a str {
    s(w, k)
}
fn rate(c: f64, d: f64) -> f64 {
    if d >= 30. {
        (36000. * c / d).round() / 10.
    } else {
        0.
    }
}
fn stamp(row: &Value, day: &str) -> (i64, String) {
    if let Ok(t) = DateTime::parse_from_rfc3339(s(row, "started_at")) {
        (
            t.timestamp_millis(),
            (t.with_timezone(&Utc) + Duration::hours(8))
                .format("%m-%d %H:%M")
                .to_string(),
        )
    } else {
        (0, format!("{} --:--", day.get(5..).unwrap_or(day)))
    }
}
fn version(row: &Value) -> String {
    let raw = s(row, "app_version").trim().trim_start_matches(['v', 'V']);
    if raw.is_empty() {
        String::new()
    } else {
        format!("v{raw}")
    }
}
pub fn game_day(now: DateTime<Utc>) -> String {
    (now + Duration::hours(2)).format("%Y-%m-%d").to_string()
}
pub fn owned<'a>(doc: &'a Value, run: &str) -> Option<&'a Value> {
    let rows = doc["sessions"].as_array()?;
    rows.iter()
        .rev()
        .find(|r| s(&r["meta"], "maa_run_id") == run)
        .or_else(|| {
            let mut live = rows.iter().filter(|r| r["status"] == "running");
            let a = live.next()?;
            (live.next().is_none()
                && s(&a["meta"], "maa_run_id").is_empty()
                && n(a, "revision") == 0.)
                .then_some(a)
        })
}
fn pick<'a>(days: &'a Value, day: &str, run: Option<&str>) -> Option<(&'a str, &'a Value)> {
    let docs = days.as_object()?;
    if let Some(run) = run {
        let (k, doc) = docs.get_key_value(day)?;
        return Some((k, owned(doc, run)?));
    }
    docs.iter()
        .flat_map(|(k, d)| {
            d["sessions"]
                .as_array()
                .into_iter()
                .flatten()
                .map(move |r| (k.as_str(), r))
        })
        .filter(|(_, r)| n(r, "casts") > 0. || n(r, "catches") > 0.)
        .max_by_key(|(k, r)| (r["status"] == "running", *k == day, s(r, "started_at")))
}
fn hourly(doc: &Value, today: bool) -> Vec<[f64; 5]> {
    let mut bins = [[0.; 3]; 24];
    let buckets = |v: &Value| {
        v["hourly"]
            .as_object()
            .into_iter()
            .flatten()
            .filter_map(|(k, b)| {
                let h = k.parse::<usize>().ok()?;
                (h < 24).then_some((h, n(b, "catches"), n(b, "active_secs")))
            })
            .collect::<Vec<_>>()
    };
    let daily = buckets(doc);
    for &(h, c, d) in &daily {
        bins[h] = [c, d, 0.]
    }
    let rows: Vec<_> = if today {
        doc["sessions"].as_array().into_iter().flatten().collect()
    } else {
        vec![doc]
    };
    for row in rows {
        let mut hours = buckets(row);
        if hours.is_empty() {
            let mut left = n(row, "duration_secs").min(86400.);
            let mut hits = n(row, "catches");
            let Ok(start) = DateTime::parse_from_rfc3339(s(row, "started_at")) else {
                continue;
            };
            let mut at = start.timestamp() + 28800;
            if left == 0. && hits > 0. {
                hours.push((at.rem_euclid(86400) as usize / 3600, hits, 0.));
            }
            while left > 0. {
                let d = left.min((3600 - at.rem_euclid(3600)) as f64);
                let c = (hits * d / left).round().min(hits);
                hours.push((at.rem_euclid(86400) as usize / 3600, c, d));
                left -= d;
                hits -= c;
                at += d as i64;
            }
        }
        let weight = |c: f64, d: f64| if d > 0. { d } else { c };
        let sum = hours.iter().map(|&(_, c, d)| weight(c, d)).sum::<f64>();
        let fails = n(row, "escaped") + n(row, "timeouts");
        let mut remaining = fails;
        for (i, &(h, c, d)) in hours.iter().enumerate() {
            if daily.is_empty() {
                bins[h][0] += c;
                bins[h][1] += d
            }
            let part = if i + 1 == hours.len() {
                remaining
            } else {
                (fails * weight(c, d) / sum.max(1.)).round().min(remaining)
            };
            bins[h][2] += part;
            remaining -= part;
        }
    }
    let (mut hits, mut seconds) = (0., 0.);
    (6..30)
        .filter_map(|i| {
            let h = i % 24;
            let [c, d, f] = bins[h];
            if c + d == 0. {
                return None;
            }
            hits += c;
            seconds += d;
            Some([h as f64, rate(c, d), rate(hits, seconds), c, f])
        })
        .collect()
}
fn delta(days: &Value, row: &Value) -> String {
    let speed = rate(n(row, "catches"), n(row, "duration_secs"));
    if speed <= 0. {
        return String::new();
    }
    let mut sum = [[0.; 2]; 2];
    for other in days
        .as_object()
        .into_iter()
        .flatten()
        .flat_map(|(_, v)| v["sessions"].as_array().into_iter().flatten())
    {
        let (d, c) = (n(other, "duration_secs"), n(other, "catches"));
        if std::ptr::eq(other, row) || d < 30. || c <= 0. {
            continue;
        }
        let idx = usize::from(row["mode"] != other["mode"]);
        sum[idx][0] += c;
        sum[idx][1] += d;
    }
    let [hits, d] = if sum[0][0] > 0. { sum[0] } else { sum[1] };
    if hits == 0. {
        return String::new();
    }
    let diff = ((speed * d / (hits * 3600.) - 1.) * 1000.).round() / 10.;
    format!("较均{}{diff:.1}%", if diff > 0. { "+" } else { "" })
}
pub fn project(
    response: &Value,
    c: &Value,
    sel: Selection,
    run: Option<&str>,
    active: bool,
    now: DateTime<Utc>,
) -> Value {
    let w = &c["words"];
    let l = |k: &str| s(w, k);
    let today = sel.today;
    let day = game_day(now);
    let days = &response["stats"]["days"];
    let days = if run.is_some() && pick(days, &day, run).is_none() {
        &Value::Null
    } else {
        days
    };
    let (dk, row) = pick(days, &day, run).unwrap_or((&day, &Value::Null));
    let daily = &days[if today { &day } else { dk }];
    let doc = if today { daily } else { row };
    let summary = if today { &daily["summary"] } else { doc };
    let hits = n(summary, "catches") as u64;
    let casts = n(summary, "casts") as u64;
    let (income, mut rows) = prices::estimate(doc, daily, c);
    if rows.is_empty() {
        rows.push(l(if today { "emptyToday" } else { "emptySession" }).into())
    }
    let hourly = hourly(doc, today);
    let hour = (now.hour() + 8) % 24;
    let at = |h: u32| hourly.iter().find(|v| v[0] == h as f64).map(|v| v[1]);
    let seconds = n(row, "duration_secs").round() as u64;
    let primary = if today {
        let running = daily["sessions"]
            .as_array()
            .and_then(|rows| rows.iter().rev().find(|r| r["status"] == "running"));
        let modes = &summary["by_mode"];
        if let Some(session) = running {
            modes.get(s(session, "mode")).unwrap_or(session)
        } else {
            modes
                .as_object()
                .and_then(|m| m.values().max_by_key(|v| n(v, "catches") as u64))
                .unwrap_or(summary)
        }
    } else {
        row
    };
    let base = rate(n(primary, "catches"), n(primary, "duration_secs"));
    let actual = if today {
        at((hour + 23) % 24).unwrap_or(base)
    } else {
        base
    };
    let estimated = if today {
        at(hour).unwrap_or(base)
    } else {
        at(hour)
            .filter(|_| dk == day)
            .or_else(|| hourly.last().map(|x| x[1]))
            .unwrap_or(base)
    };
    let speed = |a: f64| {
        format!(
            "{}{}",
            if a > 0. {
                format!("{a:.1}")
            } else {
                "—".into()
            },
            l("perHour")
        )
    };
    let mode = l(match s(row, "mode") {
        "coastal" => "modeShortCoastal",
        "bazaar_bridge" => "modeShortBridge",
        "inland_lake" => "modeShortLake",
        "assist" => "modeShortAssist",
        _ => "modeShortSpot",
    });
    let title = if today {
        format!(
            "今日累计 · {}场",
            summary["sessions"]
                .as_u64()
                .unwrap_or_else(|| daily["sessions"].as_array().map_or(0, |v| v.len() as u64))
        )
    } else if row.is_null() {
        "本次自动化待开始".into()
    } else {
        let stamp = stamp(row, dk).1;
        let time = if dk == day {
            stamp.split_whitespace().last().unwrap_or("--:--")
        } else {
            &stamp
        };
        let duration = if seconds >= 3600 {
            format!("{}:{:02}", seconds / 3600, seconds % 3600 / 60)
        } else if seconds >= 60 {
            l("durationMinutes").replace("{{count}}", &(seconds / 60).to_string())
        } else {
            l("durationSeconds").replace("{{count}}", &seconds.to_string())
        };
        format!("{mode} · {time} · {duration}")
    };
    let trend = &hourly[hourly.len().saturating_sub(10)..];
    let last = &doc["last_catch"];
    let raw = s(last, "name");
    let item = prices::lookup(c, raw);
    let name = item["name"].as_str().unwrap_or(raw);
    let rare = last["radiant"] == true
        || matches!(
            last["rarity"].as_str().or(item["rarity"].as_str()),
            Some("purple" | "gold")
        );
    let detail = if active {
        format!(
            "{}  {}",
            l("liveWaitingFrame").replace("{{mode}}", mode),
            if casts == 0 {
                l("liveConnecting").into()
            } else {
                l("castOrdinal").replace("{{n}}", &casts.to_string())
            }
        )
    } else {
        let hint = if s(last, "name").is_empty() {
            l("liveIdleHint").to_string()
        } else {
            l("liveLastCatch").replace("{{name}}", name).replace(
                "{{time}}",
                &DateTime::parse_from_rfc3339(s(last, "time"))
                    .map(|v| {
                        (v.to_utc() + Duration::hours(8))
                            .format("%H:%M")
                            .to_string()
                    })
                    .unwrap_or_else(|_| "--:--".into()),
            )
        };
        format!(
            "{}  {}",
            hint,
            l("liveCatchCount").replace("{{count}}", &hits.to_string())
        )
    };
    json!({"scene":"fish","width":484,"height":115,"opacity":0.94,"theme":c["theme"],"today":today,"locked":false,"show_dot":false,"danger":false,
 "session":title,"version":version(row),"delta":delta(days,row),"more":c["more"],"status":l(if active{"liveFishing"}else{"liveIdle"}),"detail":detail,
 "accent":if active{0x38bdf8}else{0x94a3b8},"progress":if active{0.35}else{0.},
 "labels":[l("caughtLabel"),l("actualEfficiency"),l("estimatedEfficiency"),l("estimatedIncome")],
 "values":[format!("{}{}",prices::number(hits,s(c,"lang")),l("countUnit")),speed(actual),speed(estimated),income],
 "tabs":[{"title":l(if today{"speciesToday"}else{"speciesSession"}),"rows":rows}],
 "catchNotice":{"owner":format!("{}:{}",today,s(row,"started_at")),"count":hits,"label":if rare{name}else{""}},
 "trendTitle":l("trendTitle"),"trendEmpty":l("trendEmpty"),"perHour":l("perHour"),"trend":trend,"trendLabels":[l("seriesActual"),l("seriesEst"),l("seriesCatches"),l("seriesFails")],"analysis":analysis::panel(days,c,sel)})
}

impl Selection {
    pub fn change(&mut self, index: usize) {
        match (self.tab, index) {
            (_, 0..=3) => self.tab = index as u8,
            (3, 4) => {
                self.scope = self.scope.wrapping_add(1);
                self.view = 0;
            }
            (3, 5) => self.goal ^= 1,
            (3, 6) => self.view = self.view.wrapping_add(1),
            (1 | 2, 4) => {
                self.mode = (self.mode + 1) % 6;
                self.b = 0;
            }

            _ => {}
        }
    }
}

#[cfg(test)]
mod tests;
