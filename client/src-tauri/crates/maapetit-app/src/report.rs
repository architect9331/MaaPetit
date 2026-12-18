use chrono::{DateTime, TimeZone};
use maapetit_account::{FishingMetric as Metric, FishingReportStats, FishingStop};
use maapetit_maa::RunTrigger as Trigger;

#[derive(Clone, Copy)]
pub enum ReportOutcome {
    Completed,
    Failed,
    Stopped,
    Rejected,
    Coastal,
    InlandLake,
}

/// Safe inputs for outbound notification and future on-demand reports.
pub struct RunReport {
    outcome: ReportOutcome,
    trigger: Trigger,
    start: i64,
    end: i64,
    expected: usize,
    succeeded: Vec<usize>,
    failed: Vec<usize>,
}

impl RunReport {
    pub fn new(outcome: ReportOutcome, trigger: Trigger, start: i64, end: i64) -> Self {
        Self {
            outcome,
            trigger,
            start,
            end,
            expected: 0,
            succeeded: Vec::new(),
            failed: Vec::new(),
        }
    }

    pub fn with_jobs(mut self, expected: usize, succeeded: Vec<usize>, failed: Vec<usize>) -> Self {
        self.expected = expected;
        self.succeeded = succeeded;
        self.failed = failed;
        self
    }

    /// Return one title and plain-text body. Callers own eligibility and delivery.
    pub fn render<T: TimeZone>(
        &self,
        zone: &T,
        language: Option<&str>,
        detailed: bool,
        include_fishing: bool,
        fishing: Option<&FishingReportStats>,
    ) -> (String, String) {
        let mut lines = ReportLines::default();
        let title = self.render_into(
            zone,
            language,
            detailed,
            include_fishing,
            fishing,
            &mut lines,
        );
        (title, lines.plain.join("\n"))
    }

    pub(super) fn render_delivery<T: TimeZone>(
        &self,
        zone: &T,
        language: Option<&str>,
        detailed: bool,
        include_fishing: bool,
        fishing: Option<&FishingReportStats>,
        qq_markdown: bool,
    ) -> (String, String, Option<String>) {
        let custom_layout = qq_markdown
            && detailed
            && include_fishing
            && fishing.is_some()
            && matches!(
                self.outcome,
                ReportOutcome::Completed | ReportOutcome::Failed | ReportOutcome::Stopped
            );
        let mut lines = ReportLines {
            qq: custom_layout.then(Vec::new),
            ..ReportLines::default()
        };
        let title = self.render_into(
            zone,
            language,
            detailed,
            include_fishing,
            fishing,
            &mut lines,
        );
        let markdown = lines.qq.map(|qq| {
            maapetit_notification::report_markdown(&format!("🎣 {title}"), &qq.join("\n"))
        });
        (title, lines.plain.join("\n"), markdown)
    }

