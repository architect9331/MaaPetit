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
fn named<'a>(candidates: &'a [Value], name: &Value) -> Result<&'a Value, String> {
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

/// Borrow host-owned services for the lifetime of a scheduled run.
struct Runner {
    config: Arc<AppConfigState>,
    maa: Arc<MaaState>,
    events: Arc<EventBus>,
}

fn start_error(id: &str, stop: &maa::StopSignal, error: String) -> Outcome {
    use maa::StopReason::*;
    match stop.reason() {
        Some(User | Exit | PreparationCancelled) => return Outcome::Stopped,
        Some(Expired) => log::warn!("Preparation expired for {id}"),
        Some(PreparationFailed) => log::warn!("Client preparation failed for {id}"),
        None => log::error!("Failed to start {id}: {error}"),
    }
    Outcome::Rejected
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

    async fn launch(&self, id: &str, permit: maa::Reservation) -> Result<maa::TaskGroup, String> {
        let project = self.config.project().ok_or("项目尚未加载")?;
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
            project.options,
            &config["globalOptionValues"]["GameKeysMove"],
            items(&instance["tasks"]),
        );
        if !reminders.is_empty() {
            return Err(format!("运行前检查需要确认: {reminders:?}"));
        }
        let controller = named(project.controllers, &instance["controllerName"])?;
        let resource = named(project.resources, &instance["resourceName"])?;
        if controller["permission_required"] == true && !maapetit_core::is_elevated() {
            return Err("当前控制器需要管理员权限".into());
        }
        let options = Options {
            project,
            controller,
            resource,
            global: &config["globalOptionValues"],
        };
        let queue = options.compile(instance)?;
        let agents = project
            .agents
            .map(super::declared_agents)
            .unwrap_or_default();
        if project.agents.is_some_and(|a| !a.is_null()) && agents.is_empty() {
            return Err("无法解析项目 Agent".into());
        }
        let env = [
            ("PI_INTERFACE_VERSION", "v2.10.1".to_owned()),
            ("PI_CLIENT_NAME", "MaaPetit".to_owned()),
            ("PI_CLIENT_VERSION", env!("CARGO_PKG_VERSION").to_owned()),
            ("PI_CLIENT_MAAFW_VERSION", maa::get_version(&self.maa)?),
            ("PI_VERSION", project.version.unwrap_or_default().to_owned()),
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
                tasks: queue.tasks,
                agent_configs: Some(agents),
                cwd: String::new(),
                tcp_compat_mode: config["settings"]["tcpCompatMode"] == true,
                pi_envs: Some(env.into_iter().map(|(k, v)| (k.to_owned(), v)).collect()),
                reset_state: true,
                controller_info: None,
            },
        )?;
        let run_id = permit.id();
        permit.check()?;
        if let Some(seconds) = queue.launch {
            if super::prepare::start_game(&self.config, &self.maa, id, run_id, seconds).await? != 0
            {
                return Err("游戏启动失败".into());
            }
        }
        for action in items(&instance["preActions"])
            .iter()
            .filter(|a| a["enabled"] == true)
        {
            permit.check()?;
            let key = action["id"].as_str().ok_or("前置操作缺少标识")?;
            if super::prepare::action(&self.config, &self.maa, id, run_id, key).await? != 0 {
                return Err("前置操作失败".into());
            }
        }
        let events = self.events.clone();
        let callback = Arc::new(move |message: &str, details: &str| {
            maa::emit_callback_event(&events, message, details)
        });
        permit.check()?;
        let state = maa::get_instance_state(&self.maa, id)?;
        if !state.connected {
            let config = discover(self.maa.clone(), controller, &instance["savedDevice"]).await?;
            maa::connect_controller(
                self.maa.clone(),
                id.to_owned(),
                Some(run_id),
                config,
                callback.clone(),
            )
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
            maa::load_resource(
                &self.maa,
                id,
                &paths,
                Some(run_id),
                callback,
                Some(&self.events),
            )?;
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
        maa::TaskGroup::submit(permit, self.events.clone(), plan.0).await
    }

    /// Admit triggers in clock order, before spawning work that may run out of order.
    fn dispatch(
        self: &Arc<Self>,
        id: Box<str>,
        trigger: Trigger,
        policy: Option<Box<str>>,
    ) -> tokio::task::JoinHandle<()> {
        use maa::AdmissionError;
        let runner = Arc::clone(self);
        let run = Run::new(&id, trigger);
        let admission = maa::Reservation::acquire(&self.maa, &id, run.active(policy), &self.events);
        self.maa.runs.spawn(async move {
            let result = match admission {
                Ok(permit) => {
                    let stop = permit.signal().clone();
                    runner
                        .launch(&id, permit)
                        .await
                        .map_err(|e| start_error(&id, &stop, e))
                }
                Err(
                    reason @ (AdmissionError::Busy
                    | AdmissionError::Updating
                    | AdmissionError::Closing),
                ) => {
                    log::info!("Skipping {trigger:?} for {id}: {reason}");
                    run.finish(Err(Outcome::Skipped))
                        .save(runner.config.data())
                        .await;
                    return;
                }
                Err(error) => {
                    log::error!("Failed to admit {id}: {error}");
                    Err(Outcome::Rejected)
                }
            };
            runner.report(&id, run, result).await;
        })
    }

    /// Observe a group independently of the HTTP connection that submitted it.
    async fn report(&self, id: &str, run: Run, mut result: Result<maa::TaskGroup, Outcome>) {
        if let Ok(group) = &mut result {
            #[cfg(windows)]
            group.hold_power(
                self.config.snapshot().value["globalOptionValues"]["TaskKeepAwake"]["caseName"]
                    .as_str(),
            );
            log::info!("Started {id} with {} tasks", group.ids().len());
            let mut timer = None;
            let mut sending = tokio::task::JoinSet::new();
            let mut stopping = None;
            let mut retry = tokio::time::Instant::now();
            let mut detached = false;
            while group.running() {
                if group.stopped() {
                    #[cfg(windows)]
                    group.release_power();
                    let now = tokio::time::Instant::now();
                    let since = *stopping.get_or_insert(now);
                    if !detached && now.duration_since(since) >= Duration::from_secs(5) {
                        detached = true;
                        if let Err(error) = maa::stop_agent(&self.maa, id) {
                            log::warn!("Agent cleanup for {id}: {error}");
                        }
                    }
                    if now >= retry {
                        if let Err(error) = group.request_stop() {
                            log::warn!("Stopping {id}: {error}");
                        }
                        retry = now + Duration::from_millis(800);
                    }
                    tokio::time::sleep(Duration::from_millis(100)).await;
                    continue;
                }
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
                            let summary = super::delivery::Summary::progress(*start, &run);
                            let config = self.config.clone();
                            sending.spawn(async move { summary.send(&config).await });
                        }
                    }
                }
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
            // The group still owns the activity guard, so a successor cannot lose its agents.
            if !detached {
                if let Err(error) = maa::stop_agent(&self.maa, id) {
                    log::warn!("Agent cleanup for {id}: {error}");
                }
            }
        }
        let record = run.finish(result.as_ref().map_err(|&outcome| outcome));
        let exit = result.as_ref().is_ok_and(maa::TaskGroup::exit_requested);
        if exit {
            // Close admission while we still own the run, before a successor can start.
            self.maa.runs.close();
        }
        drop(result);
        let outcome = record.outcome.preference();
        let summary = super::delivery::Summary::from(&record);
        record.save(self.config.data()).await;
        log::info!("Finished {id}: {outcome}");
        maa::emit_state_changed(&self.events, id, "run-finished");
        if exit {
            self.events.emit(maa::CoreEvent::ExitAfterRun {
                instance_id: id.to_owned(),
            });
        } else if !self.maa.runs.is_closed() {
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
        for (id, state) in &states.instances {
            let Some(active) = &state.active_run else {
                continue;
            };
            if let Err(error) = maa::stop_task(maa, id, &active.id) {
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
    let runner = Arc::new(runner);
    let startup = startup.map(|id| runner.dispatch(id, Trigger::Startup, None));
    // Admission is synchronous. Every claimed slot gets a tracked worker, even
    // when another run owns the controller and the outcome is Skipped.
    let clock = schedule::run(config, move |trigger| {
        let work = runner.dispatch(trigger.instance, Trigger::Schedule, Some(trigger.policy));
        tokio::spawn(async move {
            if let Err(err) = work.await {
                log::error!("Scheduled execution failed: {err}");
            }
        });
    });
    tokio::pin!(clock);
    if let Some(work) = startup {
        tokio::select! {
            () = &mut clock => return,
            result = work => {
                if let Err(err) = result {
                    log::error!("Startup execution failed: {err}");
                }
                on_startup_finished();
            }
        }
    }
    clock.await;
}

/// Reserve the run before the desktop or browser starts discovery and preparation.
/// A dropped client cannot leave the host reserved indefinitely.
pub async fn begin_manual(
    config: &Arc<AppConfigState>,
    events: Arc<EventBus>,
    maa: &Arc<MaaState>,
    id: String,
) -> Result<String, String> {
    begin_manual_until(config, events, maa, id, |_| {
        tokio::time::sleep(Duration::from_secs(1800))
    })
    .await
}

/// Only preparation depends on a client. After handoff the host owns the run.
pub async fn begin_manual_until<F: std::future::Future<Output = ()> + Send + 'static>(
    config: &Arc<AppConfigState>,
    events: Arc<EventBus>,
    maa: &Arc<MaaState>,
    id: String,
    expires: impl FnOnce(String) -> F + Send + 'static,
) -> Result<String, String> {
    if id.trim().is_empty() {
        return Err("缺少实例".into());
    }
    let runner = Runner {
        config: config.clone(),
        events,
        maa: maa.clone(),
    };
    let (ready, started) = tokio::sync::oneshot::channel();
    maa.runs.spawn(async move {
        let run = Run::new(&id, Trigger::Manual);
        let active = run.active(None);
        let run_id = active.id.clone();
        let reservation = maa::Reservation::acquire(&runner.maa, &id, active, &runner.events)
            .map_err(|error| error.to_string())
            .and_then(|permit| Ok((permit.listen()?, permit)));
        let (mut rx, permit) = match reservation {
            Ok(pair) => pair,
            Err(error) => {
                let _ = ready.send(Err(error));
                return;
            }
        };
        let stop = permit.signal().clone();
        let expire = || maa::request_stop(&runner.maa, &id, &run_id, maa::StopReason::Expired);
        let prepared = if ready.send(Ok(run_id.clone())).is_err() {
            let _ = expire();
            None
        } else {
            tokio::select! {
                biased;
                result = &mut rx => result.ok(),
                () = expires(run_id.clone()) => {
                    // A submission may have taken the sender since the last poll.
                    match expire() {
                        Ok(_) => rx.await.ok(),
                        Err(error) => {
                            log::error!("Cannot expire preparation for {id}: {error}");
                            None
                        }
                    }
                },
            }
        };
        let result = match prepared {
            Some(prepared) => {
                let result =
                    maa::TaskGroup::submit(permit, runner.events.clone(), prepared.request).await;
                let _ = prepared.reply.send(
                    result
                        .as_ref()
                        .map(|group| group.ids().to_vec())
                        .map_err(Clone::clone),
                );
                result.map_err(|e| start_error(&id, &stop, e))
            }
            None => {
                drop(permit);
                Err(start_error(&id, &stop, "Preparation interrupted".into()))
            }
        };
        runner.report(&id, run, result).await;
    });
    started.await.map_err(|_| "启动准备中断".to_string())?
}

/// The host owns completion even after logout.
pub async fn start_interactive(
    plan: RunPlan,
    config: &Arc<AppConfigState>,
    events: Arc<EventBus>,
    maa: &Arc<MaaState>,
    run_id: Option<String>,
) -> Result<Vec<i64>, String> {
    let run = match run_id {
        Some(run) => run,
        None => begin_manual(config, events, maa, plan.0.instance_id.clone()).await?,
    };
    let (reply, accepted) = tokio::sync::oneshot::channel();
    maa.submit_prepared(
        &run,
        maa::Prepared {
            request: plan.0,
            reply,
        },
    )?;
    accepted.await.map_err(|_| "启动任务中断".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn preparation_history_distinguishes_cancellation_from_failure() {
        use maa::StopReason::*;
        for (reason, expected) in [
            (User, Outcome::Stopped),
            (PreparationCancelled, Outcome::Stopped),
            (PreparationFailed, Outcome::Rejected),
            (Expired, Outcome::Rejected),
        ] {
            let dir =
                std::env::temp_dir().join(format!("maapetit-manual-{}", uuid::Uuid::new_v4()));
            let config = Arc::new(AppConfigState::open(&dir, &dir));
            let state = Arc::new(MaaState::default());
            let events = Arc::new(EventBus::new(8));
            let run =
                begin_manual_until(&config, events, &state, "i".into(), move |_| async move {
                    if reason != Expired {
                        std::future::pending::<()>().await;
                    }
                })
                .await
                .unwrap();
            if reason != Expired {
                assert_eq!(
                    maa::request_stop(&state, "i", &run, reason).unwrap(),
                    maa::StopOutcome::Requested
                );
            }
            state.runs.close();
            tokio::time::timeout(Duration::from_secs(5), state.runs.wait())
                .await
                .unwrap();
            let records = crate::history::records(&dir).unwrap();
            assert_eq!(records.len(), 1);
            assert_eq!(records[0].outcome, expected);
            std::fs::remove_dir_all(dir).unwrap();
        }
    }

    #[tokio::test]
    async fn every_claim_in_a_large_minute_reaches_admission() {
        use chrono::{Datelike, Local};
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let config = Arc::new(AppConfigState::open(&dir, &dir));
        let now = Local::now();
        let next = now + chrono::TimeDelta::minutes(1);
        let policy = json!({"enabled":true,"name":"batch",
            "weekdays":[now.weekday().num_days_from_sunday(),next.weekday().num_days_from_sunday()],
            "times":[now.format("%H:%M").to_string(),next.format("%H:%M").to_string()]});
        let instances: Vec<_> = (0..65)
            .map(|id| json!({"id":id.to_string(),"schedulePolicies":[policy]}))
            .collect();
        config
            .commit(0, json!({"version":"1.0","settings":{},"instances":instances}))
            .unwrap();
        let maa = Arc::new(MaaState::default());
        let events = Arc::new(EventBus::new(8));
        let active = Run::new("manual", Trigger::Manual).active(None);
        let permit = maa::Reservation::acquire(&maa, "manual", active, &events).unwrap();
        let clock = unattended(config, Arc::clone(&maa), events, None, || {});
        tokio::pin!(clock);
        // Poll the first minute once, without racing the next wall-clock tick.
        tokio::select! {
            biased;
            () = &mut clock => panic!("clock stopped"),
            () = std::future::ready(()) => {}
        }
        maa.runs.close();
        maa.runs.wait().await;
        drop(permit);
        let records = crate::history::records(&dir).unwrap();
        assert_eq!(records.len(), 65);
        assert!(records.iter().all(|r| r.outcome == Outcome::Skipped));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn scheduled_work_skips_manual_runs_and_updates_but_reports_plan_errors() {
        let dir = std::env::temp_dir().join(format!("maapetit-admission-{}", uuid::Uuid::new_v4()));
        let runner = Arc::new(Runner {
            maa: Arc::default(),
            events: Arc::new(EventBus::new(8)),
            config: Arc::new(AppConfigState::open(&dir, &dir)),
        });
        let active = Run::new("manual", Trigger::Manual).active(None);
        let permit =
            maa::Reservation::acquire(&runner.maa, "manual", active, &runner.events).unwrap();
        for id in ["manual", "other"] {
            runner
                .dispatch(id.into(), Trigger::Schedule, None)
                .await
                .unwrap();
        }
        drop(permit);
        assert!(maa::try_begin_update_install(&runner.maa).unwrap());
        runner
            .dispatch("other".into(), Trigger::Startup, None)
            .await
            .unwrap();
        maa::end_update_install(&runner.maa).unwrap();
        runner
            .dispatch("missing".into(), Trigger::Schedule, None)
            .await
            .unwrap();
        let outcomes: Vec<_> = crate::history::records(&dir)
            .unwrap()
            .into_iter()
            .map(|r| r.outcome)
            .collect();
        assert_eq!(
            outcomes,
            [
                Outcome::Rejected,
                Outcome::Skipped,
                Outcome::Skipped,
                Outcome::Skipped
            ]
        );
        assert!(maa::try_begin_update_install(&runner.maa).unwrap());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
