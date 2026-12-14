//! Exclusion between task starts and installation.
use super::types::MaaState;
use std::sync::Mutex;

/// 协调更新安装与任务提交（含 Agent 启动阶段），避免任务运行中被自动更新打断重启。
#[derive(Default)]
pub(super) struct UpdateActivity {
    starting_tasks: usize,
    installing: bool,
}

pub(super) struct TaskStartGuard<'a>(&'a Mutex<UpdateActivity>);

impl Drop for TaskStartGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut activity) = self.0.lock() {
            activity.starting_tasks = activity.starting_tasks.saturating_sub(1);
        }
    }
}

/// Queue additions may extend a running instance. A new group must be exclusive.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Submission {
    Group,
    Append,
}

pub(super) fn reserve_task_start(
    state: &MaaState,
    kind: Submission,
) -> Result<TaskStartGuard<'_>, String> {
    let mut activity = state.update_activity.lock().map_err(|e| e.to_string())?;
    if state.runs.is_closed() {
        return Err("宿主正在退出".into());
    }
    if activity.installing {
        return Err("正在安装更新并准备重启，请稍候片刻再启动任务。".into());
    }
    if kind == Submission::Group && (activity.starting_tasks != 0 || has_running_tasks(state)?) {
        return Err("已有任务正在启动或运行，请先停止当前任务组".into());
    }
    activity.starting_tasks += 1;
    Ok(TaskStartGuard(&state.update_activity))
}

fn has_running_tasks(state: &MaaState) -> Result<bool, String> {
    let instances = state.instances.lock().map_err(|e| e.to_string())?;
    Ok(instances.values().any(|instance| {
        instance.active_run.is_some()
            || instance
                .tasker
                .as_ref()
                .is_some_and(|tasker| tasker.running())
    }))
}

/// Move ownership from preparation to the native group without an idle gap.
pub(super) struct Activity {
    state: std::sync::Arc<MaaState>,
    instance: String,
    id: String,
}
impl Activity {
    pub(super) fn finished_ids(&self, tasker: &maapetit_hdr::BoundTasker) -> Option<Box<[i64]>> {
        let instances = self
            .state
            .instances
            .lock()
            .unwrap_or_else(|err| err.into_inner());
        if tasker.running() {
            return None;
        }
        let runtime = instances.get(&self.instance)?;
        debug_assert_eq!(
            runtime.active_run.as_ref().map(|run| &run.id),
            Some(&self.id)
        );
        Some(
            runtime
                .task_run_state
                .pending_task_ids
                .clone()
                .into_boxed_slice(),
        )
    }
}

impl Drop for Activity {
    fn drop(&mut self) {
        if let Ok(mut instances) = self.state.instances.lock() {
            if let Some(runtime) = instances.get_mut(&self.instance) {
                if runtime.active_run.as_ref().is_some_and(|v| v.id == self.id) {
                    runtime.pending = None;
                    runtime.active_run = None;
                    runtime.preparing = false;
                    runtime.connection = None;
                }
            }
        }
    }
}

/// Exclusivity from controller preparation through task submission, including asynchronous setup.
pub struct Reservation<'a> {
    state: &'a std::sync::Arc<MaaState>,
    activity: Option<Activity>,
    _permit: TaskStartGuard<'a>,
    instance: &'a str,
}

impl<'a> Reservation<'a> {
    /// Hold the update mutex only for the state transition.
    pub fn acquire(state: &'a std::sync::Arc<MaaState>, instance: &'a str) -> Result<Self, String> {
        let permit = reserve_task_start(state, Submission::Group)?;
        Ok(Self {
            instance,
            state,
            activity: None,
            _permit: permit,
        })
    }
    /// Register the run before discovery so reconnecting clients can observe and stop it.
    pub fn begin(
        mut self,
        run: crate::ActiveRun,
        events: &crate::EventBus,
    ) -> Result<Self, String> {
        if self.activity.is_some() {
            return Err("任务已开始准备".into());
        }
        {
            let mut instances = self.state.instances.lock().map_err(|e| e.to_string())?;
            let runtime = instances
                .get_mut(self.instance)
                .ok_or("Instance not found")?;
            self.activity = Some(Activity {
                state: self.state.clone(),
                instance: self.instance.into(),
                id: run.id.clone(),
            });
            runtime.task_run_state = Default::default();
            runtime.stop = Default::default();
            runtime.active_run = Some(run);
            runtime.preparing = true;
            runtime.connection = None;
        }
        crate::emit_state_changed(events, self.instance, "preparing");
        Ok(self)
    }

    /// A stop during discovery must prevent the later submission as well.
    pub fn check(&self) -> Result<(), String> {
        let instances = self.state.instances.lock().map_err(|e| e.to_string())?;
        let instance = instances.get(self.instance).ok_or("Instance not found")?;
        if self.state.runs.is_closed() || self.activity.is_some() && instance.stop.requested() {
            return Err("MXU_PRE_ACTION_CANCELLED".into());
        }
        Ok(())
    }