    fn render_into<T: TimeZone>(
        &self,
        zone: &T,
        language: Option<&str>,
        detailed: bool,
        include_fishing: bool,
        fishing: Option<&FishingReportStats>,
        lines: &mut ReportLines,
    ) -> String {
        let text = Text {
            zh: matches!(language, None | Some("system" | "zh-CN" | "zh-TW")),
        };
        let start = DateTime::from_timestamp_millis(self.start)
            .map(|time| time.with_timezone(zone).naive_local());
        let end = DateTime::from_timestamp_millis(self.end)
            .map(|time| time.with_timezone(zone).naive_local());
        let date = start.as_ref().map(|time| time.format("%m-%d").to_string());
        let progress_start = start
            .as_ref()
            .map(|time| time.format("%H:%M:%S").to_string());
        let source = match self.trigger {
            Trigger::Manual => text.get("手动", "Manual"),
            Trigger::Schedule => text.get("定时", "Scheduled"),
            Trigger::Startup => text.get("自启动", "Startup"),
        };
        let status = match self.outcome {
            ReportOutcome::Completed => text.get("运行完成", "Completed"),
            ReportOutcome::Failed => text.get("任务失败", "Failed"),
            ReportOutcome::Stopped => text.get("已停止", "Stopped"),
            ReportOutcome::Rejected => match self.trigger {
                Trigger::Schedule => text.get("定时启动未完成", "Scheduled start failed"),
                _ => text.get("启动未完成", "Start failed"),
            },
            ReportOutcome::Coastal => text.get("海岸巡逻进度", "Coastal fishing progress"),
            ReportOutcome::InlandLake => text.get("鱼塘钓鱼进度", "Inland lake fishing progress"),
        };
        let title = match date {
            Some(date) => format!("{date} · {source} · {status}"),
            None => format!("{source} · {status}"),
        };
        let seconds = self.end.saturating_sub(self.start).max(0) as u64 / 1000;
        let elapsed = text.duration(seconds);
        let time_line = match (start, end) {
            (Some(start), Some(end)) => {
                let first = start.format("%H:%M");
                let last = end.format(if start.date() == end.date() {
                    "%H:%M"
                } else {
                    "%m-%d %H:%M"
                });
                if text.zh {
                    format!("{first} 至 {last}（约 {elapsed}）")
                } else {
                    format!("{first} to {last} (about {elapsed})")
                }
            }
            _ => elapsed,
        };
        lines.prefix("🕛", time_line);
        self.jobs(text, detailed, lines);
        let progress = matches!(
            self.outcome,
            ReportOutcome::Coastal | ReportOutcome::InlandLake
        );
        if include_fishing && !matches!(self.outcome, ReportOutcome::Rejected) {
            match fishing {
                Some(stats) => text.fishing(
                    self.outcome,
                    stats,
                    progress,
                    detailed,
                    progress_start.as_deref(),
                    lines,
                ),
                None if progress => lines.push(
                    text.get(
                        "钓鱼统计暂不可用",
                        "Fishing statistics are temporarily unavailable",
                    )
                    .into(),
                ),
                None => (),
            }
        }
        let sign_off = text.get("MaaPetit敬上", "MaaPetit");
        lines.with_qq(sign_off.into(), |line| format!("\n{line}"));
        title
    }

    fn jobs(&self, text: Text, detailed: bool, lines: &mut ReportLines) {
        if matches!(self.outcome, ReportOutcome::Rejected) {
            if detailed {
                lines.push(
                    text.get(
                        "请在本地检查配置和运行状态",
                        "Check configuration and run state locally",
                    )
                    .into(),
                );
            }
            return;
        }
        if self.expected == 0 {
            return;
        }
        let passed = self.succeeded.len();
        let failed = self.failed.len();
        lines.push(if detailed {
            if text.zh {
                format!("已确认成功 {passed} 项 · 失败 {failed} 项")
            } else {
                format!("Confirmed succeeded {passed} · Failed {failed}")
            }
        } else {
            format!(
                "{} {passed}/{}",
                text.get("成功", "Succeeded"),
                self.expected
            )
        });
        if detailed && passed > 0 {
            lines.prefix(
                "✅",
                text.jobs("成功任务", "Succeeded jobs", &self.succeeded, 10),
            );
        }
        if failed > 0 {
            lines.push(text.jobs("失败任务", "Failed jobs", &self.failed, 5));
        }
        if detailed && matches!(self.outcome, ReportOutcome::Failed) {
            if passed + failed < self.expected {
                lines.push(
                    text.get("部分任务未取得最终结果", "Some jobs have no final result")
                        .into(),
                );
            }
            lines.push(
                text.get("请在本地检查运行记录", "Check the local run history")
                    .into(),
            );
        }
    }
}

#[derive(Default)]
struct ReportLines {
    plain: Vec<String>,
    qq: Option<Vec<String>>,
}

fn catches_per_hour(catches: u64, duration_secs: u64) -> Option<String> {
    if catches == 0 || duration_secs < 30 {
        return None;
    }
    let rate = (catches as f64 * 3600.0 / duration_secs as f64 * 10.0).round() / 10.0;
    Some(if (rate - rate.trunc()).abs() < 1e-9 {
        format!("{}", rate as u64)
    } else {
        format!("{rate:.1}")
    })
}

fn format_integer(value: u64) -> String {
    let raw = value.to_string();
    let mut formatted = String::with_capacity(raw.len() + raw.len() / 3);
    for (index, digit) in raw.chars().enumerate() {
        if index > 0 && (raw.len() - index).is_multiple_of(3) {
            formatted.push(',');
        }
        formatted.push(digit);
    }
    formatted
}

impl ReportLines {
    fn push(&mut self, line: String) {
        self.with_qq(line, str::to_owned);
    }

    fn prefix(&mut self, icon: &str, line: String) {
        self.with_qq(line, |line| format!("{icon} {line}"));
    }

