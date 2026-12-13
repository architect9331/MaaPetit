//! Headless execution of saved instances without a browser or a WebView.
use super::{
    history::{Outcome, Run, Trigger},
    options::{items, Options},
    schedule, RunPlan,
};
use maapetit_config::AppConfigState;
use maapetit_maa::{self as maa, ControllerConfig, EventBus, MaaState, TaskStart};
use serde_json::{json, Value};
use std::{sync::Arc, time::Duration};

/// Resolve a declared controller or resource without accepting client-supplied paths.
fn named<'a>(definitions: &'a Value, name: &Value) -> Result<&'a Value, String> {
    let candidates = items(definitions);
    let selected = match name.as_str().filter(|s| !s.is_empty()) {
        Some(key) => candidates.iter().find(|v| v["name"] == key),
        None => candidates.first(),
    };
    selected.ok_or_else(|| format!("未找到项目定义 {name}"))
}

/// Discover fresh handles on every reconnect. Never persist an HWND or PipeWire node.
async fn discover(
    maa: Arc<MaaState>,
    definition: &Value,
    device: &Value,
) -> Result<ControllerConfig, String> {
    let side = definition["display_short_side"]
        .as_i64()
        .and_then(|n| i32::try_from(n).ok());
    match definition["type"].as_str() {
        Some("Win32") => {
            let win = &definition["win32"];
            let windows = maa::find_win32_windows(
                maa,
                win["class_regex"].as_str().map(str::to_owned),
                win["window_regex"].as_str().map(str::to_owned),
            )
            .await?;
            let mut candidates = windows.iter().filter(|v| {
                device["windowName"]
                    .as_str()
                    .is_none_or(|s| s.is_empty() || s == v.window_name)
            });
            let window = candidates.next().ok_or("未发现匹配的游戏窗口")?;
            if candidates.next().is_some() {
                return Err("多个窗口匹配，无法自动选择".into());
            }
            let capture = |name: &Value| match name.as_str() {
                Some("FramePool") => Ok(2),
                Some("GDI") => Ok(1),
                Some("DXGI_DesktopDup_Window") => Ok(8),
                Some("PrintWindow") => Ok(16),
                Some("ScreenDC") => Ok(32),
                _ => Err("未知截图方式"),
            };
            let input = |name: &Value| match name.as_str() {
                Some("Seize") => Ok(1),
                Some("SendMessage") => Ok(2),
                Some("PostMessage") => Ok(4),
                _ => Err("未知输入方式"),
            };
            Ok(ControllerConfig::Win32 {
                handle: window.handle,
                screencap_method: capture(&win["screencap"])?,
                screencap_fallbacks: items(&win["screencap_fallbacks"])
                    .iter()
                    .map(capture)
                    .collect::<Result<_, _>>()?,
                mouse_method: input(&win["mouse"])?,
                keyboard_method: input(&win["keyboard"])?,
                display_short_side: side,
                hdr_mode: None,
                hdr_brightness: None,
                hdr_proxy: None,
            })
        }
        Some("Linux") if definition["linux"]["pipewire_source"] == "Gamescope" => {
            let instances = maa::find_gamescope_instances(maa).await?;
            let [target] = instances.as_slice() else {
                return Err("需要唯一的 Gamescope 实例".into());
            };
            serde_json::from_value(json!({"type":"Linux","screencap_method":4,"input_method":4,"pipewire_source":"Gamescope","pw_node_id":target.pipewire_node_id,"eis_socket_path":target.eis_socket_path,"use_win32_vk_code":definition["linux"]["use_win32_vk_code"],"display_short_side":side})).map_err(|e|e.to_string())
        }
        _ => Err("控制器需要交互式连接".into()),
    }
}

/// Read the existing desktop notification format without exposing its fields to browsers.
pub(super) fn channel(
    value: &Value,
    project: Option<&str>,
) -> Option<maapetit_notification::NotificationConfig> {
    let mut channel: maapetit_notification::NotificationConfig =
        serde_json::from_value(value.clone()).ok()?;
    let key = project.filter(|s| !s.is_empty()).map_or_else(
        || "MXU-NOTIFICATION".to_owned(),
        |name| format!("MXU-NOTIFICATION-{name}"),
    );
    for field in [
        &mut channel.url,
        &mut channel.body,
        &mut channel.headers,
        &mut channel.app_secret,
    ]
    .into_iter()
    .flatten()
    {
        if let Some(encoded) = field.strip_prefix("enc:v1:") {
            *field = maapetit_config::decrypt_legacy_secret(encoded, &key).ok()?;
        }
    }
    Some(channel)
}

