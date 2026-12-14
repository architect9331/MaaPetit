//! Final reports are built from native task statuses, never from callback arrival order.
use crate::{
    history::{Outcome, Record, Trigger},
    options::items,
};
use maapetit_config::AppConfigState;
use maapetit_maa::TaskStatus;
use serde_json::Value;

/// Read the existing desktop notification format without exposing its fields to browsers.
fn channel(
    value: &Value,
    project: Option<&str>,
) -> Option<maapetit_notification::NotificationConfig> {
    if value["enabled"] == false {
        return None;
    }
    let opened = maapetit_config::notification(project.unwrap_or_default(), value).ok()?;
    serde_json::from_value(opened).ok()
}

/// No paths, arguments, arbitrary user labels, or raw native errors in outbound reports.
pub(super) struct Summary {
    weixin: Option<String>,
    start: i64,
    end: i64,
    trigger: Trigger,
    result: Option<Outcome>,
    passed: usize,
    expected: usize,
    failed: Box<[usize]>,
}

impl From<&Record> for Summary {
    fn from(record: &Record) -> Self {
        let failed = record
            .tasks
            .iter()
            .enumerate()
            .filter_map(|(index, (_, status))| {
                matches!(status, TaskStatus::Failed).then_some(index + 1)
            })
            .collect();
        Self {
            weixin: record.run.weixin.clone(),
            start: record.run.started_at,
            end: record.finished_at,
            trigger: record.run.trigger,
            result: Some(record.outcome),
            passed: record
                .tasks
                .iter()
                .filter(|(_, s)| matches!(s, TaskStatus::Succeeded))
                .count(),
            expected: record.expected,
            failed,
        }
    }
}

impl Summary {
    /// A progress timer belongs to one running coastal task.
    pub(super) fn progress(start: i64, run: &crate::history::Run) -> Self {
        Self {
            start,
            end: chrono::Utc::now().timestamp_millis(),
            trigger: run.trigger,
            weixin: run.weixin.clone(),
            result: None,
            passed: 0,
            expected: 0,
            failed: Box::default(),
        }
    }

    fn enabled(&self, delivery: &Value) -> bool {
        delivery["enable"] == true
            && self.result.is_none_or(|outcome| {
                delivery[outcome.preference()]
                    .as_bool()
                    .unwrap_or(!matches!(outcome, Outcome::Stopped))
            })
    }

    /// Use only trusted fixed labels and numeric data, including in QQ Markdown.
    pub(super) async fn send(self, config: &AppConfigState) {
        let snapshot = config.snapshot();
        let settings = &snapshot.value["settings"];
        let notification = &settings["externalNotification"];
        let delivery = &notification["delivery"];
        if !self.enabled(delivery)
            || (self.weixin.is_none() && items(&notification["configs"]).is_empty())
        {
            return;
        }
        let zh = matches!(
            settings["language"].as_str(),
            None | Some("system" | "zh-CN" | "zh-TW")
        );
        let label = |cn: &'static str, en: &'static str| if zh { cn } else { en };
        let status = match self.result {
            Some(Outcome::Completed) => label("运行完成", "Completed"),
            Some(Outcome::Failed) => label("任务失败", "Failed"),
            Some(Outcome::Stopped) => label("已停止", "Stopped"),
            Some(Outcome::Rejected) => label("启动失败", "Start failed"),
            Some(Outcome::Skipped) => return,
            None => label("海岸巡逻进度", "Coastal fishing progress"),
        };
        let source = match self.trigger {
            Trigger::Manual => label("手动", "Manual"),
            Trigger::Schedule => label("定时", "Scheduled"),
            Trigger::Startup => label("自启动", "Startup"),
        };
        let title = format!("MaaPetit · {source} · {status}");
        let seconds = (self.end - self.start).max(0) / 1000;
        let mut body = format!("{} {seconds}s", label("用时", "Duration"));
        if self.expected > 0 {
            body.push_str(&format!(
                " · {} {}/{}",
                label("成功", "Succeeded"),
                self.passed,
                self.expected
            ));
        }
        if delivery["detailLevel"] != "compact" && !self.failed.is_empty() {
            body.push_str(&format!(
                "\n{} {:?}",
                label("失败任务序号", "Failed jobs"),
                self.failed
            ));
        }
        if delivery["includeFishingStats"] != false {
            if let Ok(stats) = maapetit_account::get_fishing_stats(None).await {
                if let Some((casts, catches)) =
                    fishing(&stats, self.start, self.end, self.result.is_none())
                {
                    body.push_str(&format!(
                        "\n{} {casts} · {} {catches}",
                        label("抛竿", "Casts"),
                        label("渔获", "Catches")
                    ));
                }
            }
        }
        let project = config.interface().and_then(|pi| pi["name"].as_str());
        let channels = items(&notification["configs"])
            .iter()
            .filter_map(|item| {
                let mut target = channel(item, project)?;
                if target.kind == "clawbotLive" {
                    return None;
                }
                if target.kind == "qqBot" && target.format.as_deref() == Some("markdown") {
                    target.qq_markdown = Some(format!("**{title}**\n\n{body}"));
                }
                Some(target)
            })
            .chain(self.weixin.and_then(|id| {
                serde_json::from_value(serde_json::json!({"type":"clawbotLive", "id":id})).ok()
            }))
            .collect();
        for receipt in
            maapetit_notification::send_external_notifications(channels, title, body).await
        {
            if !receipt.success {
                log::warn!("Run report delivery failed for {}", receipt.kind);
            }
        }
    }
}

