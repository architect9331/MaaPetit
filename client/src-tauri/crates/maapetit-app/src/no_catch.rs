use super::{
    automatic_targets::Plan,
    delivery::dispatch,
    delivery_history::{self, Source},
};
use maapetit_config::AppConfigState;
use maapetit_maa::{NoCatch, TaskGroup};
use std::{collections::HashMap, sync::Arc};
use uuid::Uuid;

#[derive(Default)]
pub(super) struct Episodes(HashMap<i64, u64>);

impl Episodes {
    fn admit(&mut self, event: NoCatch) -> bool {
        let seen = self.0.entry(event.task).or_default();
        if event.cycle <= *seen {
            return false;
        }
        *seen = event.cycle;
        event.active
    }

    pub(super) fn poll(&mut self, group: &mut TaskGroup, config: &Arc<AppConfigState>, run: &str) {
        let Ok(id) = Uuid::parse_str(run) else {
            return;
        };
        let Some((event, current)) = group.next_no_catch() else {
            return;
        };
        if self.admit(event) {
            if let Some(send) = prepare(config.clone(), id, current) {
                tokio::spawn(send);
            }
        }
    }
}

fn prepare(
    config: Arc<AppConfigState>,
    run: Uuid,
    current: impl FnOnce() -> bool,
) -> Option<impl std::future::Future<Output = ()>> {
    let snapshot = config.snapshot();
    let plan = Plan::capture(&config, &snapshot, Some("sendOnCoastalNoCatch"))?;
    let (title, body) = match snapshot.value["settings"]["language"].as_str() {
        Some("en-US") => (
            "No catch for 5 minutes",
            "Coastal patrol is still running. Check your fishing spot and rod.",
        ),
        Some("zh-TW") => (
            "海岸釣魚連續 5 分鐘無漁獲",
            "巡邏仍在執行，請檢查釣魚位置和釣竿。",
        ),
        Some("ja-JP") => (
            "海岸釣りで5分間釣果なし",
            "巡回は継続中です。釣り場と釣り竿を確認してください。",
        ),
        Some("ko-KR") => (
            "해안 낚시 5분간 어획 없음",
            "순찰이 계속 진행 중입니다. 낚시 위치와 낚싯대를 확인하세요.",
        ),
        _ => (
            "海岸钓鱼连续 5 分钟无渔获",
            "巡逻仍在运行，请检查钓鱼位置和鱼竿。",
        ),
    };
    Some(async move {
        let recipients = plan.recipients();
        let targets = plan.resolve(&config, &config.snapshot());
        if !current() {
            return;
        }
        delivery_history::track(
            &config,
            Uuid::new_v4(),
            Source::CoastalNoCatch,
            Some(run),
            recipients.iter().map(|r| r.identity()),
            dispatch(targets, title.into(), body.into(), None),
        )
        .await;
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn only_a_new_dry_spell_rearms_the_alert() {
        let mut episodes = Episodes::default();
        let signal = |cycle, active| NoCatch {
            task: 7,
            cycle,
            active,
        };
        let mut poll = |cycle, active| episodes.admit(signal(cycle, active));
        assert_eq!((0..10).filter(|_| poll(1, true)).count(), 1);
        assert!(!poll(1, false));
        assert!(!poll(1, true));
        assert!(poll(2, true));
        assert!(!poll(1, true));
    }

    #[tokio::test]
    async fn opted_in_channels_share_one_safe_message() {
        use axum::{routing::post, Json, Router};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/", listener.local_addr().unwrap());
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let router = Router::new().route(
            "/",
            post(move |Json(message): Json<serde_json::Value>| async move {
                tx.send(message).unwrap();
            }),
        );
        let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let config = Arc::new(AppConfigState::open(&root, &root));
        let run = Uuid::new_v4();
        let channels = ["a", "b", "c"].map(|id| {
            json!({
                "type":"customWebhook", "enabled":id!="b", "id":id, "url":url,
                "body":r#"{"title":"{title}","text":"{content}"}"#
            })
        });
        for (revision, delivery) in [
            json!({"enable":true}),
            json!({"enable":false,"sendOnCoastalNoCatch":true}),
            json!({"enable":true,"sendOnCoastalNoCatch":true}),
        ]
        .into_iter()
        .enumerate()
        {
            config
                .commit(
                    revision as u64,
                    json!({
                        "version":"1.0","instances":[],
                        "settings":{"externalNotification":{"delivery":delivery,"configs":channels}}
                    }),
                )
                .unwrap();
            let send = prepare(config.clone(), run, || true);
            if revision < 2 {
                assert!(send.is_none());
            } else {
                let live = std::cell::Cell::new(true);
                let stale = prepare(config.clone(), run, || live.get()).unwrap();
                live.set(false);
                stale.await;
                assert!(rx.try_recv().is_err());
                send.unwrap().await;
            }
        }
        for _ in 0..2 {
            assert_eq!(
                rx.try_recv().unwrap(),
                json!({"title":"海岸钓鱼连续 5 分钟无渔获","text":"巡逻仍在运行，请检查钓鱼位置和鱼竿。"})
            );
        }
        assert!(rx.try_recv().is_err());
        let history =
            serde_json::to_value(delivery_history::notification_delivery_history(&config)).unwrap();
        let entries = history["automatic"].as_array().unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0]["source"], "coastalNoCatch");
        assert_eq!(entries[0]["runId"], run.to_string());
        assert_eq!(entries[0]["channels"].as_array().unwrap().len(), 2);
        assert!(!history.to_string().contains(&url));
        assert!(!history.to_string().contains("无渔获"));
        server.abort();
        drop(config);
        std::fs::remove_dir_all(root).unwrap();
    }
}