    /// Consuming the reservation prevents submitting a second group with it.
    pub async fn submit(
        self,
        events: std::sync::Arc<crate::EventBus>,
        mut request: crate::TaskStart,
    ) -> Result<crate::TaskGroup, String> {
        if request.instance_id != self.instance {
            return Err("实例与预约不一致".into());
        }
        self.check()?;
        let activity = self.activity.as_ref().ok_or("任务尚未开始准备")?;
        {
            let mut instances = self.state.instances.lock().map_err(|e| e.to_string())?;
            let runtime = instances
                .get_mut(self.instance)
                .ok_or("Instance not found")?;
            runtime.check_setup(Some(&activity.id))?;
            runtime.preparing = false;
            runtime.connection = None;
        }
        request.pi_envs.get_or_insert_with(Default::default).insert(
            "PI_MAAPETIT_RUN_PLAN".into(),
            serde_json::json!({
                "schema_version":1, "id":activity.id, "instance":self.instance,
                "entries":request.tasks.iter().map(|task|task.entry.as_str()).collect::<Vec<_>>()
            })
            .to_string(),
        );
        let mut group = match super::maa_agent::start_tasks(events, self.state, request).await {
            Ok(group) => group,
            Err(error) => {
                if let Err(cleanup) = super::maa_agent::stop_agent(self.state, self.instance) {
                    log::warn!("Agent cleanup failed: {cleanup}");
                }
                self.check()?;
                return Err(error);
            }
        };
        group.activity = self.activity;
        Ok(group)
    }
}

/// A single handoff from a prepared client to the host-owned run.
pub struct Prepared {
    pub request: crate::TaskStart,
    pub reply: tokio::sync::oneshot::Sender<Result<Vec<i64>, String>>,
}

impl Reservation<'_> {
    /// Install the one-shot handoff before acknowledging preparation.
    pub fn listen(&self) -> Result<tokio::sync::oneshot::Receiver<Prepared>, String> {
        let mut instances = self.state.instances.lock().map_err(|e| e.to_string())?;
        let runtime = instances
            .get_mut(self.instance)
            .ok_or("Instance not found")?;
        if runtime.stop.requested() || runtime.pending.is_some() || self.activity.is_none() {
            return Err("MXU_PRE_ACTION_CANCELLED".into());
        }
        let (tx, rx) = tokio::sync::oneshot::channel();
        runtime.pending = Some(tx);
        Ok(rx)
    }
}

impl MaaState {
    /// A stale preparation cannot submit work to a later reservation.
    pub fn submit_prepared(&self, run: &str, prepared: Prepared) -> Result<(), String> {
        let mut instances = self.instances.lock().map_err(|e| e.to_string())?;
        let runtime = instances
            .get_mut(&prepared.request.instance_id)
            .ok_or("Instance not found")?;
        if runtime.active_run.as_ref().map(|r| r.id.as_str()) != Some(run)
            || runtime.stop.requested()
        {
            return Err("MXU_PRE_ACTION_CANCELLED".into());
        }
        runtime
            .pending
            .take()
            .ok_or("任务已提交")?
            .send(prepared)
            .map_err(|_| "MXU_PRE_ACTION_CANCELLED".into())
    }

    /// Capture the cancellation signal before launching an external process.
    pub fn preparation_signal(
        &self,
        instance: &str,
        run: &str,
    ) -> Result<crate::StopSignal, String> {
        let instances = self.instances.lock().map_err(|e| e.to_string())?;
        let runtime = instances.get(instance).ok_or("Instance not found")?;
        runtime.check_setup(Some(run))?;
        Ok(runtime.stop.clone())
    }
}

/// Reserve exclusive installation while no run owns the framework.
pub fn try_begin_update_install(state: &MaaState) -> Result<bool, String> {
    let mut activity = state.update_activity.lock().map_err(|e| e.to_string())?;
    if activity.installing || activity.starting_tasks > 0 || has_running_tasks(state)? {
        return Ok(false);
    }
    activity.installing = true;
    Ok(true)
}

/// 释放更新安装锁的核心实现（不依赖 Tauri）。
pub fn end_update_install(state: &MaaState) -> Result<(), String> {
    state
        .update_activity
        .lock()
        .map_err(|e| e.to_string())?
        .installing = false;
    Ok(())
}

pub fn verify_update_restart(state: &MaaState) -> Result<(), String> {
    let activity = state.update_activity.lock().map_err(|e| e.to_string())?;
    if !activity.installing {
        return Err("更新安装锁已释放，已取消重启。".to_string());
    }
    if activity.starting_tasks > 0 || has_running_tasks(state)? {
        return Err("检测到任务正在运行，等待任务结束后再自动安装重启。".to_string());
    }
    Ok(())
}

#[cfg(test)]
mod update_activity_tests {
    use super::*;