/// Borrow host-owned services for the lifetime of a scheduled run.
struct Runner {
    config: Arc<AppConfigState>,
    maa: Arc<MaaState>,
    events: Arc<EventBus>,
}

impl Runner {
    /// Resolve the running selected task only when the user has enabled progress reports.
    fn coastal_interval(&self, id: &str) -> Option<(String, Duration)> {
        let snapshot = self.config.snapshot();
        let data = &snapshot.value;
        if data["settings"]["externalNotification"]["delivery"]["enable"] != true {
            return None;
        }
        let instance = items(&data["instances"]).iter().find(|v| v["id"] == id)?;
        let state = maa::get_instance_state(&self.maa, id).ok()?;
        let task = items(&instance["tasks"]).iter().find(|v| {
            v["taskName"] == "fishing_coastal"
                && v["id"]
                    .as_str()
                    .and_then(|key| state.task_run_state.statuses.get(key))
                    .is_some_and(|status| status == "running")
        })?;
        let options = &task["optionValues"];
        if options["CoastalFishing_IntervalNotify"]["value"] != true {
            return None;
        }
        let minutes = options["CoastalFishing_IntervalMinutes"]["values"]["minutes"]
            .as_str()
            .unwrap_or("30")
            .parse::<u64>()
            .ok()?;
        let key = task["id"].as_str()?;
        (1..=9999)
            .contains(&minutes)
            .then(|| (key.to_owned(), Duration::from_secs(60 * minutes)))
    }

    async fn launch(&self, id: &str, active: maa::ActiveRun) -> Result<maa::TaskGroup, String> {
        let project = self.config.interface().ok_or("项目尚未加载")?;
        let snapshot = self.config.snapshot();
        let config = &snapshot.value;
        let instance = items(&config["instances"])
            .iter()
            .find(|item| item["id"] == id)
            .ok_or("实例已移除")?;
        if instance["preAction"]["enabled"] == true && !instance["preActions"].is_array() {
            return Err("前置操作需要桌面确认".into());
        }
        let reminders = super::preflight::reminders(
            project,
            &config["globalOptionValues"]["GameKeysMove"],
            items(&instance["tasks"]),
        );
        if !reminders.is_empty() {
            return Err(format!("运行前检查需要确认: {reminders:?}"));
        }
        let controller = named(&project["controller"], &instance["controllerName"])?;
        let resource = named(&project["resource"], &instance["resourceName"])?;
        if controller["permission_required"] == true && !maapetit_core::is_elevated() {
            return Err("当前控制器需要管理员权限".into());
        }
        let options = Options {
            project,
            controller,
            resource,
            global: &config["globalOptionValues"],
        };
        let tasks = options.tasks(instance)?;
        let launch_game = tasks
            .iter()
            .any(|task| task.task_name.as_deref() == Some("__MXU_PRETASK__start_game"));
        let agents = super::trusted_agent_configs_from_interface(project);
        if !project["agent"].is_null() && agents.is_empty() {
            return Err("无法解析项目 Agent".into());
        }
        let env = [
            ("PI_INTERFACE_VERSION", "v2.10.1".to_owned()),
            ("PI_CLIENT_NAME", "MaaPetit".to_owned()),
            ("PI_CLIENT_VERSION", env!("CARGO_PKG_VERSION").to_owned()),
            ("PI_CLIENT_MAAFW_VERSION", maa::get_version(&self.maa)?),
            (
                "PI_VERSION",
                project["version"].as_str().unwrap_or_default().to_owned(),
            ),
            ("PI_CONTROLLER", controller.to_string()),
            ("PI_RESOURCE", resource.to_string()),
            (
                "PI_CLIENT_LANGUAGE",
                match config["settings"]["language"].as_str() {
                    Some("en-US") => "en_us",
                    Some("ja-JP") => "ja_jp",
                    Some("ko-KR") => "ko_kr",
                    Some("zh-TW") => "zh_tw",
                    _ => "zh_cn",
                }
                .to_owned(),
            ),
        ];
        let plan = RunPlan::parse(
            &self.config,
            TaskStart {
                instance_id: id.to_owned(),
                tasks,
                agent_configs: Some(agents),
                cwd: String::new(),
                tcp_compat_mode: config["settings"]["tcpCompatMode"] == true,
                pi_envs: Some(env.into_iter().map(|(k, v)| (k.to_owned(), v)).collect()),
                reset_state: true,
                controller_info: None,
            },
        )?;
        let permit = maa::Reservation::acquire(&self.maa, id)?;
        maa::create_instance(&self.maa, id)?;
        let state = maa::get_instance_state(&self.maa, id)?;
        if state.is_running {
            return Err("实例正在运行".into());
        }
        let permit = permit.begin(active, &self.events)?;
        permit.check()?;
        if launch_game {
            let seconds = items(&instance["tasks"])
                .iter()
                .find(|task| task["taskName"] == "__MXU_PRETASK__start_game")
                .and_then(|task| {
                    task["optionValues"]["StartGameTimeout"]["values"]["seconds"].as_str()
                })
                .unwrap_or("900")
                .parse()
                .map_err(|_| "无效启动等待时间")?;
            if super::prepare::start_game(&self.config, &self.maa, id, seconds).await? != 0 {
                return Err("游戏启动失败".into());
            }
        }
        for action in items(&instance["preActions"])
            .iter()
            .filter(|a| a["enabled"] == true)
        {
            permit.check()?;
            let key = action["id"].as_str().ok_or("前置操作缺少标识")?;
            if super::prepare::action(&self.config, &self.maa, id, key).await? != 0 {
                return Err("前置操作失败".into());
            }
        }
        let events = self.events.clone();
        let callback = Arc::new(move |message: &str, details: &str| {
            maa::emit_callback_event(&events, message, details)
        });
        permit.check()?;
        if !state.connected {
            let config = discover(self.maa.clone(), controller, &instance["savedDevice"]).await?;
            maa::connect_controller(self.maa.clone(), id.to_owned(), config, callback.clone())
                .await?;
        }
        if !state.resource_loaded {
            let paths = items(&resource["path"])
                .iter()
                .map(|path| {
                    path.as_str()
                        .map(|v| self.config.base().join(v).to_string_lossy().into_owned())
                        .ok_or("无效的项目资源路径")
                })
                .collect::<Result<Vec<_>, _>>()?;
            if paths.is_empty() {
                return Err("项目缺少资源路径".into());
            }
            maa::load_resource(&self.maa, id, &paths, callback, Some(&self.events))?;
        }
        tokio::time::timeout(Duration::from_secs(60), async {
            loop {
                permit.check()?;
                let state = maa::get_instance_state(&self.maa, id)?;
                if state.connected && state.resource_loaded {
                    return Ok::<(), String>(());
                }
                tokio::time::sleep(Duration::from_millis(150)).await;
            }
        })
        .await
        .map_err(|_| "控制器或资源初始化超时")??;
        let latest = self.config.snapshot();
        if latest.revision != snapshot.revision
            && (items(&latest.value["instances"])
                .iter()
                .find(|v| v["id"] == id)
                != Some(instance)
                || latest.value["globalOptionValues"] != config["globalOptionValues"]
                || latest.value["settings"]["tcpCompatMode"] != config["settings"]["tcpCompatMode"])
        {
            return Err("加载期间配置已变化".into());
        }
        if maa::is_running(&self.maa, id)? {
            return Err("实例正在运行".into());
        }
        permit.submit(self.events.clone(), plan.0).await
    }

