//! Resolve saved MaaPetit options in project, resource, controller and task order.
use maapetit_maa::TaskConfig;
use serde_json::{json, Value};
use std::collections::HashMap;

pub(super) fn items(value: &Value) -> &[Value] {
    value.as_array().map(Vec::as_slice).unwrap_or_default()
}

/// A task can narrow its controller and resource scope.
fn compatible(item: &Value, controller: &Value, resource: &Value) -> bool {
    [("controller", controller), ("resource", resource)]
        .into_iter()
        .all(|(key, definition)| {
            let allowed = items(&item[key]);
            allowed.is_empty() || allowed.contains(&definition["name"])
        })
}

/// Merge nested custom action parameters before Maa's shallow node replacement.
fn merge(current: &mut Value, new: &Value) {
    if let (Some(object), Some(fields)) = (current.as_object_mut(), new.as_object()) {
        for (key, value) in fields {
            merge(object.entry(key).or_insert(Value::Null), value);
        }
    } else {
        current.clone_from(new);
    }
}

fn substitute(value: &mut Value, inputs: &HashMap<String, Value>) {
    match value {
        Value::String(text) => {
            if let Some(replacement) = inputs.get(text) {
                value.clone_from(replacement);
                return;
            }
            let mut rest = text.as_str();
            let mut out = String::new();
            while let Some((before, after)) = rest.split_once('{') {
                out.push_str(before);
                let Some((name, tail)) = after.split_once('}') else {
                    out.push('{');
                    rest = after;
                    break;
                };
                let token = format!("{{{name}}}");
                match inputs.get(&token) {
                    Some(Value::String(s)) => out.push_str(s),
                    Some(v) => out.push_str(&v.to_string()),
                    None => out.push_str(&token),
                }
                rest = tail;
            }
            out.push_str(rest);
            *text = out;
        }
        Value::Object(map) => {
            for node in map.values_mut() {
                substitute(node, inputs);
            }
        }
        Value::Array(list) => {
            for node in list {
                substitute(node, inputs);
            }
        }
        _ => {}
    }
}

