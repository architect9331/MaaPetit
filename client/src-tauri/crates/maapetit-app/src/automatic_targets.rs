use maapetit_config::{notification_channels, notification_preference, AppConfigState, Snapshot};
use maapetit_notification::NotificationConfig;
use serde_json::Value;
use std::{collections::HashMap, sync::Arc};

pub(super) type Target = (NotificationConfig, maapetit_config::NotificationGuard);

pub(super) struct Plan {
    preference: Option<&'static str>,
    enabled_at: u64,
    event_at: Option<u64>,
    channels: HashMap<String, (u64, String)>,
    ordered: Vec<String>,
    desktop: Option<NotificationConfig>,
    weixin: Option<NotificationConfig>,
}

#[derive(Clone, serde::Serialize)]
pub(super) struct Recipient {
    id: String,
    #[serde(rename = "type")]
    kind: String,
}

impl Recipient {
    pub(super) fn identity(&self) -> (&str, &str) {
        (&self.id, &self.kind)
    }
}

impl Plan {
    pub(super) fn capture(
        config: &AppConfigState,
        snapshot: &Snapshot,
        preference: Option<&'static str>,
    ) -> Option<Self> {
        Self::capture_with_weixin(
            config,
            snapshot,
            preference,
            maapetit_notification::weixin::automatic_recipient,
        )
    }

    fn capture_with_weixin(
        config: &AppConfigState,
        snapshot: &Snapshot,
        preference: Option<&'static str>,
        weixin: impl FnOnce() -> Option<NotificationConfig>,
    ) -> Option<Self> {
        let notification = notification(snapshot);
        if !allows(notification, preference) {
            return None;
        }
        let weixin = weixin();
        let mut ordered = Vec::new();
        let channels: HashMap<_, _> = notification_channels(notification)
            .filter_map(|(id, raw)| {
                let target = channel(&id, raw, config.loaded_project_name())?;
                let revision = snapshot.notification_channel_revision(&id);
                ordered.push(id.clone());
                Some((id, (revision, target.kind)))
            })
            .collect();
        let desktop = maapetit_notification::desktop::automatic();
        if desktop.is_none() && channels.is_empty() && weixin.is_none() {
            return None;
        }
        Some(Self {
            preference,
            enabled_at: snapshot.notification_switch_revision("enable"),
            event_at: preference.map(|key| snapshot.notification_switch_revision(key)),
            desktop,
            channels,
            ordered,
            weixin,
        })
    }

    pub(super) fn recipients(&self) -> Vec<Recipient> {
        self.ordered
            .iter()
            .filter_map(|key| self.channels.get(key).map(|grant| (key, grant)))
            .map(|(key, (_, kind))| Recipient {
                id: channel_id(key),
                kind: kind.clone(),
            })
            .chain(
                self.desktop
                    .iter()
                    .chain(&self.weixin)
                    .map(|target| Recipient {
                        id: target.id.clone(),
                        kind: target.kind.clone(),
                    }),
            )
            .collect()
    }

    pub(super) fn resolve(
        self,
        config: &AppConfigState,
        snapshot: &Snapshot,
        current: impl Fn(&Snapshot) -> bool + Send + Sync + 'static,
    ) -> Vec<Target> {
        self.resolve_with_weixin(
            config,
            snapshot,
            maapetit_notification::weixin::automatic_recipient,
            current,
        )
    }