    async fn execute(&self, id: &str, trigger: Trigger, policy: Option<Box<str>>) {
        let run = Run::new(id, trigger);
        let result = self.launch(id, run.active(policy)).await;
        self.report(id, run, result).await;
    }

    /// Observe a group independently of the HTTP connection that submitted it.
    async fn report(&self, id: &str, run: Run, result: Result<maa::TaskGroup, String>) {
        if let Ok(group) = &result {
            log::info!("Started {id} with {} tasks", group.ids().len());
            let mut timer = None;
            let mut sending = tokio::task::JoinSet::new();
            while group.running() {
                let active = self.coastal_interval(id);
                if timer.as_ref().map(|(key, _, _)| key) != active.as_ref() {
                    timer = active.map(|key| {
                        let next = tokio::time::Instant::now() + key.1;
                        (key, chrono::Utc::now().timestamp_millis(), next)
                    });
                }
                if let Some(((_, interval), start, next)) = &mut timer {
                    if tokio::time::Instant::now() >= *next {
                        *next = tokio::time::Instant::now() + *interval;
                        while sending.try_join_next().is_some() {}
                        if sending.is_empty() {
                            let summary = super::delivery::Summary::progress(*start, run.trigger);
                            let config = self.config.clone();
                            sending.spawn(async move { summary.send(&config).await });
                        }
                    }
                }
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
        } else if let Err(err) = &result {
            log::error!("Failed to start {id}: {err}");
        }
        let fallback = if result
            .as_ref()
            .is_err_and(|e| e == "MXU_PRE_ACTION_CANCELLED")
        {
            Outcome::Stopped
        } else {
            Outcome::Rejected
        };
        let record = run.finish(result.as_ref().ok(), fallback);
        drop(result);
        let outcome = record.outcome.preference();
        let summary = super::delivery::Summary::from(&record);
        record.save(self.config.data()).await;
        log::info!("Finished {id}: {outcome}");
        maa::emit_state_changed(&self.events, id, "run-finished");
        if !self.maa.runs.is_closed() {
            summary.send(&self.config).await;
        }
    }
}

/// Stop accepting work and drain native job observers before releasing framework state.
pub async fn shutdown(maa: &MaaState) {
    maa.runs.close();
    if maa.runs.is_empty() {
        return;
    }
    if let Ok(states) = maa::get_all_states(maa) {
        for id in states.instances.keys() {
            if let Err(error) = maa::stop_task(maa, id) {
                log::warn!("Stopping {id}: {error}");
            }
        }
    }
    if tokio::time::timeout(Duration::from_secs(8), maa.runs.wait())
        .await
        .is_err()
    {
        log::warn!("Timed out waiting for {} run workers", maa.runs.len());
    }
}

/// Run a host-owned clock and execution queue. Only the host reads launch arguments.
pub async fn unattended(
    config: Arc<AppConfigState>,
    maa: Arc<MaaState>,
    events: Arc<EventBus>,
    startup: Option<Box<str>>,
    on_startup_finished: impl Fn() + Send + 'static,
) {
    super::apply_capture_settings(&config);
    let runner = Runner {
        config: config.clone(),
        maa,
        events,
    };
    let (tx, mut rx) = tokio::sync::mpsc::channel(64);
    if let Some(id) = startup {
        let _ = tx.try_send((id, Trigger::Startup, None));
    }
    let clock = schedule::run(config, move |trigger| {
        if let Err(e) = tx.try_send((trigger.instance, Trigger::Schedule, Some(trigger.policy))) {
            log::error!("Schedule dispatch failed: {e}");
        }
    });
    tokio::pin!(clock);
    let mut running = tokio::task::JoinSet::new();
    let mut busy = std::collections::HashSet::new();
    let runner = Arc::new(runner);
    loop {
        tokio::select! {
            ()=&mut clock=>return,
            Some((id,trigger,policy))=rx.recv()=>{
                if busy.insert(id.clone()){
                    let runner=runner.clone();
                    let instance=id.clone();
                    let tracker=runner.maa.runs.clone();
                    let work=tracker.spawn(async move{runner.execute(&instance,trigger,policy).await});
                    running.spawn(async move{(id,trigger,work.await)});
                }else{
                    log::warn!("Skipping overlapping trigger for {id}");
                    Run::new(&id,trigger).finish(None,Outcome::Skipped).save(runner.config.data()).await;
                }
            }
            Some(result)=running.join_next()=>match result{
                Ok((id, trigger, work)) => {
                    busy.remove(&id);
                    if let Err(err) = work {
                        log::error!("Run failed: {err}");
                    }
                    if matches!(trigger, Trigger::Startup) {
                        on_startup_finished();
                    }
                }
                Err(err)=>log::error!("Scheduled execution failed: {err}"),
            }
        }
    }
}

impl RunPlan {
    /// The host owns completion even after logout.
    pub async fn start_interactive(
        self,
        config: &Arc<AppConfigState>,
        events: Arc<EventBus>,
        maa: &Arc<MaaState>,
    ) -> Result<Vec<i64>, String> {
        let id = self.0.instance_id.clone();
        let run = Run::new(&id, Trigger::Manual);
        let runner = Runner {
            config: config.clone(),
            maa: maa.clone(),
            events,
        };
        let (reply, accepted) = tokio::sync::oneshot::channel();
        maa.runs.spawn(async move {
            let result = match maa::Reservation::acquire(&runner.maa, &id)
                .and_then(|permit| permit.begin(run.active(None), &runner.events))
            {
                Ok(permit) => permit.submit(runner.events.clone(), self.0).await,
                Err(error) => Err(error),
            };
            let response = result
                .as_ref()
                .map(|group| group.ids().to_vec())
                .map_err(Clone::clone);
            let _ = reply.send(response);
            runner.report(&id, run, result).await;
        });
        accepted.await.map_err(|_| "启动任务中断".to_string())?
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn persisted_webhook_fields_are_decoded_before_dispatch() {
        let raw = json!({"id":"a","type":"customWebhook","url":"enc:v1:JSwhXT11e2YjMSIsJCUqYEQjFwA8DBA="});
        assert_eq!(
            channel(&raw, Some("MaaPetit")).unwrap().url.as_deref(),
            Some("https://example.invalid")
        );
        assert!(channel(
            &json!({"id":"b","type":"qqBot","appSecret":"enc:v1:!!"}),
            None
        )
        .is_none());
    }
}
