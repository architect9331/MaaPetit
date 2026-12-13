//! Explicit browser projection. Fields added to the disk format remain local.
use crate::AppConfigState;
use serde_json::{json, Value};

/// Copy only fields owned by this view.
fn select(source: &Value, fields: &[&str]) -> Value {
    Value::Object(
        fields
            .iter()
            .filter_map(|&key| Some((key.to_owned(), source.get(key)?.clone())))
            .collect(),
    )
}
const SETTINGS: &[&str] = &[
    "language",
    "theme",
    "accentColor",
    "backgroundOpacity",
    "showOptionPreview",
    "screenshotFrameRate",
    "setupVersion",
    "onboardingCompleted",
];
const INSTANCE: &[&str] = &[
    "id",
    "name",
    "controllerName",
    "resourceName",
    "controllerId",
    "resourceId",
];
const TASK: &[&str] = &[
    "id",
    "taskName",
    "enabled",
    "enabledByController",
    "expanded",
    "collapsedOptions",
    "customName",
];

/// Project only declared options and exclude password and filesystem inputs.
fn task_view(task: &Value, project: Option<&Value>) -> Value {
    let mut visible = select(task, TASK);
    let mut options = serde_json::Map::new();
    for (key, value) in task["optionValues"].as_object().into_iter().flatten() {
        let Some(def) = project.and_then(|pi| pi["option"].get(key)) else {
            continue;
        };
        let view = match value["type"].as_str() {
            Some("select") => select(value, &["type", "caseName"]),
            Some("checkbox") => select(value, &["type", "caseNames"]),
            Some("switch") => select(value, &["type", "value"]),
            Some("input" | "hotkey") => {
                let mut input = select(value, &["type"]);
                let mut fields = serde_json::Map::new();
                for field in def["inputs"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .chain(def["hotkeys"].as_array().into_iter().flatten())
                {
                    if field["password"] == true
                        || matches!(field["input_type"].as_str(), Some("file" | "directory"))
                    {
                        continue;
                    }
                    if let Some(name) = field["name"].as_str() {
                        if let Some(text) = value["values"][name].as_str() {
                            fields.insert(name.to_owned(), json!(text));
                        }
                    }
                }
                input["values"] = Value::Object(fields);
                input
            }
            _ => continue,
        };
        options.insert(key.clone(), view);
    }
    visible["optionValues"] = Value::Object(options);
    visible
}

/// Restrict remote edits to task selection and presentation.
/// Host actions, schedules and saved device paths remain local.
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WebChange {
    revision: u64,
    instances: Box<[Selection]>,
}
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Selection {
    id: Box<str>,
    tasks: Box<[Toggle]>,
}
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Toggle {
    id: Box<str>,
    enabled: bool,
    enabled_by_controller: Option<std::collections::HashMap<String, bool>>,
}

impl AppConfigState {
    /// Return a versioned view, excluding credentials even after failed migration.
    pub fn web_config(&self) -> Value {
        let snapshot = self.snapshot();
        let data = &snapshot.value;
        let mut view = select(
            data,
            &[
                "version",
                "lastActiveInstanceId",
                "presetInitialized",
                "nikkiPresetVersion",
                "interfaceTaskSnapshot",
                "newTaskNames",
            ],
        );
        view["settings"] = select(&data["settings"], SETTINGS);
        if data["settings"]["backgroundImage"].is_string() {
            view["settings"]["backgroundImage"] = json!("managed");
        }
        view["instances"] = Value::Array(
            data["instances"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|instance| {
                    let mut public = select(instance, INSTANCE);
                    public["tasks"] = Value::Array(
                        instance["tasks"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .map(|task| task_view(task, self.interface()))
                            .collect(),
                    );
                    public
                })
                .collect(),
        );
        json!({"revision":snapshot.revision,"config":view})
    }

    /// Merge into the local snapshot. A concurrent writer causes a conflict.
    pub fn apply_web(&self, change: WebChange) -> Result<u64, String> {
        let snapshot = self.snapshot();
        if snapshot.revision != change.revision {
            return Err("配置版本已过期".into());
        }
        let mut config = (*snapshot.value).clone();
        for selection in change.instances {
            let instance = find(&mut config["instances"], &selection.id)?;
            for toggle in selection.tasks {
                let task = find(&mut instance["tasks"], &toggle.id)?;
                task["enabled"] = Value::Bool(toggle.enabled);
                if let Some(states) = toggle.enabled_by_controller {
                    task["enabledByController"] = json!(states);
                }
            }
        }
        self.save_config(change.revision, config)
    }
}
/// Unknown items cannot create local tasks or instances.
fn find<'a>(items: &'a mut Value, id: &str) -> Result<&'a mut Value, String> {
    items
        .as_array_mut()
        .into_iter()
        .flatten()
        .find(|item| item["id"] == id)
        .ok_or_else(|| "未知实例或任务".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exclude_secret_and_local_input_fields() {
        let project = json!({"option":{"form":{"inputs":[{"name":"password","password":true},{"name":"path","input_type":"file"},{"name":"label"}]}}});
        let task = json!({"optionValues":{"form":{"type":"input","values":{"password":"secret","path":"secret","label":"visible"},"encryptedValues":{"password":"secret"}}}});
        let view = task_view(&task, Some(&project));
        assert!(!view.to_string().contains("secret"));
        assert_eq!(view["optionValues"]["form"]["values"]["label"], "visible");
    }

    #[test]
    fn internal_fields_never_round_trip() {
        let dir = std::env::temp_dir().join(format!(
            "maapetit-view-{}-{}",
            std::process::id(),
            chrono::Local::now().timestamp_micros()
        ));
        let store = AppConfigState::open(&dir, &dir);
        store.save_config(0,json!({"version":"1","settings":{"mirrorChyan":{"cdk":"secret"},"proxy":{"url":"secret"},"backgroundImage":"secret"},"instances":[{"id":"a","preActions":["secret"],"tasks":[{"id":"b","enabled":false}]}]})).unwrap();
        assert!(!store.web_config().to_string().contains("secret"));
        assert!(serde_json::from_value::<WebChange>(
            json!({"revision":1,"instances":[],"settings":{}})
        )
        .is_err());
        store.apply_web(serde_json::from_value(json!({"revision":1,"instances":[{"id":"a","tasks":[{"id":"b","enabled":true}]}]})).unwrap()).unwrap();
        let saved = store.snapshot().value;
        assert_eq!(saved["settings"]["proxy"]["url"], "secret");
        assert_eq!(saved["instances"][0]["tasks"][0]["enabled"], true);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