    fn resolve_with_weixin(
        self,
        config: &AppConfigState,
        snapshot: &Snapshot,
        weixin: impl FnOnce() -> Option<NotificationConfig>,
        current: impl Fn(&Snapshot) -> bool + Send + Sync + 'static,
    ) -> Vec<Target> {
        if !self.enabled(snapshot) {
            return Vec::new();
        }
        // Opening the credential store can block. Keep the key until the final
        // revision check so an edit (even an edit followed by undo) wins.
        let opened: Vec<_> = notification_channels(notification(snapshot))
            .filter(|(key, _)| self.unchanged(snapshot, key))
            .filter_map(|(key, raw)| {
                let target = channel(&key, raw, config.loaded_project_name())?;
                Some((key, target))
            })
            .collect();
        let binding = weixin().filter(|target| Some(target) == self.weixin.as_ref());
        let desktop = self
            .desktop
            .clone()
            .filter(maapetit_notification::desktop::current);
        let latest = config.snapshot();
        if !self.enabled(&latest) {
            return Vec::new();
        }
        // Keep the original internal key, including legacy indices. Never
        // reconstruct permission from the public receipt ID or a new address.
        let plan = Arc::new(self);
        let current = Arc::new(current);
        opened
            .into_iter()
            .filter(|(key, _)| plan.unchanged(&latest, key))
            .map(|(key, target)| (Some(key), target))
            .chain(desktop.map(|target| (None, target)))
            .chain(binding.map(|target| (None, target)))
            .map(|(key, target)| {
                let plan = Arc::clone(&plan);
                let current = Arc::clone(&current);
                let guard = config.notification_guard(move |snapshot| {
                    plan.enabled(snapshot)
                        && key
                            .as_deref()
                            .is_none_or(|key| plan.unchanged(snapshot, key))
                        && current(snapshot)
                });
                (target, guard)
            })
            .collect()
    }

    fn enabled(&self, snapshot: &Snapshot) -> bool {
        allows(notification(snapshot), self.preference)
            && self.enabled_at == snapshot.notification_switch_revision("enable")
            && self.event_at
                == self
                    .preference
                    .map(|key| snapshot.notification_switch_revision(key))
    }

    fn unchanged(&self, snapshot: &Snapshot, key: &str) -> bool {
        self.channels
            .get(key)
            .is_some_and(|(revision, _)| snapshot.notification_channel_current(key, *revision))
    }
}

pub(super) fn notification(snapshot: &Snapshot) -> &Value {
    &snapshot.value["settings"]["externalNotification"]
}

pub(super) fn allows(notification: &Value, preference: Option<&str>) -> bool {
    let delivery = &notification["delivery"];
    notification_preference(delivery, "enable")
        && preference.is_none_or(|key| notification_preference(delivery, key))
}

fn channel(id: &str, raw: &Value, project: Option<&str>) -> Option<NotificationConfig> {
    if raw["enabled"] == false {
        return None;
    }
    let mut opened = maapetit_config::notification(project.unwrap_or_default(), raw).ok()?;
    // Open with the original AAD first. The projected ID is only for receipts.
    opened
        .as_object_mut()?
        .insert("id".into(), Value::String(channel_id(id)));
    let target: NotificationConfig = serde_json::from_value(opened).ok()?;
    target.valid_automatic_destination().then_some(target)
}

