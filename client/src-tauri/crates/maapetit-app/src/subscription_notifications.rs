use crate::{
    automatic_targets::{Plan, Recipient, Target},
    delivery,
    delivery_history::{self, Source},
};
use maapetit_config::AppConfigState;
use std::{
    collections::HashMap,
    sync::{Arc, LazyLock, Mutex, Weak},
    time::Duration,
};
use tokio::time::Instant;

#[derive(Clone, Copy, Eq, Hash, PartialEq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SubscriptionKind {
    Shopping,
    VegetablePrice,
    StarOrder,
}

type Current = Arc<dyn Fn() -> bool + Send + Sync>;

struct Pending {
    current: Current,
    lifetime: Arc<()>,
    token: uuid::Uuid,
    request_id: uuid::Uuid,
    deadline: Instant,
    plan: Option<Plan>,
}

struct Submission {
    current: Current,
    plan: Plan,
    request_id: uuid::Uuid,
    source: Source,
    lifetime: Weak<()>,
    deadline: Instant,
}

impl Submission {
    fn resolve(self, config: &AppConfigState) -> Vec<Target> {
        // Cancelling or replacing this exact slot drops its sole owner.
        self.plan.resolve(config, &config.snapshot(), move |_| {
            self.lifetime.strong_count() > 0 && Instant::now() < self.deadline && (self.current)()
        })
    }
}

#[derive(Default)]
struct Plans(HashMap<SubscriptionKind, Pending>);

static PLANS: LazyLock<Mutex<Plans>> = LazyLock::new(Default::default);
// Up to ten sequential lookups at 20s each, plus IPC and scheduling overhead.
const PLAN_LIFETIME: Duration = Duration::from_secs(240);
// After submission, reserve the slot through the 60s delivery deadline and local persistence.
const SUBMISSION_LIFETIME: Duration = Duration::from_secs(120);

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SubscriptionNotification {
    token: String,
    request_id: String,
    recipients: Vec<Recipient>,
}

pub fn subscription_notification_available(config: &AppConfigState) -> bool {
    maapetit_notification::desktop::refresh_enabled();
    Plan::capture(config, &config.snapshot(), None).is_some()
}

pub fn begin_subscription_notification(
    config: &AppConfigState,
    kind: SubscriptionKind,
) -> Option<SubscriptionNotification> {
    if kind == SubscriptionKind::StarOrder {
        return None;
    }
    begin_current(config, kind, Arc::new(|| true))
}

pub fn begin_star_order(
    config: &AppConfigState,
    current: impl Fn() -> bool + Send + Sync + 'static,
) -> Option<SubscriptionNotification> {
    begin_current(config, SubscriptionKind::StarOrder, Arc::new(current))
}

fn begin_current(
    config: &AppConfigState,
    kind: SubscriptionKind,
    current: Current,
) -> Option<SubscriptionNotification> {
    if !current() {
        return None;
    }
    let mut plans = PLANS.lock().ok()?;
    let time = Instant::now();
    plans.0.retain(|_, pending| pending.deadline > time && (pending.current)());
    if plans.0.contains_key(&kind) {
        return None;
    }
    let token = uuid::Uuid::new_v4();
    let request_id = uuid::Uuid::new_v4();
    plans.0.insert(
        kind,
        Pending {
            current,
            lifetime: Arc::new(()),
            token,
            request_id,
            deadline: time + PLAN_LIFETIME,
            plan: None,
        },
    );
    // Reserve this kind before probing the vault or Windows. A newer slot
    // may replace an expired reservation while the host is busy.
    drop(plans);
    maapetit_notification::desktop::refresh_enabled();
    let captured = Plan::capture(config, &config.snapshot(), None);
    let mut plans = PLANS.lock().ok()?;
    let pending = plans.0.get_mut(&kind).filter(|slot| slot.token == token)?;
    let Some(plan) = captured.filter(|_| pending.deadline > Instant::now()) else {
        plans.0.remove(&kind);
        return None;
    };
    let recipients = plan.recipients();
    pending.plan = Some(plan);
    Some(SubscriptionNotification {
        token: token.to_string(),
        request_id: request_id.to_string(),
        recipients,
    })
}

impl Plans {
    fn take(&mut self, token: uuid::Uuid, now: Instant) -> Option<Submission> {
        let (kind, pending) = self
            .0
            .iter_mut()
            .find(|(_, pending)| pending.token == token)?;
        if pending.deadline <= now {
            return None;
        }
        let plan = pending.plan.take()?;
        pending.deadline = now + SUBMISSION_LIFETIME;
        let source = match kind {
            SubscriptionKind::Shopping => Source::Shopping,
            SubscriptionKind::VegetablePrice => Source::VegetablePrice,
            SubscriptionKind::StarOrder => Source::StarOrder,
        };
        Some(Submission {
            current: pending.current.clone(),
            plan,
            request_id: pending.request_id,
            source,
            lifetime: Arc::downgrade(&pending.lifetime),
            deadline: pending.deadline,
        })
    }
}