    fn with_qq(&mut self, line: String, decorate: impl FnOnce(&str) -> String) {
        if let Some(qq) = self.qq.as_mut() {
            qq.push(decorate(&line));
        }
        self.plain.push(line);
    }
}

#[derive(Clone, Copy)]
struct Text {
    zh: bool,
}

impl Text {
    fn get(self, zh: &'static str, en: &'static str) -> &'static str {
        if self.zh {
            zh
        } else {
            en
        }
    }

    fn duration(self, seconds: u64) -> String {
        let mut parts = Vec::new();
        for (value, unit) in [
            (seconds / 3600, self.get("小时", "h")),
            (seconds % 3600 / 60, self.get("分钟", "min")),
            (seconds % 60, self.get("秒", "s")),
        ] {
            if value > 0 {
                parts.push(format!("{value} {unit}"));
            }
        }
        if parts.is_empty() {
            return self.get("0 秒", "0 s").into();
        }
        parts.join(" ")
    }

    fn jobs(self, zh: &'static str, en: &'static str, jobs: &[usize], limit: usize) -> String {
        let list = jobs
            .iter()
            .take(limit)
            .map(|i| format!("#{i}"))
            .collect::<Vec<_>>()
            .join(self.get("、", ", "));
        let left = self.remaining(jobs.len().saturating_sub(limit));
        format!("{} {list}{left}", self.get(zh, en))
    }

    fn remaining(self, count: usize) -> String {
        if count == 0 {
            return String::new();
        }
        if self.zh {
            format!("（另 {count} 项）")
        } else {
            format!(" ({count} more)")
        }
    }

    fn metric(self, stats: &FishingReportStats, metric: Metric, label: &str) -> String {
        let Some((value, recorded)) = stats.metric(metric) else {
            return format!("{label} {}", self.get("未记录", "unrecorded"));
        };
        let value = if matches!(metric, Metric::Duration) {
            self.duration(value)
        } else {
            value.to_string()
        };
        let total = stats.sessions();
        let coverage = if recorded == total {
            String::new()
        } else if self.zh {
            format!("（仅 {recorded}/{total} 场有记录）")
        } else {
            format!(" ({recorded}/{total} sessions recorded)")
        };
        format!("{label} {value}{coverage}")
    }

    fn fishing(
        self,
        outcome: ReportOutcome,
        stats: &FishingReportStats,
        progress: bool,
        detailed: bool,
        fallback_start: Option<&str>,
        lines: &mut ReportLines,
    ) {
        if progress {
            self.fishing_progress(outcome, stats, fallback_start, lines);
            return;
        }
        let (casts, catches) = stats.counts();
        if !progress {
            let heading = self.get("钓鱼小结", "Fishing summary");
            let count = stats.sessions();
            lines.prefix(
                "🦈",
                if !detailed {
                    heading.into()
                } else if self.zh {
                    format!("{heading} · {count} 场")
                } else {
                    format!("{heading} · Sessions {count}")
                },
            );
        }
        let duration = self.metric(
            stats,
            Metric::Duration,
            self.get("钓鱼用时", "Fishing time"),
        );
        let scope = if progress && detailed {
            self.get("本场累计 · ", "Session total · ")
        } else {
            ""
        };
        lines.push(if self.zh {
            format!("{scope}{duration} · 抛竿 {casts} 次 · 渔获 {catches} 条")
        } else {
            format!("{scope}{duration} · Casts {casts} · Catches {catches}")
        });
        let tiers = [
            (Metric::Gold, self.get("金品质", "Gold quality")),
            (Metric::Purple, self.get("紫品质", "Purple quality")),
        ];
        let mut quality: Vec<_> = tiers
            .iter()
            .map(|&(metric, label)| self.metric(stats, metric, label))
            .collect();
        if detailed {
            quality.push(self.metric(stats, Metric::Radiant, self.get("炫彩", "Radiant")));
            quality.push(self.metric(stats, Metric::GoldEdge, self.get("金边", "Gold border")));
            quality.push(self.metric(stats, Metric::New, self.get("新鱼种", "New species")));
        }
        lines.push(quality.join(" · "));
        if !detailed {
            return;
        }
        lines.push(format!(
            "{} · {}",
            self.metric(stats, Metric::Escaped, self.get("逃脱", "Escaped")),
            self.metric(stats, Metric::Timeouts, self.get("超时", "Timeouts"))
        ));
        self.recognition(stats, tiers, lines);
        if let Some(reason) = stats.stop().filter(|_| !progress) {
            let reason = match reason {
                FishingStop::Manual => self.get("手动停止", "Manually stopped").into(),
                FishingStop::Stamina => self.get("体力耗尽", "Stamina depleted").into(),
                FishingStop::CoopEnergy => {
                    self.get("联机生机值已耗尽", "Co-op energy depleted").into()
                }
                FishingStop::TimeLimit { minutes } if self.zh => format!("已达到 {minutes} 分钟"),
                FishingStop::TimeLimit { minutes } => format!("Time limit reached ({minutes} min)"),
            };
            lines.with_qq(
                format!(
                    "{} · {reason}",
                    self.get("钓鱼停止原因", "Fishing stop reason")
                ),
                |_| format!("⏹️ {} · {reason}", self.get("停止原因", "Stop reason")),
            );
        }
    }

    fn fishing_progress(
        self,
        outcome: ReportOutcome,
        stats: &FishingReportStats,
        fallback_start: Option<&str>,
        lines: &mut ReportLines,
    ) {
        let (casts, catches) = stats.counts();
        let started = stats
            .started_at()
            .and_then(|value| DateTime::parse_from_rfc3339(value).ok())
            .map(|time| time.format("%H:%M:%S").to_string())
            .or_else(|| fallback_start.map(str::to_owned))
            .unwrap_or_else(|| "--:--:--".to_owned());
        let running = self.get("进行中", "In progress");
        let mode = match outcome {
            ReportOutcome::Coastal => self.get("海岸巡逻", "Coastal fishing"),
            ReportOutcome::InlandLake => self.get("鱼塘钓鱼", "Inland lake fishing"),
            _ => "",
        };
        lines.push(if mode.is_empty() {
            format!("{started} - {running}")
        } else {
            format!("{started} - {running} · {mode}")
        });
        lines.push(if self.zh {
            if casts > 0 {
                format!("钓获 {catches} 条 / 抛竿 {casts} 次 · {running}")
            } else {
                format!("钓获 {catches} 条 · {running}")
            }
        } else if casts > 0 {
            format!("{catches} caught / {casts} casts · {running}")
        } else {
            format!("{catches} caught · {running}")
        });
        let seconds = stats
            .metric(Metric::Duration)
            .map(|(value, _)| value)
            .unwrap_or(0);
        let mut timing = if self.zh {
            format!("耗时 {}", self.web_duration(seconds))
        } else {
            format!("Elapsed {}", self.web_duration(seconds))
        };
        if let Some(rate) = catches_per_hour(catches, seconds) {
            timing.push_str(&if self.zh {
                format!(" · 效率 {rate} 条/时")
            } else {
                format!(" · Rate {rate} /h")
            });
        }
        lines.push(timing);
        let mut quality = Vec::new();
        if let Some(profit) = stats.profit() {
            if profit.priced_count > 0 {
                let direct = format_integer(profit.direct_weighted.round() as u64);
                let mut text = if self.zh {
                    format!("估约 {direct} 碎钱")
                } else {
                    format!("Est. {direct} coins")
                };
                if profit.soup_net_gain > 0.0 {
                    let soup = format_integer(profit.soup_strategy_weighted.round() as u64);
                    text.push_str(&if self.zh {
                        format!("（煮汤 {soup}）")
                    } else {
                        format!(" (soup {soup})")
                    });
                }
                quality.push(text);
            }
        }
        let count_metric = |metric: Metric| {
            stats
                .metric(metric)
                .map(|(value, _)| value)
                .unwrap_or(0)
        };
        let gold = count_metric(Metric::Gold);
        if gold > 0 {
            quality.push(if self.zh {
                format!("金色 {gold} 条")
            } else {
                format!("Gold {gold}")
            });
        }
        let purple = count_metric(Metric::Purple);
        if purple > 0 {
            quality.push(if self.zh {
                format!("紫色 {purple} 条")
            } else {
                format!("Purple {purple}")
            });
        }
        if !quality.is_empty() {
            lines.push(quality.join(" · "));
        }
        let mut extras = Vec::new();
        let radiant = count_metric(Metric::Radiant);
        if radiant > 0 {
            extras.push(if self.zh {
                format!("焕彩 {radiant} 条")
            } else {
                format!("Radiant {radiant}")
            });
        }
        let gold_edge = count_metric(Metric::GoldEdge);
        if gold_edge > 0 {
            extras.push(if self.zh {
                format!("金边 {gold_edge} 条")
            } else {
                format!("Gold border {gold_edge}")
            });
        }
        let fresh = count_metric(Metric::New);
        if fresh > 0 {
            extras.push(if self.zh {
                format!("新图鉴 {fresh} 次")
            } else {
                format!("New handbook {fresh}")
            });
        }
        let eats = count_metric(Metric::Eats);
        if eats > 0 {
            extras.push(if self.zh {
                format!("进食 {eats} 次")
            } else {
                format!("Ate {eats}")
            });
        }
        let escaped = count_metric(Metric::Escaped);
        if escaped > 0 {
            extras.push(if self.zh {
                format!("跑鱼 {escaped} 次")
            } else {
                format!("Escaped {escaped}")
            });
        }
        let timeouts = count_metric(Metric::Timeouts);
        if timeouts > 0 {
            extras.push(if self.zh {
                format!("超时 {timeouts} 次")
            } else {
                format!("Timeouts {timeouts}")
            });
        }
        if !extras.is_empty() {
            lines.push(extras.join(" · "));
        }
    }

    fn web_duration(self, seconds: u64) -> String {
        if seconds < 60 {
            return if self.zh {
                format!("{seconds} 秒")
            } else {
                format!("{seconds} s")
            };
        }
        let total_minutes = ((seconds as f64 / 60.0).round() as u64).max(1);
        let hours = total_minutes / 60;
        let minutes = total_minutes % 60;
        if hours == 0 {
            if self.zh {
                format!("{minutes} 分钟")
            } else {
                format!("{minutes} min")
            }
        } else if minutes == 0 {
            if self.zh {
                format!("{hours} 小时")
            } else {
                format!("{hours} h")
            }
        } else if self.zh {
            format!("{hours} 小时 {minutes} 分钟")
        } else {
            format!("{hours} h {minutes} min")
        }
    }

    fn recognition(
        self,
        stats: &FishingReportStats,
        tiers: [(Metric, &str); 2],
        lines: &mut ReportLines,
    ) {
        let mut remaining = 10;
        for ((tier, label), icon) in tiers.into_iter().zip(["🟡", "🟣"]) {
            let names = stats.rare_names(tier);
            if names.is_empty() {
                continue;
            }
            let shown = names.len().min(remaining);
            remaining -= shown;
            let list = names
                .iter()
                .take(shown)
                .map(|(name, count)| format!("{name} ×{count}"))
                .collect::<Vec<_>>()
                .join(self.get("、", ", "));
            let omitted = self.remaining(names.len() - shown);
            lines.prefix(icon, format!("{label}  {list}{omitted}"));
        }
        let (on, off) = stats.recognition();
        if on > 0 {
            lines.push(self.metric(
                stats,
                Metric::Unidentified,
                self.get("未识别渔获", "Unidentified catches"),
            ));
        }
        if off > 0 {
            lines.push(if off == stats.sessions() {
                self.get("鱼名识别关闭", "Fish identification disabled")
                    .into()
            } else if self.zh {
                format!("{off}/{} 场关闭鱼名识别", stats.sessions())
            } else {
                format!(
                    "Identification disabled in {off}/{} sessions",
                    stats.sessions()
                )
            });
        }
        if on + off < stats.sessions() {
            lines.push(
                self.get(
                    "部分场次缺少鱼名识别设置记录",
                    "Some sessions lack identification settings",
                )
                .into(),
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;
    use serde_json::{json, Value};

    fn example_report(progress: bool) -> RunReport {
        let start = Utc
            .with_ymd_and_hms(2026, 12, 16, 9, 0, 0)
            .unwrap()
            .timestamp_millis();
        if progress {
            RunReport::new(
                ReportOutcome::Coastal,
                Trigger::Manual,
                start,
                start + 1_800_000,
            )
        } else {
            RunReport::new(
                ReportOutcome::Failed,
                Trigger::Schedule,
                start,
                start + 2_100_000,
            )
            .with_jobs(2, vec![1], vec![2])
        }
    }

    #[tokio::test]
    async fn preview_examples_match_the_host_renderer() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let ledger = root.join("config/fishing_stats");
        std::fs::create_dir_all(&ledger).unwrap();
        std::fs::File::create(ledger.join("store.lock")).unwrap();
        let mut row = json!({
            "session_id": "one", "mode": "coastal", "status": "running",
            "casts": 52, "catches": 48, "duration_secs": 1800,
            "gold_rarity_catches": 3, "purple_catches": 7, "gold_catches": 1,
            "new_catches": 2, "escaped": 3, "timeouts": 1,
            "record_harvest": true, "unidentified_catches": 0,
            "fish": {"金鳟":2,"红鲑":1,"虹鳟":7},
            "fish_rarity": {"金鳟":"gold","红鲑":"gold","虹鳟":"purple"},
            "meta": {"maa_run_id":"example","maa_task_id":7}
        });
        let active = maapetit_account::track_fishing_run("example");
        let mut examples = serde_json::Map::new();
        for (name, progress) in [("progress", true), ("failure", false)] {
            if !progress {
                row["status"] = json!("completed");
            }
            std::fs::write(
                ledger.join("default.json"),
                json!({
                    "schema_version":1,"days":{"2026-12-16":{"sessions":[row]}}
                })
                .to_string(),
            )
            .unwrap();
            let mode = progress.then_some("coastal");
            let stats = maapetit_account::fishing_report_stats(&root, "example", &[7], mode)
                .await
                .unwrap();
            let report = example_report(progress);
            for language in ["zh-CN", "en-US"] {
                for (detail, detailed) in [("compact", false), ("detailed", true)] {
                    for (include, stats_enabled) in [("with", true), ("without", false)] {
                        let (title, content) = report.render(
                            &Utc,
                            Some(language),
                            detailed,
                            stats_enabled,
                            Some(&stats),
                        );
                        examples.insert(
                            format!("{name}/{language}/{detail}/{include}"),
                            json!({ "title": title, "content": content }),
                        );
                    }
                }
            }
        }
        row["status"] = json!("running");
        std::fs::write(
            ledger.join("default.json"),
            json!({"schema_version":1,"days":{"2026-12-16":{"sessions":[row]}}}).to_string(),
        )
        .unwrap();
        drop(active);
        assert!(
            maapetit_account::fishing_report_stats(&root, "example", &[7], Some("coastal"))
                .await
                .is_none()
        );
        std::fs::remove_dir_all(root).unwrap();
        let expected: Value = serde_json::from_str(include_str!(
            "../../../../src/notifications/reportExamples.json"
        ))
        .unwrap();
        assert_eq!(Value::Object(examples), expected);
    }

    #[tokio::test]
    async fn timed_fishing_stop_appears_only_in_detailed_final_reports() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let ledger = root.join("config/fishing_stats");
        std::fs::create_dir_all(&ledger).unwrap();
        std::fs::File::create(ledger.join("store.lock")).unwrap();
        std::fs::write(
            ledger.join("default.json"),
            json!({"schema_version":1,"days":{"2026-12-16":{"sessions":[{
                "session_id":"timed","mode":"inland_lake","status":"completed",
                "casts":11,"catches":11,"ended_at":"2026-12-16T10:44:43Z",
                "duration_secs":183,"gold_rarity_catches":0,"purple_catches":4,
                "radiant_catches":0,"gold_catches":0,"new_catches":0,"escaped":0,"timeouts":0,
                "record_harvest":true,"unidentified_catches":0,
                "fish":{"虹鳟":2,"太阳鱼":1,"彩石鳑鲏":1},
                "fish_rarity":{"虹鳟":"purple","太阳鱼":"purple","彩石鳑鲏":"purple"},
                "stop_reason":"已达到 3 分钟",
                "meta":{"maa_run_id":"timed","maa_task_id":215},
            }]}}})
            .to_string(),
        )
        .unwrap();
        let stats = maapetit_account::fishing_report_stats(&root, "timed", &[215], None)
            .await
            .unwrap();
        std::fs::remove_dir_all(root).unwrap();

        let start = Utc
            .with_ymd_and_hms(2026, 12, 16, 10, 41, 39)
            .unwrap()
            .timestamp_millis();
        let report = RunReport::new(
            ReportOutcome::Completed,
            Trigger::Manual,
            start,
            start + 185_000,
        )
        .with_jobs(1, vec![1], Vec::new());
        let (title, plain, qq) =
            report.render_delivery(&Utc, Some("zh-CN"), true, true, Some(&stats), true);
        assert_eq!(
            (title, plain.clone()),
            report.render(&Utc, Some("zh-CN"), true, true, Some(&stats))
        );
        assert!(plain.contains("金品质 0 · 紫品质 4 · 炫彩 0 · 金边 0 · 新鱼种 0"));
        assert!(plain.contains("虹鳟 ×2、太阳鱼 ×1、彩石鳑鲏 ×1"));
        assert!(plain.contains("已达到 3 分钟"));
        assert_eq!(
            qq.unwrap(),
            concat!(
                "**🎣 12-16 · 手动 · 运行完成**\n\n",
                "🕛 10:41 至 10:44（约 3 分钟 5 秒）\n",
                "已确认成功 1 项 · 失败 0 项\n",
                "✅ 成功任务 \\#1\n",
                "🦈 钓鱼小结 · 1 场\n",
                "钓鱼用时 3 分钟 3 秒 · 抛竿 11 次 · 渔获 11 条\n",
                "金品质 0 · 紫品质 4 · 炫彩 0 · 金边 0 · 新鱼种 0\n",
                "逃脱 0 · 超时 0\n",
                "🟣 紫品质  虹鳟 ×2、太阳鱼 ×1、彩石鳑鲏 ×1\n",
                "未识别渔获 0\n",
                "⏹️ 停止原因 · 已达到 3 分钟\n\n",
                "MaaPetit敬上",
            )
        );
        let progress_report = RunReport::new(
            ReportOutcome::InlandLake,
            Trigger::Manual,
            start,
            start + 60_000,
        );
        for (report, detailed, include, markdown) in [
            (&report, false, true, true),
            (&report, true, false, true),
            (&report, true, true, false),
            (&progress_report, true, true, true),
        ] {
            assert!(report
                .render_delivery(
                    &Utc,
                    Some("zh-CN"),
                    detailed,
                    include,
                    Some(&stats),
                    markdown
                )
                .2
                .is_none());
        }

        for (language, reason) in [
            ("zh-CN", "钓鱼停止原因 · 已达到 3 分钟"),
            ("en-US", "Fishing stop reason · Time limit reached (3 min)"),
        ] {
            let final_report =
                RunReport::new(ReportOutcome::Completed, Trigger::Manual, 0, 180_000);
            let progress = RunReport::new(ReportOutcome::InlandLake, Trigger::Manual, 0, 180_000);
            let (_, detailed) = final_report.render(&Utc, Some(language), true, true, Some(&stats));
            assert!(detailed.lines().any(|line| line == reason));
            for (report, detailed, include) in [
                (&final_report, false, true),
                (&final_report, true, false),
                (&progress, true, true),
            ] {
                let (_, body) =
                    report.render(&Utc, Some(language), detailed, include, Some(&stats));
                assert!(!body.lines().any(|line| line == reason));
            }
        }
    }

    #[test]
    fn final_statuses_and_cross_day_time_use_native_evidence() {
        let start = Utc
            .with_ymd_and_hms(2026, 12, 16, 23, 55, 0)
            .unwrap()
            .timestamp_millis();
        let end = start + 600_000;
        for (outcome, title) in [
            (ReportOutcome::Completed, "Completed"),
            (ReportOutcome::Stopped, "Stopped"),
            (ReportOutcome::InlandLake, "Inland lake fishing progress"),
        ] {
            let (heading, body) = RunReport::new(outcome, Trigger::Manual, start, end).render(
                &Utc,
                Some("en-US"),
                true,
                true,
                None,
            );
            assert_eq!(heading, format!("12-16 · Manual · {title}"));
            assert!(body.starts_with("23:55 to 12-17 00:05 (about 10 min)"));
            assert_eq!(
                body.contains("temporarily unavailable"),
                matches!(outcome, ReportOutcome::InlandLake)
            );
        }
        let (title, body) = RunReport::new(
            ReportOutcome::Rejected,
            Trigger::Schedule,
            start,
            start,
        )
        .render(&Utc, Some("en-US"), true, true, None);
        assert_eq!(title, "12-16 · Scheduled · Scheduled start failed");
        assert_eq!(
            body.lines().skip(1).collect::<Vec<_>>(),
            ["Check configuration and run state locally", "MaaPetit"]
        );
    }
}
