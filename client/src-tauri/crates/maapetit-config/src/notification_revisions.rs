use serde_json::Value;
use std::collections::HashMap;

// Only registered automatic delivery switches may authorize a plan.
const SWITCHES: [(&str, bool); 5] = [
    ("enable", false),
    ("sendWhenComplete", true),
    ("sendWhenError", true),
    ("sendWhenStopped", false),
    ("sendOnRadiantCatch", true),
];

pub fn preference(delivery: &Value, key: &str) -> bool {
    SWITCHES.iter().any(|&(name, default)| {
        name == key && delivery[name].as_bool().unwrap_or(default)
    })
}

pub fn bot_commands_enabled(delivery: &Value) -> bool {
    delivery["botCommands"]
        .as_bool()
        .or_else(|| delivery["qqCommands"].as_bool())
        .unwrap_or(false)
}

pub fn channels(notification: &Value) -> impl Iterator<Item = (String, &Value)> {
    let configs = notification["configs"].as_array().into_iter().flatten();
    // Index the physical slots once. Project from the borrowed snapshot in
    // source order, retaining gaps for invalid and ambiguous channel IDs.
    let mut counts = HashMap::new();
    let slots: Vec<_> = configs.inspect(|channel| {
        if let Some(id) = channel["id"].as_str().filter(|id| !id.is_empty()) {
            *counts.entry(id).or_insert(0usize) += 1;
        }
    }).collect();
    slots.into_iter()
        .enumerate()
        .filter_map(move |(index, channel)| {
            channel.as_object()?;
            let id = channel["id"].as_str().filter(|id| !id.is_empty());
            let key = match id {
                Some(id) if counts.get(id) == Some(&1) => {
                    format!("id:{id}")
                }
                Some(_) => return None,
                None => format!("legacy:{index}"),
            };
            channel.as_object().map(|_| (key, channel))
        })
}

#[derive(Clone, Default)]
pub(crate) struct NotificationRevisions {
    tasks: HashMap<(String, String), TaskRevisions>,
    switches: [u64; SWITCHES.len()],
    channels: HashMap<String, u64>,
    query: u64,
    control: u64,
    primary_qq: u64,
}

#[derive(Clone, Copy, Default)]
struct TaskRevisions {
    interval: u64,
    no_catch: u64,
}

use crate::progress_options;

// Ambiguous keys have no owner. Restoring uniqueness starts a fresh revision
// even if the runner never observed the duplicate between configuration writes.
fn unique_items(list: &Value) -> impl Iterator<Item = (&str, &Value)> {
    let mut by_id = HashMap::new();
    for item in list.as_array().into_iter().flatten() {
        if let Some(id) = item["id"].as_str().filter(|id| !id.is_empty()) {
            by_id
                .entry(id)
                .and_modify(|slot| *slot = None)
                .or_insert(Some(item));
        }
    }
    by_id.into_iter().filter_map(|(id, item)| Some((id, item?)))
}

fn notification_tasks(data: &Value) -> HashMap<(String, String), &Value> {
    let mut result = HashMap::new();
    for (id, instance) in unique_items(&data["instances"]) {
        for (key, task) in unique_items(&instance["tasks"]) {
            if progress_options(task).is_some()
                || task["optionValues"]
                    .get("SharedFishing_NoCatchNotify")
                    .is_some()
            {
                result.insert((id.to_owned(), key.to_owned()), task);
            }
        }
    }
    result
}

impl TaskRevisions {
    fn advance(mut self, previous: Option<&Value>, next: &Value, revision: u64) -> Self {
        let previous = previous.filter(|old| old["taskName"] == next["taskName"]);
        let no_catch =
            |task: &Value| task["optionValues"]["SharedFishing_NoCatchNotify"]["value"] == true;
        if previous.is_none_or(|old| no_catch(old) != no_catch(next)) {
            self.no_catch = revision;
        }
        if previous.is_none_or(|old| progress_options(old) != progress_options(next)) {
            self.interval = revision;
        }
        self
    }
}