fn channel_id(key: &str) -> String {
    if let Some(id) = key.strip_prefix("id:") {
        // Escape both namespaces so an explicit ID cannot impersonate a legacy
        // slot or another escaped ID. Keep ordinary IDs compatible with old hosts.
        if id.starts_with("__legacy_channel_idx_") || id.starts_with("__explicit__:") {
            format!("__explicit__:{id}")
        } else {
            id.to_owned()
        }
    } else {
        format!(
            "__legacy_channel_idx_{}__",
            key.trim_start_matches("legacy:")
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    // App tests can model receipt identity but cannot mint an automatic grant.
    fn weixin_fixture(id: &str) -> NotificationConfig {
        serde_json::from_value(json!({"id":id,"type":"clawbotLive"})).unwrap()
    }

    #[test]
    fn weixin_plans_preserve_opaque_ids_and_reject_missing_or_replaced_targets() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let config = AppConfigState::open(&root, &root);
        config
            .commit(
                0,
                json!({
                    "version":"1.0","instances":[],
                    "settings":{"externalNotification":{"delivery":{"enable":true}}},
                }),
            )
            .unwrap();
        let snapshot = config.snapshot();
        for preference in [
            None,
            Some("sendOnRadiantCatch"),
            Some("sendWhenComplete"),
            Some("sendWhenError"),
        ] {
            let collect = |after: Option<&str>| {
                let plan = Plan::capture_with_weixin(&config, &snapshot, preference, || {
                    Some(weixin_fixture("bound:b"))
                })
                .unwrap();
                assert_eq!(plan.recipients()[0].identity(), ("bound:b", "clawbotLive"));
                plan.resolve_with_weixin(&config, &snapshot, || after.map(weixin_fixture), |_| true)
            };
            let accepted = collect(Some("bound:b"));
            assert_eq!(accepted.len(), 1);
            assert_eq!(accepted[0].0.kind, "clawbotLive");
            assert_eq!(accepted[0].0.id, "bound:b");
            assert!(collect(Some("bound:a")).is_empty());
            assert!(collect(None).is_empty());
        }
        drop(config);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn malformed_channels_are_ineligible() {
        for raw in [json!(42), json!("bad"), json!([]), Value::Null] {
            assert!(channel("legacy:0", &raw, Some("MaaPetit")).is_none());
        }
    }

    #[test]
    fn locked_header_and_disabled_channel_are_ineligible() {
        let mut raw = json!({"id":"a","type":"customWebhook","url":"enc:v1:JSwhXT11e2YjMSIsJCUqYEQjFwA8DBA=","body":"{}"});
        assert_eq!(
            channel("id:a", &raw, Some("MaaPetit"))
                .unwrap()
                .url
                .as_deref(),
            Some("https://example.invalid")
        );
        raw["headers"] = json!("enc:v1:!!");
        assert!(channel("id:a", &raw, Some("MaaPetit")).is_none());
        raw["headers"] = json!("X-Test: sample");
        raw["enabled"] = json!(false);
        assert!(channel("id:a", &raw, Some("MaaPetit")).is_none());
    }

    #[test]
    fn revocation_during_destination_lookup_wins_over_a_stale_snapshot() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let config = AppConfigState::open(&root, &root);
        let settings = |enabled| {
            json!({
                "version":"1.0", "instances":[],
                "settings":{"externalNotification":{
                    "delivery":{"enable":true},
                    "configs":[
                        {"id":"a","enabled":enabled,"type":"customWebhook","url":"http://127.0.0.1:1","body":"{}"},
                        {"id":"b","type":"customWebhook","url":"http://127.0.0.1:2","body":"{}"}
                    ]
                }}
            })
        };
        let rev = config.commit(0, settings(true)).unwrap();
        let snapshot = config.snapshot();
        let plan = Plan::capture_with_weixin(&config, &snapshot, None, || None).unwrap();
        let targets = plan.resolve_with_weixin(
            &config,
            &snapshot,
            || {
                let rev = config.commit(rev, settings(false)).unwrap();
                config.commit(rev, settings(true)).unwrap();
                None
            },
            |_| true,
        );
        assert_eq!(
            targets
                .iter()
                .map(|(c, _)| c.id.as_str())
                .collect::<Vec<_>>(),
            ["b"]
        );
        drop(config);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn mixed_grants_keep_the_original_recipients_but_only_submit_authorized_targets() {
        use crate::delivery_history::{notification_delivery_history, track, Source};
        use axum::{routing::post, Router};

        let root = tempfile::tempdir().unwrap();
        let config = AppConfigState::open(root.path(), root.path());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let settings = json!({
            "version":"1.0", "instances":[],
            "settings":{"externalNotification":{
                "delivery":{"enable":true},
                "configs":[
                    {"id":"private-qq","type":"qqBot","appId":"bot","appSecret":"private-secret","userOpenid":"private-user"},
                    {"id":"private-max","type":"serverChanMax","sendKey":"scx-310529-Ab3Ab3Ab3Ab3Ab3Ab3Ab3Ab3"},
                    {"id":"private-hook","type":"customWebhook","url":url,"body":"{}"}
                ]
            }}
        });
        let rev = config.commit(0, settings.clone()).unwrap();
        let mut plan = Plan::capture_with_weixin(&config, &config.snapshot(), None, || {
            Some(weixin_fixture("private-wx"))
        })
        .unwrap();
        // A test permit must never authorize automatic delivery. The actual desktop
        // grant is exercised by the isolated host in tests/desktop.rs.
        plan.desktop = Some(maapetit_notification::desktop::sample());
        let recipients = plan.recipients();
        assert!(recipients
            .iter()
            .any(|r| r.identity() == ("private-wx", "clawbotLive")));

        // Restoring the original credentials must not revive an outstanding grant.
        let mut rotated = settings.clone();
        let channels = &mut rotated["settings"]["externalNotification"]["configs"];
        channels[0]["appSecret"] = json!("private-replacement");
        channels[1]["sendKey"] = json!("scx-314159-Qw8Er7Ty6Ui5Op4As3Df2Gh1");
        let rev = config.commit(rev, rotated).unwrap();
        config.commit(rev, settings).unwrap();
        let targets = plan.resolve_with_weixin(
            &config,
            &config.snapshot(),
            || Some(weixin_fixture("replacement-wx")),
            |_| true,
        );
        assert_eq!(targets.len(), 1);
        assert_eq!(targets[0].0.kind, "customWebhook");
        assert_eq!(targets[0].0.url.as_deref(), Some(url.as_str()));

        let router = Router::new().route("/", post(|| async { "ok" }));
        let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let request = uuid::Uuid::new_v4();
        let results = track(
            &config,
            request,
            Source::Shopping,
            None,
            recipients.iter().map(Recipient::identity),
            crate::delivery::dispatch(targets, "private-title".into(), "private-body".into(), None),
        )
        .await;
        server.abort();
        assert_eq!(results.len(), 1);
        assert!(results[0].accepted());
        let history = serde_json::to_value(notification_delivery_history(&config)).unwrap();
        assert_eq!(history["tests"], json!([]));
        let entry = &history["automatic"][0];
        assert_eq!(entry["requestId"], request.to_string());
        assert_eq!(entry["source"], "shopping");
        let mut outcomes = entry["channels"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| (c["type"].as_str().unwrap(), c["status"].as_str().unwrap()))
            .collect::<Vec<_>>();
        outcomes.sort_unstable();
        assert_eq!(
            outcomes,
            [
                ("clawbotLive", "not_attempted"),
                ("customWebhook", "accepted"),
                ("qqBot", "not_attempted"),
                ("serverChanMax", "not_attempted"),
                ("systemNotification", "not_attempted"),
            ]
        );
        let serialized = history.to_string();
        for sensitive in ["private-", "scx-", "127.0.0.1"] {
            assert!(!serialized.contains(sensitive));
        }
    }

    #[tokio::test]
    async fn queued_targets_keep_only_their_original_grants_at_submission() {
        use axum::{extract::OriginalUri, response::Redirect, routing::post, Router};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let router = Router::new()
            .route(
                "/redirect",
                post(|| async { Redirect::temporary("/other") }),
            )
            .fallback(post(move |uri: OriginalUri| async move {
                tx.send(uri.path().to_owned()).unwrap();
            }));
        let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let config = Arc::new(AppConfigState::open(&root, &root));
        let hook = |id: &str| json!({"id":id,"type":"customWebhook","url":format!("{base}/{id}"),"body":"{}"});
        let settings = json!({
            "version":"1.0","instances":[],
            "settings":{"externalNotification":{
                "delivery":{"enable":true,"sendOnRadiantCatch":true},
                "configs":[hook("a"), hook("b")]
            }}
        });
        let save = |value| config.commit(config.snapshot().revision, value).unwrap();
        for (edit, expected) in [
            ("unchanged", vec!["/a", "/b"]),
            ("off", vec![]),
            ("off_on", vec![]),
            ("event_off_on", vec![]),
            ("disable_a", vec!["/b"]),
            ("replace_restore", vec!["/b"]),
            ("rename_add", vec!["/a", "/b"]),
        ] {
            save(settings.clone());
            let snapshot = config.snapshot();
            let plan =
                Plan::capture_with_weixin(&config, &snapshot, Some("sendOnRadiantCatch"), || None)
                    .unwrap();
            let targets = plan.resolve_with_weixin(&config, &snapshot, || None, |_| true);
            // The original targets are already prepared. Do not resolve again.
            let mut next = settings.clone();
            let notification = &mut next["settings"]["externalNotification"];
            match edit {
                "off" | "off_on" => notification["delivery"]["enable"] = json!(false),
                "event_off_on" => notification["delivery"]["sendOnRadiantCatch"] = json!(false),
                "disable_a" => notification["configs"][0]["enabled"] = json!(false),
                "replace_restore" => notification["configs"][0]["url"] = json!(format!("{base}/x")),
                "rename_add" => {
                    notification["configs"][0]["name"] = json!("renamed");
                    notification["configs"]
                        .as_array_mut()
                        .unwrap()
                        .push(hook("new"));
                }
                _ => {}
            }
            save(next);
            if matches!(edit, "off_on" | "event_off_on" | "replace_restore") {
                save(settings.clone());
            }
            let results =
                crate::delivery::dispatch(targets, "test".into(), "ok".into(), None).await;
            assert_eq!(results.len(), 2);
            for result in results {
                let (id, _, evidence) = result.evidence();
                let receipt = serde_json::to_value(evidence).unwrap();
                if expected.contains(&format!("/{id}").as_str()) {
                    assert!(result.accepted(), "{edit} {id}");
                } else {
                    assert_eq!(receipt["status"], "not_attempted", "{edit} {id}");
                    assert_eq!(receipt["currentSegment"]["state"], "not_started");
                }
            }
            let mut seen = Vec::new();
            while let Ok(path) = rx.try_recv() {
                seen.push(path);
            }
            seen.sort();
            assert_eq!(seen, expected, "{edit}");
        }
        let mut redirect = settings.clone();
        redirect["settings"]["externalNotification"]["configs"] = json!([hook("redirect")]);
        save(redirect);
        let snapshot = config.snapshot();
        let targets = Plan::capture_with_weixin(&config, &snapshot, None, || None)
            .unwrap()
            .resolve_with_weixin(&config, &snapshot, || None, |_| true);
        let results = crate::delivery::dispatch(targets, "test".into(), "ok".into(), None).await;
        assert!(!results[0].accepted());
        assert!(
            rx.try_recv().is_err(),
            "a redirect must not replay the POST"
        );
        let sample = serde_json::from_value(hook("redirect")).unwrap();
        let manual = maapetit_notification::test_external_notification_v2(sample, None).await;
        assert!(manual.accepted());
        assert_eq!(rx.try_recv().unwrap(), "/other");
        server.abort();
        drop(config);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn final_check_observes_saves_during_the_runtime_probe() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let config = Arc::new(AppConfigState::open(&root, &root));
        for revoke in [false, true] {
            let host = Arc::clone(&config);
            let probes = AtomicUsize::new(0);
            let guard = config.notification_guard(move |snapshot| {
                if snapshot.value["settings"]["revoked"] == true {
                    return false;
                }
                let probe = probes.fetch_add(1, Ordering::Relaxed);
                if probe < 3 {
                    let value = json!({
                        "version":"1.0","instances":[],
                        "settings":{"name":probe,"revoked":revoke}
                    });
                    host.commit(snapshot.revision, value).unwrap();
                }
                true
            });
            assert_eq!(guard.try_start(|| true, || true), (!revoke).then_some(true));
        }
        let guard = config.notification_guard(|_| true);
        assert!(guard.try_start(|| false, || ()).is_none());
        drop(config);
        assert!(guard.try_start(|| true, || ()).is_none());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn total_and_event_switch_changes_invalidate_only_related_plans() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let config = AppConfigState::open(&root, &root);
        let settings = |enable, catch| {
            json!({
                "version":"1.0", "instances":[],
                "settings":{"externalNotification":{
                    "delivery":{"enable":enable,"sendOnRadiantCatch":catch},
                    "configs":[{"id":"hook","type":"customWebhook","url":"http://127.0.0.1:1","body":"{}"}]
                }}
            })
        };
        let rev = config.commit(0, settings(true, true)).unwrap();
        let snapshot = config.snapshot();
        let catch = Plan::capture(&config, &snapshot, Some("sendOnRadiantCatch")).unwrap();
        let progress = Plan::capture(&config, &snapshot, None).unwrap();
        let rev = config.commit(rev, settings(true, false)).unwrap();
        let rev = config.commit(rev, settings(true, true)).unwrap();
        let snapshot = config.snapshot();
        assert!(catch.resolve(&config, &snapshot, |_| true).is_empty());
        assert_eq!(progress.resolve(&config, &snapshot, |_| true).len(), 1);
        let progress = Plan::capture(&config, &snapshot, None).unwrap();
        let rev = config.commit(rev, settings(false, true)).unwrap();
        assert!(Plan::capture(&config, &config.snapshot(), None).is_none());
        config.commit(rev, settings(true, true)).unwrap();
        assert!(progress
            .resolve(&config, &config.snapshot(), |_| true)
            .is_empty());
        drop(config);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn server_chan_max_destination_requires_valid_key_and_tracks_revision() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let config = AppConfigState::open(&root, &root);
        let key = "scx-310529-Ab3Ab3Ab3Ab3Ab3Ab3Ab3Ab3";
        let replacement = "scx-314159-Qw8Er7Ty6Ui5Op4As3Df2Gh1";
        let settings = |key: &str| {
            json!({
                "version":"1.0", "instances":[],
                "settings":{"externalNotification":{
                    "delivery":{"enable":true},
                    "configs":[
                        {"id":"scm","type":"serverChanMax","enabled":true,"sendKey":key},
                        {"id":"bad","type":"serverChanMax","enabled":true,"sendKey":"bad-key"},
                        {"id":"off","type":"serverChanMax","enabled":false,"sendKey":key}
                    ]
                }}
            })
        };
        let rev = config.commit(0, settings(key)).unwrap();
        let snapshot = config.snapshot();
        let plan = Plan::capture_with_weixin(&config, &snapshot, None, || None).unwrap();
        let targets = plan.resolve_with_weixin(&config, &snapshot, || None, |_| true);
        assert_eq!(targets.len(), 1);
        assert_eq!(targets[0].0.id, "scm");
        assert_eq!(targets[0].0.kind, "serverChanMax");
        assert_eq!(targets[0].0.send_key.as_deref(), Some(key));

        let stale = Plan::capture_with_weixin(&config, &snapshot, None, || None).unwrap();
        config.commit(rev, settings(replacement)).unwrap();
        assert!(stale
            .resolve_with_weixin(&config, &config.snapshot(), || None, |_| true)
            .is_empty());
        drop(config);
        std::fs::remove_dir_all(root).unwrap();

        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let config = AppConfigState::open(&root, &root);
        config
            .commit(
                0,
                json!({
                    "version":"1.0", "instances":[],
                    "settings":{"externalNotification":{
                        "delivery":{"enable":true},
                        "configs":[
                            {"id":"bad","type":"serverChanMax","enabled":true,"sendKey":"bad-key"},
                            {"id":"off","type":"serverChanMax","enabled":false,"sendKey":key}
                        ]
                    }}
                }),
            )
            .unwrap();
        let snapshot = config.snapshot();
        assert!(Plan::capture_with_weixin(&config, &snapshot, None, || None).is_none());
        drop(config);
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn history_limit_does_not_reduce_or_reorder_planned_channels() {
        let root = tempfile::tempdir().unwrap();
        let config = AppConfigState::open(root.path(), root.path());
        let configs: Vec<_> = (0..65).map(|i| json!({
            "id":format!("slot-{i}"), "type":"customWebhook",
            "url":"http://127.0.0.1:1", "body":"{}"
        })).collect();
        config.commit(0, json!({
            "version":"1.0", "instances":[],
            "settings":{"externalNotification":{"delivery":{"enable":true},"configs":configs}}
        })).unwrap();
        let snapshot = config.snapshot();
        let mut plan = Plan::capture_with_weixin(&config, &snapshot, None, || None).unwrap();
        plan.desktop = None;
        let recipients = plan.recipients();
        let targets = plan.resolve_with_weixin(&config, &snapshot, || None, |_| true);
        assert_eq!(recipients.len(), 65);
        assert_eq!(targets.len(), 65);
        for (index, (recipient, (target, _))) in recipients.iter().zip(targets).enumerate() {
            assert_eq!(recipient.id, format!("slot-{index}"));
            assert_eq!(target.id, recipient.id);
        }
    }

}