pub fn cancel_subscription_notification(token: &str) {
    if let (Ok(token), Ok(mut plans)) = (uuid::Uuid::parse_str(token), PLANS.lock()) {
        plans.0.retain(|_, pending| pending.token != token);
    }
}

pub async fn submit_subscription_notification(
    config: &AppConfigState,
    token: &str,
    title: String,
    body: String,
) -> Vec<maapetit_notification::ChannelDeliveryResult> {
    let Some(submission) = uuid::Uuid::parse_str(token)
        .ok()
        .and_then(|token| PLANS.lock().ok()?.take(token, Instant::now()))
    else {
        return Vec::new();
    };
    let (request_id, source) = (submission.request_id, submission.source);
    let recipients = submission.plan.recipients();
    let targets = submission.resolve(config);
    delivery_history::track(
        config,
        request_id,
        source,
        None,
        recipients.iter().map(|target| target.identity()),
        async {
            if targets.is_empty() || title.trim().is_empty() || body.trim().is_empty() {
                return Vec::new();
            }
            delivery::dispatch(targets, title, body, None).await
        },
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[tokio::test]
    async fn legacy_and_reserved_ids_round_trip_through_plan_and_dispatch() {
        use axum::{http::StatusCode, routing::post, Router};
        use std::collections::HashSet;

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let router = Router::new()
            .route("/accept", post(|| async { StatusCode::OK }))
            .route("/reject", post(|| async { StatusCode::BAD_REQUEST }));
        let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let config = AppConfigState::open(&root, &root);
        let legacy = "__legacy_channel_idx_0__";
        let escaped = format!("__explicit__:{legacy}");
        let hook = |id: Option<&str>, route: &str| {
            let mut item =
                json!({"type":"customWebhook","url":format!("{url}/{route}"),"body":"{}"});
            if let Some(id) = id {
                item["id"] = json!(id);
            }
            item
        };
        config.commit(0, json!({"version":"1.0","instances":[],
            "settings":{"externalNotification":{"delivery":{"enable":true},"configs":[
                hook(None, "accept"), hook(Some(legacy), "reject"), hook(Some(&escaped), "accept"),
                hook(Some("dup"), "accept"), hook(Some("dup"), "accept")
            ]}}
        })).unwrap();

        let plan =
            begin_subscription_notification(&config, SubscriptionKind::VegetablePrice).unwrap();
        let ids: HashSet<_> = plan.recipients.iter().map(|r| r.identity().0).collect();
        let twice = format!("__explicit__:{escaped}");
        assert_eq!(plan.recipients.len(), 3);
        assert_eq!(
            ids,
            HashSet::from([legacy, escaped.as_str(), twice.as_str()])
        );
        let send =
            || submit_subscription_notification(&config, &plan.token, "test".into(), "body".into());
        let receipts = send().await;
        assert!(send().await.is_empty());
        cancel_subscription_notification(&plan.token);
        assert_eq!(receipts.len(), 3);
        let actual: HashSet<_> = receipts
            .iter()
            .map(|r| (r.evidence().0, r.accepted()))
            .collect();
        assert_eq!(
            actual,
            HashSet::from([
                (legacy, true),
                (escaped.as_str(), false),
                (twice.as_str(), true)
            ])
        );

        let history = serde_json::to_value(crate::notification_delivery_history(&config)).unwrap();
        let entry = &history["automatic"][0];
        assert_eq!(entry["requestId"], plan.request_id);
        let channels = entry["channels"].as_array().unwrap();
        assert_eq!(channels.len(), 3);
        assert_eq!(
            channels
                .iter()
                .filter(|c| c["status"] == "accepted")
                .count(),
            2
        );
        assert_eq!(
            channels.iter().filter(|c| c["status"] == "failed").count(),
            1
        );
        assert!(!history.to_string().contains(legacy));
        server.abort();
        drop(config);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn desk_subscription_submits_the_batch_once_through_the_host() {
        use axum::{routing::post, Json, Router};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let router = Router::new().route(
            "/",
            post(move |Json(message): Json<serde_json::Value>| async move {
                tx.send(message).unwrap();
            }),
        );
        let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let config = AppConfigState::open(&root, &root);
        config
            .commit(
                0,
                json!({
                    "version":"1.0","instances":[],
                    "settings":{"externalNotification":{
                        "delivery":{"enable":true},
                        "configs":[{"id":"shop","type":"customWebhook","url":url,
                            "body":r#"{"title":"{title}","text":"{content}"}"#}],
                    }},
                }),
            )
            .unwrap();

        let shopping = SubscriptionKind::Shopping;
        let plan = begin_subscription_notification(&config, shopping).unwrap();
        assert!(begin_subscription_notification(&config, shopping).is_none());
        let title = "购物提醒";
        let text = "小麦\n星空码：AB12CD34";
        let receipts =
            submit_subscription_notification(&config, &plan.token, title.into(), text.into()).await;
        assert_eq!(receipts.len(), 1);
        assert!(receipts[0].accepted());
        assert_eq!(rx.try_recv().unwrap(), json!({"title":title,"text":text}));
        assert!(
            submit_subscription_notification(&config, &plan.token, title.into(), text.into())
                .await
                .is_empty()
        );
        assert!(begin_subscription_notification(&config, shopping).is_none());
        cancel_subscription_notification(&plan.token);
        let next = begin_subscription_notification(&config, shopping).unwrap();
        cancel_subscription_notification(&next.token);
        assert!(rx.try_recv().is_err());
        let history = serde_json::to_value(crate::notification_delivery_history(&config)).unwrap();
        assert_eq!(history["automatic"].as_array().unwrap().len(), 1);
        assert_eq!(history["automatic"][0]["requestId"], plan.request_id);
        assert_eq!(history["automatic"][0]["channels"][0]["status"], "accepted");
        assert!(history["tests"].as_array().unwrap().is_empty());
        let public_json = history.to_string();
        assert!(!public_json.contains(&url));
        assert!(!public_json.contains(text));
        assert!(!public_json.contains(&plan.token));

        // A separate slot allows the hourly reminder while a shopping lookup is pending.
        let shopping = begin_subscription_notification(&config, shopping).unwrap();
        let kind = serde_json::from_str::<SubscriptionKind>(r#""starOrder""#).unwrap();
        assert!(begin_subscription_notification(&config, kind).is_none());
        let star = begin_star_order(&config, || true).unwrap();
        let title = "星订单已刷新";
        let body = "打开游戏查看本轮星订单。";
        let send =
            || submit_subscription_notification(&config, &star.token, title.into(), body.into());
        assert!(send().await[0].accepted());
        assert!(send().await.is_empty());
        assert_eq!(rx.try_recv().unwrap(), json!({"title":title,"text":body}));
        assert!(rx.try_recv().is_err());
        let history = serde_json::to_value(crate::notification_delivery_history(&config)).unwrap();
        let receipt = history["automatic"]
            .as_array()
            .unwrap()
            .iter()
            .find(|entry| entry["requestId"] == star.request_id)
            .unwrap();
        assert_eq!(receipt["source"], "starOrder");
        assert_eq!(receipt["channels"][0]["status"], "accepted");
        assert!(!history.to_string().contains(body));
        cancel_subscription_notification(&star.token);
        let generation = Arc::new(());
        let current = Arc::downgrade(&generation);
        let stale = begin_star_order(&config, move || current.strong_count() > 0).unwrap();
        drop(generation);
        let _replacement = Arc::new(());
        let results = submit_subscription_notification(
            &config, &stale.token, title.into(), body.into(),
        ).await;
        assert!(!results.iter().any(|result| result.accepted()));
        assert!(rx.try_recv().is_err());
        cancel_subscription_notification(&stale.token);
        cancel_subscription_notification(&shopping.token);

        server.abort();
        drop(config);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test(start_paused = true)]
    async fn subscription_plan_expires_and_can_be_claimed_once() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let config = AppConfigState::open(&root, &root);
        config.commit(0, json!({
            "version":"1.0","instances":[],
            "settings":{"externalNotification":{
                "delivery":{"enable":true},
                "configs":[{"id":"hook","type":"customWebhook","url":"http://127.0.0.1:1","body":"{}"}],
            }},
        })).unwrap();
        let time = Instant::now();
        let make_pending = || Pending {
            current: Arc::new(|| true),
            lifetime: Arc::new(()),
            request_id: uuid::Uuid::new_v4(),
            token: uuid::Uuid::new_v4(),
            deadline: time + PLAN_LIFETIME,
            plan: Plan::capture(&config, &config.snapshot(), None),
        };
        let shopping = make_pending();
        let price = make_pending();
        let (shopping_token, price_token) = (shopping.token, price.token);
        let mut plans = Plans(HashMap::from([
            (SubscriptionKind::Shopping, shopping),
            (SubscriptionKind::VegetablePrice, price),
        ]));
        // Ten sequential requests can each consume nearly 20 seconds.
        tokio::time::advance(Duration::from_secs(200)).await;
        let first = plans.take(shopping_token, Instant::now()).unwrap();
        assert!(plans.take(shopping_token, Instant::now()).is_none());
        let targets = first.resolve(&config);
        assert_eq!(targets.len(), 1);
        assert!(targets[0].1.try_start(|| true, || ()).is_some());
        plans.0.remove(&SubscriptionKind::Shopping);
        plans.0.insert(SubscriptionKind::Shopping, make_pending());
        assert!(targets[0].1.try_start(|| true, || ()).is_none());
        assert!(plans.take(shopping_token, Instant::now()).is_none());
        let star = make_pending();
        let star_token = star.token;
        plans.0.insert(SubscriptionKind::StarOrder, star);
        let tick = Duration::from_nanos(1);
        tokio::time::advance(PLAN_LIFETIME - Duration::from_secs(200) - tick).await;
        assert!(plans.take(star_token, Instant::now()).is_some());
        tokio::time::advance(tick).await;
        assert_eq!(Instant::now(), time + PLAN_LIFETIME);
        assert!(plans.take(price_token, Instant::now()).is_none());
        tokio::time::advance(tick).await;
        assert!(plans.take(price_token, Instant::now()).is_none());
        drop(config);
        std::fs::remove_dir_all(root).unwrap();
    }
}
