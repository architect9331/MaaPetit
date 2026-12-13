//! Windows idle-sleep inhibition for a submitted queue, not a permanent power-plan change.
use super::types::MaaState;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::sync::Arc;
use std::time::Duration;
use windows::core::PWSTR;
use windows::Win32::Foundation::HANDLE;
use windows::Win32::System::Power::{
    PowerClearRequest, PowerCreateRequest, PowerRequestDisplayRequired, PowerRequestSystemRequired,
    PowerSetRequest,
};
use windows::Win32::System::Threading::{
    POWER_REQUEST_CONTEXT_SIMPLE_STRING, REASON_CONTEXT, REASON_CONTEXT_0,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Mode {
    Off,
    System,
    Display,
}

impl Mode {
    fn for_queue(value: Option<&str>) -> Self {
        match value {
            Some("Off") => Self::Off,
            Some("Display") => Self::Display,
            _ => Self::System,
        }
    }
}

pub(super) struct QueuePower {
    mode: Mode,
    request: Option<TaskPower>,
}

impl QueuePower {
    // 追加批次沿用首批策略。没有句柄也可能是关闭、仅有辅助或申请失败。
    pub(super) fn on_submitted(
        slot: &mut Option<Self>,
        reset: bool,
        value: Option<&str>,
        submitted: &[(i64, &str)],
        acquire: impl FnOnce(bool) -> Option<TaskPower>,
    ) {
        if reset {
            *slot = None;
        }
        if submitted.is_empty() {
            return;
        }
        let queue = slot.get_or_insert_with(|| Self {
            mode: Mode::for_queue(value),
            request: None,
        });
        if queue.mode != Mode::Off
            && queue.request.is_none()
            && submitted.iter().any(|(_, entry)| *entry != "MaaPetit_Exploration")
        {
            queue.request = acquire(queue.mode == Mode::Display);
        }
    }
}

pub(super) struct TaskPower {
    handle: OwnedHandle,
    display: bool,
    token: Arc<()>,
}

impl TaskPower {
    pub(super) fn start(
        state: &Arc<MaaState>,
        id: &str,
        display: bool,
    ) -> Option<Self> {
        let request = match Self::acquire(display) {
            Ok(request) => request,
            Err(err) => {
                log::warn!("Cannot inhibit Windows idle sleep: {err}");
                return None;
            }
        };

        // Normally the last task callback or an explicit stop releases the handle.
        // Missing callbacks (e.g. jobs without selected_task_id) must not hold it forever.
        // Weak references neither retain a destroyed instance nor affect a later run.
        let state = Arc::downgrade(state);
        let token = Arc::downgrade(&request.token);
        let id = id.to_owned();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(5)).await;
                let (Some(state), Some(token)) = (state.upgrade(), token.upgrade()) else {
                    return;
                };
                let Ok(mut instances) = state.instances.lock() else { return };
                let Some(instance) = instances.get_mut(&id) else { return };
                let current = instance.task_power.as_ref().and_then(|q| q.request.as_ref());
                if !current.is_some_and(|r| Arc::ptr_eq(&r.token, &token)) {
                    return;
                }
                if !instance.tasker.as_ref().is_some_and(|t| t.running()) {
                    instance.task_power = None;
                    return;
                }
            }
        });
        Some(request)
    }

    fn acquire(display: bool) -> windows::core::Result<Self> {
        let mut reason: Vec<u16> = "MaaPetit task queue is running\0".encode_utf16().collect();
        let context = REASON_CONTEXT {
            Version: 0,
            Flags: POWER_REQUEST_CONTEXT_SIMPLE_STRING,
            Reason: REASON_CONTEXT_0 { SimpleReasonString: PWSTR(reason.as_mut_ptr()) },
        };
        // SAFETY: reason is NUL-terminated and live for PowerCreateRequest. The returned
        // handle is uniquely owned, and closed even if the first request fails.
        let raw = unsafe { PowerCreateRequest(&context)? };
        let handle = unsafe { OwnedHandle::from_raw_handle(raw.0) };
        unsafe { PowerSetRequest(raw, PowerRequestSystemRequired)? };
        let display = display && unsafe { PowerSetRequest(raw, PowerRequestDisplayRequired) }
            .map_err(|err| log::warn!("Cannot keep display on: {err}")).is_ok();
        Ok(Self { handle, display, token: Arc::new(()) })
    }
}

impl Drop for TaskPower {
    fn drop(&mut self) {
        let raw = HANDLE(self.handle.as_raw_handle());
        // SAFETY: OwnedHandle stays open through Drop; clear only successful requests.
        unsafe {
            if self.display {
                let _ = PowerClearRequest(raw, PowerRequestDisplayRequired);
            }
            let _ = PowerClearRequest(raw, PowerRequestSystemRequired);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn idle_and_resident_assist_never_hold_power() {
        let mut queue = None;
        let assist = [(1, "MaaPetit_Exploration")];
        QueuePower::on_submitted(&mut queue, true, Some("Display"), &[], |_| panic!());
        assert!(queue.is_none());
        // 普通任务提交失败，只有辅助入队。
        QueuePower::on_submitted(&mut queue, true, Some("Display"), &assist, |_| panic!());
        assert!(queue.unwrap().request.is_none());
    }

    #[test]
    fn off_survives_appends_until_reset() {
        let mut queue = None;
        let tasks = [(1, "MaaPetit_ClaimMail")];
        QueuePower::on_submitted(&mut queue, true, Some("Off"), &tasks, |_| panic!());
        for value in [None, Some("System"), Some("Display")] {
            QueuePower::on_submitted(&mut queue, false, value, &tasks, |_| panic!());
        }
        let mut requested = None;
        QueuePower::on_submitted(&mut queue, true, None, &tasks, |display| {
            requested = Some(display);
            None
        });
        assert_eq!(requested, Some(false));
    }

    #[test]
    fn first_regular_job_and_retries_use_original_display_policy() {
        let mut queue = None;
        let assist = [(1, "MaaPetit_Exploration")];
        QueuePower::on_submitted(&mut queue, true, Some("Display"), &assist, |_| panic!());
        let mixed = [(2, "MaaPetit_Exploration"), (3, "MaaPetit_ClaimMail")];
        let mut requests = Vec::new();
        for value in [None, Some("Off")] {
            QueuePower::on_submitted(&mut queue, false, value, &mixed, |display| {
                requests.push(display);
                None // 模拟申请失败，下一次追加仍应使用原策略。
            });
        }
        assert_eq!(requests, [true, true]);
    }

    #[test]
    fn windows_power_requests_can_be_acquired_and_released() {
        for display in [false, true] {
            let guard = TaskPower::acquire(display).expect("create Windows power request");
            assert_eq!(guard.display, display);
            drop(guard);
        }
    }

    #[test]
    fn default_does_not_keep_the_display_awake() {
        assert_eq!(Mode::for_queue(None), Mode::System);
        assert_eq!(Mode::for_queue(Some("System")), Mode::System);
        assert_eq!(Mode::for_queue(Some("Off")), Mode::Off);
        assert_eq!(Mode::for_queue(Some("Display")), Mode::Display);
    }
}