impl NotificationRevisions {
    fn task(&self, instance: &str, task: &str) -> TaskRevisions {
        self.tasks
            .get(&(instance.to_owned(), task.to_owned()))
            .copied()
            .unwrap_or_default()
    }

    pub(crate) fn no_catch(&self, instance: &str, task: &str) -> u64 {
        self.task(instance, task).no_catch
    }

    pub(crate) fn progress_interval(&self, instance: &str, task: &str) -> u64 {
        self.task(instance, task)
            .interval
            .max(self.switch("enable"))
    }

    pub(crate) fn initial(value: &Value) -> Self {
        Self {
            channels: channels(&value["settings"]["externalNotification"])
                .map(|(key, _)| (key, 0))
                .collect(),
            ..Self::default()
        }
    }

    pub(crate) fn contains_channel(&self, key: &str) -> bool {
        self.channels.contains_key(key)
    }

    pub(crate) fn advance(
        &self,
        previous: &Value,
        next: &Value,
        project: &str,
        revision: u64,
    ) -> Self {
        // Preserve off/on and period changes even between runner polls.
        let old = notification_tasks(previous);
        let tasks = notification_tasks(next)
            .into_iter()
            .map(|(key, task)| {
                let revisions = self.tasks.get(&key).copied().unwrap_or_default();
                let updated = revisions.advance(old.get(&key).copied(), task, revision);
                (key, updated)
            })
            .collect();
        // Compare the persisted configuration without keeping a second copy of credentials.
        let previous = &previous["settings"]["externalNotification"];
        let next = &next["settings"]["externalNotification"];
        // Task revisions still advance on non-notification saves. Avoid
        // reopening credentials or recomputing any unchanged grants.
        if previous == next {
            let mut retained = self.clone();
            retained.tasks = tasks;
            return retained;
        }
        let before: HashMap<_, _> = channels(previous).collect();
        let same_fields = |a: &Value, b: &Value| {
            if let (Some(a), Some(b)) = (a.as_object(), b.as_object()) {
                a.iter()
                    .filter(|(key, _)| key.as_str() != "name")
                    .eq(b.iter().filter(|(key, _)| key.as_str() != "name"))
            } else {
                a == b
            }
        };
        let channels: HashMap<_, _> = channels(next)
            .map(|(key, value)| {
                let unchanged = before.get(&key).is_some_and(|old| {
                    if same_fields(old, value) {
                        return true;
                    }
                    // Re-encryption can change the nonce without changing the destination.
                    match (
                        crate::notification(project, old),
                        crate::notification(project, value),
                    ) {
                        (Ok(old), Ok(new)) => same_fields(&old, &new),
                        _ => false,
                    }
                });
                let version = if unchanged {
                    self.channel(&key)
                } else {
                    revision
                };
                (key, version)
            })
            .collect();
        let switches = std::array::from_fn(|index| {
            let (key, _) = SWITCHES[index];
            if preference(&previous["delivery"], key) == preference(&next["delivery"], key) {
                self.switches[index]
            } else {
                revision
            }
        });
        let bot_enabled = |notification: &Value| bot_commands_enabled(&notification["delivery"]);
        let bot_control = |notification: &Value| {
            bot_enabled(notification)
                && notification["delivery"]["botControl"]
                    .as_bool()
                    .unwrap_or(false)
        };
        let query = if bot_enabled(previous) != bot_enabled(next) {
            revision
        } else {
            self.query
        };
        let control = if bot_control(previous) != bot_control(next) {
            revision
        } else {
            self.control
        };
        // Use the same stable key and effective credential revision as automatic
        // delivery. Changing an unrelated backup account does not revoke a reply.
        let changed = match (primary_qq(previous), primary_qq(next)) {
            (Some((old, _)), Some((new, _))) => old != new || channels.get(&new) == Some(&revision),
            (None, None) => first_qq_slot(previous) != first_qq_slot(next),
            _ => true,
        };
        Self {
            tasks,
            switches,
            channels,
            query,
            control,
            primary_qq: if changed { revision } else { self.primary_qq },
        }
    }