    #[test]
    fn preparation_is_visible_and_cancellable_before_a_native_task_exists() {
        let state = std::sync::Arc::new(MaaState::default());
        let events = crate::EventBus::new(8);
        crate::create_instance(&state, "i").unwrap();
        let run = crate::ActiveRun {
            id: "run".into(),
            trigger: crate::RunTrigger::Schedule,
            started_at: 42,
            policy: Some("daily".into()),
        };
        let permit = Reservation::acquire(&state, "i")
            .unwrap()
            .begin(run, &events)
            .unwrap();
        let snapshot = crate::get_instance_state(&state, "i").unwrap();
        assert!(snapshot.is_running && matches!(snapshot.phase, crate::RunPhase::Preparing));
        assert_eq!(snapshot.active_run.unwrap().id, "run");
        assert!(crate::destroy_resource(&state, "i", None).is_err());
        assert!(crate::destroy_instance(&state, "i").is_err());
        assert_eq!(
            crate::stop_task(&state, "i", "old").unwrap(),
            crate::StopOutcome::NoLongerActive
        );
        permit.check().unwrap();
        let signal = state.preparation_signal("i", "run").unwrap();
        assert_eq!(
            crate::stop_task(&state, "i", "run").unwrap(),
            crate::StopOutcome::Requested
        );
        assert_eq!(
            crate::stop_task(&state, "i", "run").unwrap(),
            crate::StopOutcome::AlreadyStopping
        );
        assert!(signal.requested());
        assert!(permit.check().is_err());
        assert!(matches!(
            crate::get_instance_state(&state, "i").unwrap().phase,
            crate::RunPhase::Stopping
        ));
        drop(permit);
        assert!(matches!(
            crate::get_instance_state(&state, "i").unwrap().phase,
            crate::RunPhase::Idle
        ));
        assert!(Reservation::acquire(&state, "i").unwrap().check().is_ok());
    }

    #[test]
    fn connections_cannot_publish_after_replacement_stop_or_handover() {
        let state = std::sync::Arc::new(MaaState::default());
        let events = crate::EventBus::new(8);
        crate::create_instance(&state, "i").unwrap();
        let mut stale = state
            .instances
            .lock()
            .unwrap()
            .get_mut("i")
            .unwrap()
            .begin_connection(None)
            .unwrap();
        for id in ["first", "second"] {
            let run = crate::ActiveRun {
                id: id.into(),
                trigger: crate::RunTrigger::Manual,
                started_at: 0,
                policy: None,
            };
            let _permit = Reservation::acquire(&state, "i")
                .unwrap()
                .begin(run, &events)
                .unwrap();
            {
                let mut instances = state.instances.lock().unwrap();
                let runtime = instances.get_mut("i").unwrap();
                assert!(runtime.check_setup(None).is_err());
                assert!(runtime.check_setup(Some("foreign")).is_err());
                let older = runtime.begin_connection(Some(id)).unwrap();
                let latest = runtime.begin_connection(Some(id)).unwrap();
                assert!(runtime.finish_connection(&stale).is_err());
                assert!(runtime.finish_connection(&older).is_err());
                runtime.finish_connection(&latest).unwrap();
                stale = runtime.begin_connection(Some(id)).unwrap();
            }
            crate::stop_task(&state, "i", id).unwrap();
            assert!(state
                .instances
                .lock()
                .unwrap()
                .get_mut("i")
                .unwrap()
                .finish_connection(&stale)
                .is_err());
        }
    }

    #[test]
    fn self_stop_only_accepts_a_task_owned_by_the_current_run() {
        let state = std::sync::Arc::new(MaaState::default());
        let events = crate::EventBus::new(8);
        crate::create_instance(&state, "i").unwrap();
        for task in [41, 42] {
            let run = crate::ActiveRun {
                id: task.to_string(),
                trigger: crate::RunTrigger::Manual,
                started_at: 0,
                policy: None,
            };
            let permit = Reservation::acquire(&state, "i")
                .unwrap()
                .begin(run, &events)
                .unwrap();
            let signal = state.preparation_signal("i", &task.to_string()).unwrap();
            state
                .instances
                .lock()
                .unwrap()
                .get_mut("i")
                .unwrap()
                .task_run_state
                .register(task, None);
            assert!(!crate::stop_from_action(&state, "i", task - 1, true));
            permit.check().unwrap();
            assert!(crate::stop_from_action(&state, "i", task, true));
            assert!(signal.requested() && signal.exit_requested());
        }
    }

    #[test]
    fn update_install_and_task_start_are_mutually_exclusive() {
        let state = MaaState::default();
        let first = reserve_task_start(&state, Submission::Append).unwrap();
        assert!(reserve_task_start(&state, Submission::Group).is_err());
        let second = reserve_task_start(&state, Submission::Append).unwrap();
        assert!(!try_begin_update_install(&state).unwrap());
        drop(first);
        assert!(!try_begin_update_install(&state).unwrap());
        drop(second);

        assert!(try_begin_update_install(&state).unwrap());
        assert!(!try_begin_update_install(&state).unwrap());
        assert!(reserve_task_start(&state, Submission::Append).is_err());
        verify_update_restart(&state).unwrap();

        state.update_activity.lock().unwrap().installing = false;
        assert!(verify_update_restart(&state).is_err());
        reserve_task_start(&state, Submission::Append).unwrap();
    }
}