/// Borrow immutable declarations while compiling a single instance.
pub(super) struct Options<'a> {
    pub project: &'a Value,
    pub controller: &'a Value,
    pub resource: &'a Value,
    pub global: &'a Value,
}
impl Options<'_> {
    fn collect(
        &self,
        keys: &Value,
        values: &Value,
        out: &mut Vec<Value>,
        depth: u8,
    ) -> Result<(), String> {
        if depth > 32 {
            return Err("嵌套选项过深".into());
        }
        for key in items(keys) {
            let key = key.as_str().ok_or("无效选项名称")?;
            let option = &self.project["option"][key];
            if !compatible(option, self.controller, self.resource) {
                continue;
            }
            let saved = &values[key];
            let default = &option["default_case"];
            match option["type"].as_str().unwrap_or("select") {
                "input" => {
                    let mut parameters = HashMap::new();
                    for input in items(&option["inputs"]) {
                        let name = input["name"].as_str().ok_or("输入项缺少名称")?;
                        let secret = saved["encryptedValues"][name]
                            .as_str()
                            .map(|encoded| {
                                let prefix = self.project["name"]
                                    .as_str()
                                    .filter(|v| !v.is_empty())
                                    .map_or_else(
                                        || "MXU-INPUT".to_owned(),
                                        |name| format!("MXU-INPUT-{name}"),
                                    );
                                maapetit_config::decrypt_legacy_secret(
                                    encoded,
                                    &format!("{prefix}-{key}-{name}"),
                                )
                                .map_err(|_| format!("无法读取 {key}.{name}"))
                            })
                            .transpose()?;
                        let text = secret
                            .as_deref()
                            .or_else(|| saved["values"][name].as_str())
                            .or_else(|| input["default"].as_str())
                            .unwrap_or_default();
                        let value = match input["pipeline_type"].as_str() {
                            Some("int") => json!(text
                                .trim()
                                .parse::<i64>()
                                .map_err(|_| format!("无效整数 {key}.{name}"))?),
                            Some("bool") => json!(matches!(
                                text.to_ascii_lowercase().as_str(),
                                "1" | "true" | "yes" | "y"
                            )),
                            _ => json!(text),
                        };
                        parameters.insert(format!("{{{name}}}"), value);
                    }
                    if let Some(template) = option.get("pipeline_override") {
                        let mut node = template.clone();
                        substitute(&mut node, &parameters);
                        out.push(node);
                    }
                }
                "checkbox" => {
                    let selected = saved.get("caseNames").unwrap_or(default);
                    for case in items(&option["cases"]) {
                        if items(selected).contains(&case["name"]) {
                            out.extend(case.get("pipeline_override").cloned());
                        }
                    }
                }
                "switch" | "select" => {
                    let cases = items(&option["cases"]);
                    let choice = if let Some(on) = saved["value"].as_bool() {
                        Some(if on { "Yes" } else { "No" })
                    } else {
                        saved["caseName"]
                            .as_str()
                            .or_else(|| default.as_str())
                            .or_else(|| cases.first()?.get("name")?.as_str())
                    };
                    let case = cases
                        .iter()
                        .find(|c| c["name"].as_str() == choice)
                        .ok_or_else(|| format!("无效选项 {key}"))?;
                    out.extend(case.get("pipeline_override").cloned());
                    self.collect(&case["option"], values, out, depth + 1)?;
                }
                other => return Err(format!("不支持的选项类型 {other}")),
            }
        }
        Ok(())
    }

    /// Resolve only project-declared tasks. Unknown actions require local attention.
    pub fn tasks(&self, instance: &Value) -> Result<Vec<TaskConfig>, String> {
        let mut tasks = Vec::new();
        for saved in items(&instance["tasks"]) {
            let name = saved["taskName"].as_str().ok_or("缺少任务名")?;
            let enabled = self.controller["name"]
                .as_str()
                .and_then(|key| saved["enabledByController"][key].as_bool())
                .unwrap_or(saved["enabled"] == true);
            if !enabled {
                continue;
            }
            let (scope, entry) = name
                .strip_prefix("__MXU_PRETASK__")
                .map_or(("task", name), |key| ("pretask", key));
            let def = items(&self.project[scope])
                .iter()
                .find(|v| v["name"] == entry)
                .ok_or_else(|| format!("需要桌面端处理的任务 {name}"))?;
            if scope == "pretask" && entry != "start_game" {
                return Err(format!("未知预任务 {name}"));
            }
            if !compatible(def, self.controller, self.resource) {
                continue;
            }
            let mut overrides = Vec::new();
            overrides.extend(def.get("pipeline_override").cloned());
            self.collect(
                &self.project["global_option"],
                self.global,
                &mut overrides,
                0,
            )?;
            for scope in [self.resource, self.controller, def] {
                self.collect(&scope["option"], &saved["optionValues"], &mut overrides, 0)?;
            }
            let mut parameters = HashMap::<String, Value>::new();
            for item in &mut overrides {
                let nodes = item.as_object_mut().ok_or("无效的任务覆盖项")?;
                for (name, node) in nodes {
                    if let Some(params) = node.get_mut("custom_action_param") {
                        let merged = parameters.entry(name.clone()).or_default();
                        merge(merged, params);
                        params.clone_from(merged);
                    }
                }
            }
            tasks.push(TaskConfig {
                entry: def["entry"].as_str().ok_or("缺少入口")?.to_owned(),
                task_name: Some(name.to_owned()),
                selected_task_id: saved["id"].as_str().map(str::to_owned),
                pipeline_override: serde_json::to_string(&overrides).map_err(|e| e.to_string())?,
                options: None,
            });
        }
        // Launch entries must precede ordinary pipeline tasks, regardless of list order.
        tasks.sort_by_key(|t| {
            !t.task_name
                .as_deref()
                .is_some_and(|name| name.starts_with("__MXU_PRETASK__"))
        });
        Ok(tasks)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn real_project_defaults_compile_with_imported_global_options() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../..");
        let store = maapetit_config::AppConfigState::open(
            &root,
            &std::env::temp_dir().join("maapetit-empty-fixture"),
        );
        let pi = store.interface().unwrap();
        assert!(!items(&pi["global_option"]).is_empty());
        let options = Options {
            project: pi,
            controller: &pi["controller"][0],
            resource: &pi["resource"][0],
            global: &Value::Null,
        };
        let tasks = items(&pi["task"])
            .iter()
            .map(|def| json!({"taskName":def["name"],"enabled":true}))
            .collect::<Vec<_>>();
        let pretask = options
            .tasks(&json!({"tasks":[{"taskName":"__MXU_PRETASK__start_game","enabled":true}]}))
            .unwrap();
        assert_eq!(pretask[0].entry, "MaaPetit_StartGame");
        let planned = options.tasks(&json!({"tasks":tasks})).unwrap();
        assert!(planned
            .iter()
            .any(|t| t.pipeline_override.contains("max_quality")));
    }
}
