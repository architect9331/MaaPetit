//! Each coordinator owns its own Win32 popup. No shared HWND, event bus or ledger.
use super::{mouse_guard_armed, win32_overlay, ScreenRect};
#[cfg(test)]
use windows::Win32::UI::HiDpi::GetDpiForWindow;
use windows::{
    core::Result,
    Win32::{
        Foundation::{E_FAIL, HWND, POINT},
        UI::WindowsAndMessaging::*,
    },
};

pub(super) mod business;
use maapetit_island::{self as native, comparison, window::Popup, Capsule};
pub(super) mod diagnostics;
mod filters;
pub(crate) mod resident;
pub(crate) mod feed;
mod input;

#[derive(Default)]
pub(super) struct Host {
    popup: Option<Popup>,
    last: Option<(Capsule, (i32, i32))>,
    protected: Option<bool>,
    suspended: bool,
    basic: bool,
    rebuild_attempted: bool,
    input: input::Input,
    comparison: comparison::Cache,
    versions: comparison::Versions,
    scale: f64,
}

impl Drop for Host {
    fn drop(&mut self) {
        self.release_surface();
    }
}

impl Host {
    // Release on device failure or temporary loss of the game anchor.
    // Preserve analysis, paging and frozen history, never stale pointer actions.
    fn release_surface(&mut self) {
        // Destroy the owned search edit before its parent HWND.
        self.input.filters.close_editor();
        if let Some(popup) = self.popup.take() {
            self.input.cancel(popup.hwnd());
        }
        self.input.pending = None;
        self.comparison = Default::default();
        self.versions = Default::default();
        self.last = None;
        self.protected = None;
    }

    fn presentation_failed(&mut self) {
        self.release_surface();
        if self.rebuild_attempted {
            self.suspend();
        } else {
            self.rebuild_attempted = true;
        }
    }

    pub(super) fn suspend(&mut self) {
        self.hide();
        // Suspend after a bounded retry until the overlay is disabled.
        self.suspended = true;
    }
    pub(super) fn available(&self) -> bool {
        !self.suspended
    }
    pub(super) fn hide(&mut self) {
        self.release_surface();
        self.suspended = false;
        self.basic = false;
        self.rebuild_attempted = false;
        self.input = Default::default();
    }

    fn switch_scene(&mut self, scene: &str) {
        if self.input.scene == scene {
            return;
        }
        if let Some(popup) = &self.popup {
            self.input.cancel(popup.hwnd());
        }
        self.input.filters.close_editor();
        // Never hit-test queued pointer messages against the old drawer.
        self.last = None;
        self.rebuild_attempted = false;
        self.input = Default::default();
        self.comparison = Default::default();
        self.versions = Default::default();
        self.input.scene = scene.to_owned();
        if scene == "fish" {
            self.input.update(input::Action::Scope(false));
        }
    }

    fn drawer(
        &mut self,
        frame: &mut Capsule,
        controls: Vec<(String, bool)>,
        rows: Vec<(String, bool)>,
        debug: bool,
        more: &str,
    ) {
        const LIMIT: usize = 8;
        let count = rows.len();
        self.input.offset = self.input.offset.min(count.saturating_sub(LIMIT));
        let visible: Vec<_> = rows
            .into_iter()
            .skip(self.input.offset)
            .take(LIMIT)
            .collect();
        let top = frame.height;
        frame.height += 60 + visible.len() as u32 * 23;
        frame.drawer = Some(native::Drawer {
            top,
            debug,
            controls,
            rows: visible,
            offset: self.input.offset,
            count,
            capacity: LIMIT,
            more: more.to_owned(),
            ..Default::default()
        });
    }
    fn apply_collapse(&self, frame: &mut Capsule, mode: &str, seconds: u32) {
        if self.input.compact(mode, seconds, frame.locked) {
            frame.width = 44;
            frame.height = 44;
            frame.show_dot = true;
            frame.drawer = None;
        }
    }

    pub(super) fn show(
        &mut self,
        mut frame: Capsule,
        anchor: ScreenRect,
        avoid: Option<ScreenRect>,
        protect: bool,
        position: impl Fn(i32, i32, f64) -> (i32, i32),
    ) -> Result<()> {
        if self.basic {
            frame.height = 44;
            frame.width = 484;
            frame.drawer = None;
            frame.locked = true;
        }
        let logical_width = if frame.compact() { 44 } else { 484 };
        let (x, y) = position(logical_width, frame.height as i32, 1.);
        // SAFETY: standard STATIC class, no custom callback. All operations, including
        // message dispatch and teardown, execute on the coordinator owning this popup.
        unsafe {
            if self.popup.is_none() {
                self.popup = Some(Popup::new(x, y)?);
            }
            let popup = self.popup.as_ref().ok_or(E_FAIL)?;
            let hwnd = popup.hwnd();
            self.input.pump(
                hwnd,
                self.last.as_ref().filter(|_| !self.basic),
                frame.locked,
            )?;
            if let Some(drawer) = frame.drawer.as_mut() {
                drawer.scroll_hover = self.input.scroll_hover;
                drawer.menu = self.input.menu;
            }
            if !IsWindow(Some(hwnd)).as_bool() {
                return Err(E_FAIL.into());
            }
            if self.protected != Some(protect) {
                popup.protect(protect)?;
                self.protected = Some(protect);
                self.last = None;
            }
            let drag = self.input.drag.or(match self.input.pending {
                Some(input::Action::Drag(x, y)) => Some((x, y)),
                _ => None,
            });
            let scale =
                popup.scale_at(drag.unwrap_or((x, y)), logical_width, frame.height as i32)?;
            self.scale = scale;
            let fit = scale
                .min(anchor.width() as f64 / logical_width as f64)
                .min(anchor.height() as f64 / frame.height as f64)
                .min(1024. / frame.height as f64);
            frame.width = (logical_width as f64 * fit).round() as u32;
            frame.height = (frame.height as f64 * fit).round() as u32;
            if !frame.valid() {
                return Err(E_FAIL.into());
            }
            let (width, height) = (frame.width as i32, frame.height as i32);
            let pos = drag.unwrap_or_else(|| position(width, height, scale));
            let area = ScreenRect {
                left: pos.0,
                top: pos.1,
                right: pos.0.saturating_add(width),
                bottom: pos.1.saturating_add(height),
            };
            if avoid.is_some_and(|game| super::rects_overlap(game, area)) {
                let _ = ShowWindow(hwnd, SW_HIDE);
                self.last = None;
                self.input.cancel(hwnd);
                return Ok(());
            }
            if !self.last.as_ref().is_some_and(|(old, _)| old == &frame) {
                let position = POINT { x: pos.0, y: pos.1 };
                if self.basic {
                    native::present_basic(hwnd, &frame, position)?;
                } else if let Ok(pixels) = native::render(&frame) {
                    native::present_at(hwnd, &frame, &pixels, position)?;
                } else {
                    // Rebuild once. A repeated paint failure degrades to GDI on
                    // the next tick. Affinity failures never enter this branch.
                    if self.rebuild_attempted {
                        self.basic = true;
                        self.rebuild_attempted = false;
                        log::warn!("Native island paint unavailable, using read-only status");
                    }
                    return Err(E_FAIL.into());
                }
            }
            popup.show_at(pos, self.last.as_ref().is_none_or(|(_, p)| *p != pos))?;
            self.rebuild_attempted = false;
            self.last = Some((frame, pos));
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests;