    pub(crate) fn switch(&self, key: &str) -> u64 {
        SWITCHES
            .iter()
            .position(|(candidate, _)| *candidate == key)
            .map_or(0, |index| self.switches[index])
    }

    pub(crate) fn channel(&self, key: &str) -> u64 {
        self.channels.get(key).copied().unwrap_or_default()
    }

    pub(crate) fn bot_authorization(&self) -> u64 {
        self.query.max(self.control).max(self.primary_qq)
    }

    pub(crate) fn query(&self) -> u64 {
        self.query
    }

    pub(crate) fn control(&self) -> u64 {
        self.control
    }

    pub(crate) fn primary_qq(&self) -> u64 {
        self.primary_qq
    }
}

fn first_qq_slot(notification: &Value) -> Option<&Value> {
    notification["configs"]
        .as_array()?
        .iter()
        .find(|item| item["type"] == "qqBot" && item["enabled"] != false)
}

// Choose the command owner before validation. A duplicate, missing ID, locked
// secret or incomplete draft must never route commands to the next account.
pub(crate) fn primary_qq(notification: &Value) -> Option<(String, &Value)> {
    let first = first_qq_slot(notification)?;
    if first.get("enabled").is_some_and(|v| !v.is_boolean()) {
        return None;
    }
    let id = first["id"].as_str().filter(|id| !id.trim().is_empty())?;
    channels(notification).find(|(_, item)| item["id"] == id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn shared_preferences_and_revision_round_trip() {
        let cases: Value = serde_json::from_str(include_str!("../../../../tests/notificationPreferences.json")).unwrap();
        for case in cases.as_array().unwrap() {
            let input = &case["input"];
            for (key, _) in SWITCHES {
                assert_eq!(preference(input, key), case["expected"][key], "{key}");
            }
            assert_eq!(bot_commands_enabled(input), case["expected"]["botCommands"]);
            assert!(!preference(input, "futureFlag"));
        }
        for (key, _) in SWITCHES {
            let on = config(json!({(key): true}), vec![]);
            let off = config(json!({(key): false}), vec![]);
            let revoked = NotificationRevisions::default().advance(&on, &off, "", 1);
            assert_eq!(revoked.switch(key), 1);
            assert_eq!(revoked.advance(&off, &on, "", 2).switch(key), 2);
        }
    }

    fn config(delivery: Value, configs: Vec<Value>) -> Value {
        json!({"settings":{"externalNotification":{"delivery":delivery,"configs":configs}}})
    }

    #[test]
    fn malformed_slots_do_not_renumber_legacy_channels() {
        let notification = json!({"configs":[42, "bad", [], null, {}, {"id":"ok"}]});
        let keys: Vec<_> = channels(&notification).map(|(key, _)| key).collect();
        assert_eq!(keys, ["legacy:4", "id:ok"]);
    }

    #[test]
    fn channel_grant_survives_equivalent_secrets_but_not_key_rotation_and_undo() {
        let target = |url: &str, secret: &str| {
            config(
                json!({"enable":true}),
                vec![
                    json!({"id":"hook","type":"customWebhook","url":url,"body":"{}"}),
                    json!({"id":"qq","type":"qqBot","appId":"a","appSecret":secret,"userOpenid":"u"}),
                ],
            )
        };
        let original = target("https://example.invalid", "mock-original");
        let sealed = target("enc:v1:JSwhXT11e2YjMSIsJCUqYEQjFwA8DBA=", "mock-original");
        let changed = target("https://example.invalid", "mock-replacement");
        let state = NotificationRevisions::default()
            .advance(&original, &sealed, "MaaPetit", 1)
            .advance(&sealed, &changed, "MaaPetit", 2)
            .advance(&changed, &original, "MaaPetit", 3);
        assert_eq!(state.channel("id:hook"), 0);
        assert_eq!(state.channel("id:qq"), 3);
    }

    #[test]
    fn ordered_slots_drop_all_duplicates_and_preserve_legacy_positions() {
        for count in [0, 1, 65] {
            let configs: Vec<_> = (0..count).map(|i| json!({"id":i.to_string()})).collect();
            let value = json!({"configs":configs});
            let keys: Vec<_> = channels(&value).map(|(key, _)| key).collect();
            assert_eq!(keys, (0..count).map(|i| format!("id:{i}")).collect::<Vec<_>>());
        }
        let value = json!({"configs":[{"id":"a"},{"id":"b"},{},{"id":"a"},{"id":"b"},{"id":"a"},{"id":"z"}]});
        assert_eq!(channels(&value).map(|(key, _)| key).collect::<Vec<_>>(), ["legacy:2", "id:z"]);
    }

    #[test]
    fn initial_zero_grants_are_revoked_by_removal_and_legacy_reordering() {
        let a = json!({"url":"a"});
        let b = json!({"url":"b"});
        let old = config(json!({}), vec![a.clone(), b.clone(), json!({"id":"x"})]);
        let new = config(json!({}), vec![b, a]);
        let initial = NotificationRevisions::initial(&old);
        let same = initial.advance(&old, &old, "", 1);
        assert!(same.contains_channel("id:x"));
        assert_eq!(same.channel("id:x"), 0);
        let changed = same.advance(&old, &new, "", 2);
        assert!(!changed.contains_channel("id:x"));
        assert_eq!(changed.channel("legacy:0"), 2);
        assert_eq!(changed.channel("legacy:1"), 2);
    }

    #[test]
    fn queue_edits_do_not_restart_progress_for_a_running_task() {
        let mut data = json!({"instances":[{"id":"i","controllerName":"pc","tasks":[{
            "id":"a","taskName":"tree_chopping","enabled":true,
            "optionValues":{"TreeChopping_IntervalNotify":{"value":true}}
        }]}]});
        let mut state = NotificationRevisions::default();
        for (revision, field, value) in [
            (1, "enabled", json!(false)),
            (2, "enabledByController", json!({"pc":false})),
            (3, "enabled", json!(true)),
            (4, "enabledByController", json!({"pc":true})),
        ] {
            let mut next = data.clone();
            next["instances"][0]["tasks"][0][field] = value;
            state = state.advance(&data, &next, "test", revision);
            assert_eq!(state.progress_interval("i", "a"), 0);
            data = next;
        }
        let mut changed = data.clone();
        changed["instances"][0]["tasks"][0]["optionValues"]["TreeChopping_IntervalMinutes"] =
            json!({"values":{"minutes":"1"}});
        let state = state.advance(&data, &changed, "test", 5);
        assert_eq!(state.progress_interval("i", "a"), 5);
    }

    #[test]
    fn fishing_revisions_remember_transient_changes_and_ignore_queue_edits() {
        for (task_name, prefix) in [
            ("fishing_coastal", "CoastalFishing"),
            ("fishing_inland_lake", "InlandLakeFishing"),
            ("fishing_bazaar_bridge", "BazaarFishing"),
        ] {
            let toggle = format!("{prefix}_IntervalNotify");
            let minutes = format!("{prefix}_IntervalMinutes");
            let mut task = json!({"id":"a","taskName":task_name,"optionValues":{}});
            task["optionValues"][&toggle] = json!({"value":true});
            task["optionValues"][&minutes] = json!({"values":{"minutes":"30"}});
            let on = json!({
                "settings":{"externalNotification":{"delivery":{"enable":true}}},
                "instances":[
                    {"id":"i","tasks":[task]},
                    {"id":"other","tasks":[task]}
                ]
            });
            let restored = |changed: &Value| {
                NotificationRevisions::default()
                    .advance(&on, changed, "test", 1)
                    .advance(changed, &on, "test", 2)
            };
            let mut queued = on.clone();
            queued["instances"][0]["tasks"][0]["enabled"] = json!(false);
            queued["instances"][0]["tasks"][0]["enabledByController"] = json!({"pc":false});
            assert_eq!(restored(&queued).progress_interval("i", "a"), 0);

            let mut disabled = on.clone();
            disabled["instances"][0]["tasks"][0]["optionValues"][&toggle]["value"] = json!(false);
            let mut edited = on.clone();
            edited["instances"][0]["tasks"][0]["optionValues"][&minutes]["values"]["minutes"] =
                json!("10");
            let mut deleted = on.clone();
            deleted["instances"][0]["tasks"] = json!([]);
            let mut duplicate = on.clone();
            duplicate["instances"][0]["tasks"] = json!([task, {"id":"a","taskName":"other"}]);
            let mut ambiguous = on.clone();
            ambiguous["instances"]
                .as_array_mut()
                .unwrap()
                .push(json!({"id":"i"}));
            let mut switched = on.clone();
            switched["instances"][0]["tasks"][0]["taskName"] = json!("tree_chopping");
            for changed in [disabled, edited, deleted, duplicate, ambiguous, switched] {
                let state = restored(&changed);
                assert_eq!(state.progress_interval("i", "a"), 2);
                assert_eq!(state.progress_interval("other", "a"), 0);
            }
            let mut off = on.clone();
            off["settings"]["externalNotification"]["delivery"]["enable"] = json!(false);
            assert_eq!(restored(&off).progress_interval("i", "a"), 2);
        }
    }

    #[test]
    fn changing_modes_invalidates_identical_options() {
        let coastal = json!({"instances":[{"id":"i","tasks":[
            {"id":"a","taskName":"fishing_coastal","optionValues":{
                "CoastalFishing_IntervalNotify":{"value":true},
                "InlandLakeFishing_IntervalNotify":{"value":true}
            }}
        ]}]});
        let mut inland = coastal.clone();
        inland["instances"][0]["tasks"][0]["taskName"] = json!("fishing_inland_lake");
        let changed = NotificationRevisions::default().advance(&coastal, &inland, "test", 1);
        assert_eq!(changed.progress_interval("i", "a"), 1);
        let back = changed.advance(&inland, &coastal, "test", 2);
        assert_eq!(back.progress_interval("i", "a"), 2);
    }

    #[test]
    fn no_catch_and_progress_have_independent_task_revisions() {
        let task = json!({"id":"a","taskName":"fishing_coastal","optionValues":{
            "SharedFishing_NoCatchNotify":{"value":true},
            "CoastalFishing_IntervalNotify":{"value":true}
        }});
        let on = json!({"instances":[
            {"id":"i","tasks":[task]},
            {"id":"other","tasks":[task]}
        ]});
        let mut off = on.clone();
        off["instances"][0]["tasks"][0]["optionValues"]["SharedFishing_NoCatchNotify"]["value"] =
            json!(false);
        let state = NotificationRevisions::default()
            .advance(&on, &off, "test", 1)
            .advance(&off, &on, "test", 2);
        assert_eq!(state.no_catch("i", "a"), 2);
        assert_eq!(state.no_catch("other", "a"), 0);
        assert_eq!(state.task("i", "a").interval, 0);

        let mut changed = on.clone();
        changed["instances"][0]["tasks"][0]["optionValues"]["CoastalFishing_IntervalMinutes"] =
            json!({"values":{"minutes":"5"}});
        let state = state.advance(&on, &changed, "test", 3);
        assert_eq!(state.no_catch("i", "a"), 2);
        assert_eq!(state.progress_interval("i", "a"), 3);
    }

    #[test]
    fn no_catch_never_reuses_a_removed_ambiguous_or_replaced_task() {
        let task = json!({"id":"a","taskName":"fishing_coastal","optionValues":{
            "SharedFishing_NoCatchNotify":{"value":true}
        }});
        let on = json!({"instances":[{"id":"i","tasks":[task]}]});
        let mut removed = on.clone();
        removed["instances"][0]["tasks"] = json!([]);
        let mut duplicate = on.clone();
        duplicate["instances"][0]["tasks"] = json!([task, {"id":"a","taskName":"other"}]);
        let mut switched = on.clone();
        switched["instances"][0]["tasks"][0]["taskName"] = json!("fishing_inland_lake");
        for changed in [removed, duplicate, switched] {
            let state = NotificationRevisions::default()
                .advance(&on, &changed, "test", 1)
                .advance(&changed, &on, "test", 2);
            assert_eq!(state.no_catch("i", "a"), 2);
        }
    }

    #[test]
    fn tree_revision_tracks_only_this_task_and_the_master_switch() {
        let config = |enabled: bool, first: bool| json!({
            "settings":{"externalNotification":{"delivery":{"enable":enabled}}},
            "instances":[{"id":"i","tasks":[
                {"taskName":"tree_chopping","id":"a","optionValues":{"TreeChopping_IntervalNotify":{"value":first}}},
                {"taskName":"tree_chopping","id":"b","enabled":true}
            ]}]
        });
        let on = config(true, true);
        let off = config(true, false);
        let state = NotificationRevisions::default()
            .advance(&on, &off, "test", 1)
            .advance(&off, &on, "test", 2);
        assert_eq!(state.progress_interval("i", "a"), 2);
        assert_eq!(state.progress_interval("i", "b"), 0);
        let disabled = config(false, true);
        let state = state.advance(&on, &disabled, "test", 3).advance(&disabled, &on, "test", 4);
        assert_eq!(state.progress_interval("i", "b"), 4);
    }

    #[test]
    fn bot_authorization_advances_on_switch_off_and_on_without_intermediate_reads() {
        let previous = config(json!({"botCommands":true}), vec![]);
        let disabled = config(json!({"botCommands":false}), vec![]);
        let enabled = config(json!({"botCommands":true}), vec![]);
        let state = NotificationRevisions::default();
        let after_off = state.advance(&previous, &disabled, "project", 5);
        assert_eq!(after_off.bot_authorization(), 5);

        let after_on = after_off.advance(&disabled, &enabled, "project", 6);
        assert_eq!(after_on.bot_authorization(), 6);

        // An unrelated save keeps the authorization revision.
        let same = config(json!({"botCommands":true,"enable":true}), vec![]);
        assert_eq!(after_on.advance(&enabled, &same, "project", 7).bot_authorization(), 6);
    }

    #[test]
    fn bot_authorization_tracks_qq_channel_order_and_binding() {
        let a = json!({"type":"qqBot","enabled":true,"appId":"a","appSecret":"secret","userOpenid":"ua"});
        let b = json!({"type":"qqBot","enabled":true,"appId":"b","appSecret":"secret","userOpenid":"ub"});
        let first = config(json!({"botCommands":true}), vec![a.clone(), b.clone()]);
        let reordered = config(json!({"botCommands":true}), vec![b, a]);
        let after_reorder = NotificationRevisions::default().advance(&first, &reordered, "project", 8);
        assert_eq!(after_reorder.bot_authorization(), 8);
        let back = after_reorder.advance(&reordered, &first, "project", 9);
        assert_eq!(back.bot_authorization(), 9);
        assert_eq!(back.advance(&first, &first, "project", 10).bot_authorization(), 9);
    }

    #[test]
    fn bot_authorization_uses_the_legacy_switch_when_needed() {
        let new_off = config(json!({"botCommands":false}), vec![]);
        let legacy_off = config(json!({"qqCommands":false}), vec![]);
        let enabled = config(json!({"qqCommands":true}), vec![]);
        let empty = config(json!({}), vec![]);
        let after_legacy = NotificationRevisions::default().advance(&enabled, &legacy_off, "project", 4);
        assert_eq!(after_legacy.bot_authorization(), 4);
        assert_eq!(after_legacy.advance(&legacy_off, &new_off, "project", 5).bot_authorization(), 4);
        // Missing switch defaults to disabled, matching explicit false.
        assert_eq!(after_legacy.advance(&new_off, &empty, "project", 6).bot_authorization(), 4);
    }

    #[test]
    fn bot_authorization_tracks_separate_control_switch() {
        let query_only = config(json!({"botCommands":true,"botControl":false}), vec![]);
        let with_control = config(json!({"botCommands":true,"botControl":true}), vec![]);
        let after_on = NotificationRevisions::default().advance(&query_only, &with_control, "project", 11);
        assert_eq!(after_on.bot_authorization(), 11);
        let after_off = after_on.advance(&with_control, &query_only, "project", 12);
        assert_eq!(after_off.bot_authorization(), 12);
        let after_re_on = after_off.advance(&query_only, &with_control, "project", 13);
        assert_eq!(after_re_on.bot_authorization(), 13);
    }

    #[test]
    fn command_owner_must_be_the_first_enabled_qq_with_an_unambiguous_explicit_id() {
        let fallback = json!({"type":"qqBot","id":"other"});
        for invalid in [
            json!({"type":"qqBot"}),
            json!({"type":"qqBot","id":""}),
            json!({"type":"qqBot","id":" "}),
            json!({"type":"qqBot","id":"other"}),
            json!({"type":"qqBot","id":"hook"}),
            json!({"type":"qqBot","id":"malformed","enabled":"false"}),
        ] {
            let value = json!({"configs":[42, {"type":"customWebhook","id":"hook"},invalid,fallback]});
            assert!(primary_qq(&value).is_none());
        }
        let value = json!({"configs":[{"type":"qqBot","enabled":false},fallback]});
        assert_eq!(primary_qq(&value).unwrap().0, "id:other");
    }

    #[test]
    fn independent_commands_and_automatic_delivery_keep_only_their_actual_grants() {
        let qq = |id: &str, secret: &str| json!({
            "type":"qqBot","name":"same","id":id,"appId":"a","appSecret":secret,"userOpenid":"user"
        });
        let settings = |first: Value, second: Value| config(
            json!({"botCommands":true,"botControl":true,"enable":true}), vec![first, second]);
        let before = settings(qq("a", "first"), qq("b", "backup"));
        let edited = settings(qq("a", "first"), qq("b", "new"));
        let changed = settings(qq("a", "replaced"), qq("b", "new"));
        let swapped = settings(qq("b", "new"), qq("a", "first"));
        let after = NotificationRevisions::default().advance(&before, &edited, "", 1);
        assert_eq!(after.bot_authorization(), 0);
        assert_eq!(after.channel("id:b"), 1);
        let rotated = after.advance(&edited, &changed, "", 2).advance(&changed, &edited, "", 3);
        assert_eq!(rotated.primary_qq(), 3);
        assert_eq!(rotated.control(), 0);
        let moved = rotated.advance(&edited, &swapped, "", 4).advance(&swapped, &edited, "", 5);
        assert_eq!(moved.primary_qq(), 5);
        assert_eq!(moved.channel("id:a"), 3);
        let mut query = edited.clone();
        query["settings"]["externalNotification"]["delivery"]["botControl"] = json!(false);
        let only = moved.advance(&edited, &query, "", 6).advance(&query, &edited, "", 7);
        assert_eq!(only.primary_qq(), 5);
        assert_eq!(only.control(), 7);
        assert_eq!(only.query(), 0);
        let mut duplicate = edited.clone();
        duplicate["settings"]["externalNotification"]["configs"][1] = json!({"type":"customWebhook","id":"a"});
        let revoked = only.advance(&edited, &duplicate, "", 8).advance(&duplicate, &edited, "", 9);
        assert_eq!(revoked.primary_qq(), 9);
        assert_eq!(revoked.channel("id:a"), 9);
        assert_eq!(revoked.control(), 7);
    }

}