/// The journal records seconds. An overlapped session may span midnight.
fn fishing(stats: &Value, start: i64, end: i64, progress: bool) -> Option<(u64, u64)> {
    let parse = |v: &Value| {
        chrono::DateTime::parse_from_rfc3339(v.as_str()?)
            .ok()
            .map(|d| d.timestamp_millis())
    };
    let mut totals = None;
    for day in stats["stats"]["days"].as_object()?.values() {
        for session in items(&day["sessions"]) {
            if (session["status"] == "running") != progress
                || (progress && session["mode"] != "coastal")
            {
                continue;
            }
            let Some(first) = parse(&session["started_at"]) else {
                continue;
            };
            let last = parse(&session["ended_at"])
                .or_else(|| parse(&session["updated_at"]))
                .unwrap_or(first);
            if first > end || last < start.div_euclid(1000) * 1000 {
                continue;
            }
            let (casts, catches) = totals.get_or_insert((0u64, 0u64));
            *casts = casts.checked_add(session["casts"].as_u64()?)?;
            *catches = catches.checked_add(session["catches"].as_u64()?)?;
        }
    }
    totals
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::history::Run;
    use serde_json::json;

    #[test]
    fn persisted_webhook_fields_are_decoded_before_dispatch() {
        let mut raw = json!({"id":"a","type":"customWebhook","url":"enc:v1:JSwhXT11e2YjMSIsJCUqYEQjFwA8DBA="});
        assert_eq!(
            channel(&raw, Some("MaaPetit")).unwrap().url.as_deref(),
            Some("https://example.invalid")
        );
        raw["enabled"] = json!(false);
        assert!(channel(&raw, Some("MaaPetit")).is_none());
        assert!(channel(
            &json!({"id":"b","type":"qqBot","appSecret":"enc:v1:!!"}),
            None
        )
        .is_none());
    }

    #[test]
    fn stopped_and_rejected_runs_use_distinct_preferences() {
        for outcome in [
            Outcome::Completed,
            Outcome::Stopped,
            Outcome::Failed,
            Outcome::Rejected,
        ] {
            let record = Run::new("one", Trigger::Manual).finish(Err(outcome));
            let report = Summary::from(&record);
            assert!(!report.enabled(&json!({"enable":false})));
            assert_eq!(report.enabled(&json!({"enable":true,"sendWhenComplete":false,"sendWhenError":false,"sendWhenStopped":true})),outcome==Outcome::Stopped);
            assert_eq!(
                report
                    .enabled(&json!({"enable":true,"sendWhenComplete":true,"sendWhenError":false})),
                outcome == Outcome::Completed
            );
            assert_eq!(
                report
                    .enabled(&json!({"enable":true,"sendWhenComplete":false,"sendWhenError":true})),
                matches!(outcome, Outcome::Failed | Outcome::Rejected)
            );
        }
    }

    #[test]
    fn journal_separates_progress_from_completion_and_skips_old_sessions() {
        let stats = json!({"stats":{"days":{"day":{"sessions":[
            {"started_at":"1970-01-01T00:00:01Z","casts":99,"catches":10},
            {"started_at":"1970-01-01T00:00:02Z","casts":2,"catches":1},
            {"started_at":"1970-01-01T00:00:03Z","casts":4,"catches":3,"mode":"coastal","status":"running"}
        ]}}}});
        assert_eq!(fishing(&stats, 2999, 3500, false), Some((2, 1)));
        assert_eq!(fishing(&stats, 2999, 3500, true), Some((4, 3)));
    }
}
