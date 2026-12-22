use super::super::{debug::DebugOverlayOptions, fishing::FishingOverlayOptions};
use super::*;
use serde_json::json;

fn fixture(scene: &str, theme: &str) -> FishingOverlayOptions {
    let fish = scene == "fish";
    let title = match scene {
        "fish" => "海岸钓鱼 · 09:16 · 1小时",
        "shore" => "赶海 · 海星",
        _ => "捕虫 · 蝴蝶",
    };
    FishingOverlayOptions {
        enabled: true,
        visible: true,
        fishing_active: fish,
        click_through_locked: true,
        harvest: (!fish).then(|| json!({"scene":scene,"caught":true,"catches":12,"species":4,"purple":2,"gold":1,"radiant":0,"top":[]})),
        native_summary: Some(json!({
            "scene":scene,"width":484,"height":115,"theme":theme,"opacity":0.94,"today":false,"locked":true,
            "show_dot":false,"danger":false,"session":title,"version":"","delta":"",
            "labels":["已钓鱼数","实际效率","预估效率","预计收益"],
            "values":["100条","100.0/时","100.0/时","≈2,022"],
            "metricLabels":["本场","种类","紫色","金色","焕彩"],"rankNames":[],
            "status":if fish {"钓鱼中"} else {"新增 2"},
            "detail":"抛竿 100 次","progress":0.5,"accent":3718648
        })),
        ..Default::default()
    }
}

#[test]
fn wrong_scene_never_reuses_previous_counters() {
    let mut o = fixture("insect", "dark");
    assert!(business::frame(&o).is_some());
    o.harvest = Some(json!({"scene":"shore"}));
    assert!(business::frame(&o).is_none());
    o.fishing_active = true;
    assert!(business::frame(&o).is_none());
    o.native_summary = None;
    assert!(business::frame(&o).is_none());
}

#[test]
fn debug_and_business_release_independently() {
    let mut debug = Host::default();
    let business = Host::default();
    debug.suspend();
    assert!(!debug.available());
    assert!(business.retry_at.is_none());
    assert!(debug.popup.is_none() && debug.last.is_none());
}

#[test]
fn paint_all_summary_surfaces() {
    for theme in ["light", "dark", "aurora"] {
        for scene in ["fish", "insect", "shore", "debug"] {
            let mut f = if scene == "debug" {
                let o = DebugOverlayOptions {
                    glass_theme: Some(theme.into()),
                    island: true,
                    ..Default::default()
                };
                diagnostics::make_frame(
                    &o,
                    &[std::sync::Arc::new(
                        json!({"source":"Maa","message":"Tasker.Task.Succeeded","node":"Example"}),
                    )],
                    1,
                )
            } else {
                business::frame(&fixture(scene, theme)).unwrap()
            };
            for scale in [100, 125, 150, 175] {
                let logical = f.height;
                f.width = (484 * scale + 50) / 100;
                f.height = (logical * scale + 50) / 100;
                assert!(f.valid());
                let pixels = native::render(&f).unwrap();
                assert_eq!(pixels.len(), (4 * f.width * f.height) as usize);
                assert_eq!(pixels[3], 0);
                assert!(pixels.as_chunks::<4>().0.iter().any(|p| p[3] > 200));
                f.height = logical;
            }
        }
    }
}

#[test]
#[ignore = "requires an interactive Windows desktop"]
fn live_popup_ownership() {
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowDisplayAffinity};
    let foreground = unsafe { GetForegroundWindow() };
    let mut host = Host::default();
    let rect = super::super::work_area_for_point(0, 0);
    let pos = |_: i32, _: i32, _: f64| (rect.left, rect.top);
    let mut debug = Host::default();
    let opts = DebugOverlayOptions {
        island: true,
        click_through_locked: true,
        ..Default::default()
    };
    let frame = diagnostics::make_frame(&opts, &[], 0);
    debug
        .show(frame, rect, None, true, |w, _, _| {
            (rect.right - w, rect.top)
        })
        .unwrap();
    let debug_hwnd = debug.popup.as_ref().unwrap().hwnd();
    let mut original = None;
    for scene in ["fish", "shore", "insect"] {
        let f = business::frame(&fixture(scene, "dark")).unwrap();
        host.show(f, rect, None, true, pos).unwrap();
        let hwnd = host.popup.as_ref().unwrap().hwnd();
        assert_eq!(*original.get_or_insert(hwnd), hwnd);
        assert_ne!(debug_hwnd, hwnd);
        let mut affinity = 0;
        unsafe {
            GetWindowDisplayAffinity(hwnd, &mut affinity).unwrap();
            assert_eq!(affinity, WDA_EXCLUDEFROMCAPTURE.0);
            assert!(IsWindowVisible(hwnd).as_bool());
            assert_eq!(GetForegroundWindow(), foreground);
        }
    }
    let hwnd = host.popup.as_ref().unwrap().hwnd();
    let frame = business::frame(&fixture("fish", "dark")).unwrap();
    for protect in [false, true] {
        host.show(frame.clone(), rect, Some(rect), protect, pos)
            .unwrap();
        assert!(!unsafe { IsWindowVisible(hwnd).as_bool() });
    }
    host.retry_count = 3;
    host.show(frame, rect, None, true, pos).unwrap();
    assert_eq!(host.retry_count, 0);
    assert!(unsafe { IsWindowVisible(hwnd).as_bool() });
    assert_eq!(unsafe { GetForegroundWindow() }, foreground);
    let mut unlocked = business::frame(&fixture("fish", "dark")).unwrap();
    unlocked.locked = false;
    host.show(unlocked.clone(), rect, None, true, pos).unwrap();
    let before = unsafe { GetWindowLongW(hwnd, GWL_EXSTYLE) } as u32;
    assert_eq!(before & WS_EX_TRANSPARENT.0, 0);
    assert_ne!(before & WS_EX_NOACTIVATE.0, 0);
    host.input.update(input::Action::Expand);
    host.drawer(
        &mut unlocked,
        vec![("本场".into(), true)],
        vec![("test".into(), false)],
        false,
        "更多",
    );
    host.show(unlocked.clone(), rect, None, true, pos).unwrap();
    assert_eq!(host.popup.as_ref().unwrap().hwnd(), hwnd);
    assert_eq!(unsafe { GetForegroundWindow() }, foreground);
    // SAFETY: this test owns the popup on the current thread.
    unsafe {
        use windows::Win32::UI::Input::KeyboardAndMouse::{GetCapture, SetCapture};
        SetCapture(hwnd);
        assert_eq!(GetCapture(), hwnd);
        host.switch_scene("shore");
        assert_ne!(GetCapture(), hwnd);
        assert!(!host.input.expanded && host.last.is_none());
    }
    unlocked.locked = true;
    host.show(unlocked, rect, None, true, pos).unwrap();
    assert_ne!(
        unsafe { GetWindowLongW(hwnd, GWL_EXSTYLE) } as u32 & WS_EX_TRANSPARENT.0,
        0
    );
    host.basic = true;
    host.show(
        business::frame(&fixture("fish", "light")).unwrap(),
        rect,
        None,
        true,
        pos,
    )
    .unwrap();
    assert_eq!(
        host.last.as_ref().unwrap().0.height,
        (44. * host.scale).round() as u32
    );
    assert_eq!(unsafe { GetForegroundWindow() }, foreground);
    host.suspend();
    assert!(!unsafe { IsWindow(Some(hwnd)).as_bool() });
    assert!(unsafe { IsWindowVisible(debug_hwnd).as_bool() });
    debug.hide();
    assert!(!unsafe { IsWindow(Some(debug_hwnd)).as_bool() });
}

#[test]
fn drawer_input_and_limits() {
    use super::input::{hit, Action};
    let mut host = Host::default();
    let mut f = business::frame(&fixture("fish", "light")).unwrap();
    assert_eq!(hit(&f, 437, 50), Action::Lock);
    assert_eq!(hit(&f, 72, 15), Action::Scope(true));
    assert_eq!(hit(&f, 35, 15), Action::Scope(false));
    host.input.update(hit(&f, 300, 52));
    assert!(host.input.expanded);
    host.input.update(Action::Scroll(99));
    host.drawer(
        &mut f,
        vec![("本次收获".into(), true)],
        (0..19).map(|n| (n.to_string(), false)).collect(),
        false,
        "更多",
    );
    let drawer = f.drawer.as_ref().unwrap();
    assert_eq!(drawer.offset, 11);
    assert_eq!(drawer.rows[0].0, "11");
    assert!(matches!(hit(&f, 470, 166), Action::Thumb(_)));
    assert_eq!(drawer.rows.len(), 8);
    assert_eq!(hit(&f, 225, 127), Action::Start);
    assert_eq!(hit(&f, 330, 126), Action::Start);
    assert_eq!(hit(&f, 445, 126), Action::More);
    assert!(native::render(&f).is_ok());
    host.input.update(Action::Start);
    assert_eq!(host.input.offset, 0);
    host.hide();
    assert!(!host.input.expanded && host.input.pending.is_none());
}

#[test]
fn diagnostic_selection_is_bounded_and_not_shared() {
    use super::input::{hit, Action};
    let mut host = Host::default();
    let mut f = diagnostics::make_frame(&DebugOverlayOptions::default(), &[], 0);
    host.drawer(
        &mut f,
        vec![("冻结".into(), false); 4],
        vec![("log".into(), false); 25],
        true,
        "更多",
    );
    assert_eq!(f.drawer.as_ref().unwrap().rows.len(), 8);
    assert_eq!(hit(&f, 30, 90), Action::Freeze);
    assert_eq!(hit(&f, 110, 90), Action::Issues);
    assert_eq!(hit(&f, 185, 90), Action::Replay);
    assert_eq!(hit(&f, 270, 90), Action::Export);
    assert_eq!(hit(&f, 318, 120), Action::Filter(3));
    assert_eq!(hit(&f, 300, 174), Action::Inspect(1));
    host.input.update(Action::Expand);
    host.input.update(Action::Freeze);
    assert!(host.input.frozen.is_some());
    host.input.update(Action::Issues);
    host.input.update(Action::Replay);
    assert!(host.input.issues && host.input.replay);
    assert!(host.input.pending.is_none());
    host.input.update(Action::Expand);
    assert!(!host.input.issues && !host.input.replay && host.input.frozen.is_none());
}

#[test]
fn analysis_actions_follow_drawer_and_dpi() {
    use input::{hit, Action};
    let mut host = Host::default();
    let mut f = business::frame(&fixture("fish", "dark")).unwrap();
    host.drawer(
        &mut f,
        vec![("trend".into(), true); 4],
        vec![],
        false,
        "more",
    );
    f.width = 726;
    f.height = 657;
    let drawer = f.drawer.as_mut().unwrap();
    drawer.trend = vec![[1., 2., 3., 4., 5.], [2., 1., 4., 3., 1.]];
    assert_eq!(hit(&f, 400, 135), Action::Analysis(3));
    assert_eq!(hit(&f, 235, 167), Action::Series(1));
    assert_eq!(hit(&f, 445, 430), Action::More);
    assert!(native::render(&f).is_ok());
}

#[test]
#[ignore = "requires two physical Windows monitors"]
fn live_two_monitors() {
    use windows::Win32::UI::HiDpi::{
        SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
    };
    // Dedicated ignored test thread. Restore its awareness on exit.
    unsafe {
        let previous = SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let x = GetSystemMetrics(SM_XVIRTUALSCREEN);
        let y = GetSystemMetrics(SM_YVIRTUALSCREEN);
        let far = x + GetSystemMetrics(SM_CXVIRTUALSCREEN) - 1;
        let bottom = y + GetSystemMetrics(SM_CYVIRTUALSCREEN) - 1;
        let area = super::super::work_area_for_point;
        let first = area(x, y);
        let second = area(far, bottom);
        assert_ne!((first.left, first.top), (second.left, second.top));
        let mut host = Host::default();
        let start = GetForegroundWindow();
        for rect in [first, second, first] {
            for _ in 0..2 {
                let f = business::frame(&fixture("fish", "dark")).unwrap();
                host.show(f, rect, None, true, |w, _, _| (rect.right - w, rect.top))
                    .unwrap();
            }
            let hwnd = host.popup.as_ref().unwrap().hwnd();
            let mut r = windows::Win32::Foundation::RECT::default();
            GetWindowRect(hwnd, &mut r).unwrap();
            let dpi = GetDpiForWindow(hwnd);
            eprintln!(
                "dpi={dpi} width={} bounds={},{}",
                r.right - r.left,
                r.left,
                r.right
            );
            assert!(
                r.left >= rect.left
                    && r.right <= rect.right
                    && r.top >= rect.top
                    && r.bottom <= rect.bottom
            );
            assert_eq!(r.right - r.left, (484. * dpi as f64 / 96.).round() as i32);
            assert_eq!(GetForegroundWindow(), start);
        }
        host.hide();
        let _ = SetThreadDpiAwarenessContext(previous);
    }
}

/// Opt in with MAAPETIT_TEST_DRAG=1. Drag the unlocked test window onto
/// the secondary display. With MAAPETIT_TEST_HOTPLUG=1, disable and restore
/// that screen after release. This test never changes OS settings itself.
#[test]
#[ignore = "interactive drag on two extended displays"]
fn desktop_drag_and_reconnect() {
    if std::env::var_os("MAAPETIT_TEST_DRAG").is_none() {
        return;
    }
    use super::super::{fishing::model::compute_fishing_anchor_position, work_area_for_point};
    use windows::Win32::UI::HiDpi::{
        SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
    };
    let previous =
        unsafe { SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
    let mut o = fixture("fish", "dark");
    o.placement_mode = "desktop".into();
    o.position = "custom".into();
    o.ui_mode = "dynamic-island".into();
    o.click_through_locked = false;
    let primary = work_area_for_point(0, 0);
    let mut point = ((primary.right - 760).max(0), 220);
    let mut host = Host::default();
    let require_reconnect = std::env::var_os("MAAPETIT_TEST_HOTPLUG").is_some();
    let mut released = false;
    let mut detached = false;
    let mut done = false;
    let mut last = None;
    let start = std::time::Instant::now();
    while start.elapsed().as_secs() < 40 {
        let area = work_area_for_point(point.0, point.1);
        o.desktop_custom_x = Some(point.0 as f64);
        o.desktop_custom_y = Some(point.1 as f64);
        let f = business::frame(&o).unwrap();
        host.show(f, area, None, true, |w, h, s| {
            compute_fishing_anchor_position(area, w, h, s, &o, None, None, None)
        })
        .unwrap();
        let hwnd = host.popup.as_ref().unwrap().hwnd();
        if let Some(input::Action::Drag(x, y)) = host.input.pending.take() {
            let frame = &host.last.as_ref().unwrap().0;
            let (left, top) =
                input::desktop_drop(x, y, frame.width as i32, frame.height as i32, false);
            point = (left as i32, top as i32);
            released = true;
            eprintln!("release {x},{y}");
            // The work area above still belongs to the pre-drag position.
            last = None;
            continue;
        }
        let mut r = windows::Win32::Foundation::RECT::default();
        unsafe {
            GetWindowRect(hwnd, &mut r).unwrap();
        }
        let dpi = unsafe { GetDpiForWindow(hwnd) };
        let state = (area.left, area.top, r.left, r.top, dpi, r.right - r.left);
        // Exclude a topology change that interrupted the sample itself. The host
        // will resolve the new work area at the start of its next tick.
        let now = work_area_for_point(point.0, point.1);
        if (area.left, area.top, area.right, area.bottom)
            != (now.left, now.top, now.right, now.bottom)
        {
            last = None;
            continue;
        }
        if released && host.input.drag.is_none() {
            assert_eq!(
                r.right - r.left,
                (484. * dpi as f64 / 96.).round() as i32,
                "stale first frame on screen change {state:?}"
            );
        }
        if last != Some(state) {
            eprintln!(
                "area={},{} window={},{} width={} dpi={dpi}",
                area.left,
                area.top,
                r.left,
                r.top,
                r.right - r.left
            );
            last = Some(state);
        } else if released && host.input.drag.is_none() {
            assert!(
                r.left >= area.left
                    && r.top >= area.top
                    && r.right <= area.right
                    && r.bottom <= area.bottom
            );
            if (area.left, area.top) != (primary.left, primary.top) {
                if !require_reconnect || detached {
                    done = true;
                    break;
                }
            } else if require_reconnect && unsafe { GetSystemMetrics(SM_CMONITORS) } == 1 {
                if !detached {
                    eprintln!("detached and clamped");
                }
                detached = true;
            }
        }
        std::thread::park_timeout(std::time::Duration::from_millis(20));
    }
    host.hide();
    unsafe {
        let _ = SetThreadDpiAwarenessContext(previous);
    }
    assert!(done, "did not observe the required drag/reconnect sequence");
}

#[test]
fn one_rebuild_preserves_drawer_then_stops_on_repeated_failure() {
    let mut host = Host::default();
    host.input.expanded = true;
    host.input.offset = 2;
    host.input.pending = Some(input::Action::Lock);
    host.protected = Some(true);
    host.presentation_failed();
    assert!(host.retry_at.is_none() && host.input.expanded);
    assert_eq!(host.input.offset, 2);
    assert!(host.protected.is_none() && host.input.pending.is_none());
    host.presentation_failed();
    assert!(host.retry_at.is_some() && host.popup.is_none());
}

#[test]
fn minimizing_keeps_selection_but_changing_scene_resets_it() {
    let mut host = Host::default();
    host.switch_scene("fish");
    host.input.expanded = true;
    host.input.offset = 3;
    host.input.pending = Some(input::Action::Drag(1, 2));
    host.release_surface();
    host.switch_scene("fish");
    assert!(host.input.expanded && host.input.pending.is_none());
    assert_eq!(host.input.offset, 3);
    host.switch_scene("shore");
    assert!(!host.input.expanded);
    assert_eq!(host.input.offset, 0);
}

#[test]
fn version_cards_ignore_clicks_but_footer_opens_menu() {
    use input::{hit, Action};
    let mut host = Host::default();
    let mut f = business::frame(&fixture("fish", "light")).unwrap();
    host.drawer(
        &mut f,
        vec![("tab".into(), false); 4],
        vec![],
        false,
        "More",
    );
    f.drawer.as_mut().unwrap().versions = Some(native::VersionList {
        cards: vec![],
        offset: 0,
        count: 0,
    });
    for scale in [100, 125, 150, 175] {
        f.width = (484 * scale + 50) / 100;
        f.height = (520 * scale + 50) / 100;
        assert_eq!(hit(&f, 300, 170), Action::Mode(1));
        assert_eq!(hit(&f, 410, 263), Action::Ignore);
        assert_eq!(hit(&f, 430, 498), Action::More);
        assert_eq!(hit(&f, 398, 498), Action::Ignore);
    }
}

#[test]
fn comparison_hit_targets_and_render_at_multiple_scales() {
    use input::{hit, Action};
    let mut host = Host::default();
    let mut f = business::frame(&fixture("fish", "light")).unwrap();
    host.drawer(
        &mut f,
        vec![("tab".into(), false); 4],
        vec![],
        false,
        "更多",
    );
    let drawer = f.drawer.as_mut().unwrap();
    drawer.history = Some(
        serde_json::from_value(json!({
            "count":9,"mode":0,"average":110,"best":33,"names":[],
            "recent":[{"key":10,"time":"12:00","cph":100,"selected":true},
                      {"key":0,"time":"13:00","cph":120,"selected":false}]
        }))
        .unwrap(),
    );
    for scale in [100, 125, 150, 175] {
        f.width = (484 * scale + 50) / 100;
        f.height = (520 * scale + 50) / 100;
        assert_eq!(hit(&f, 300, 170), Action::Mode(1));
        assert_eq!(hit(&f, 65, 263), Action::Compare(10));
        assert_eq!(hit(&f, 410, 263), Action::Ignore);
        assert_eq!(hit(&f, 420, 339), Action::Compare(33));
        assert_eq!(hit(&f, 430, 498), Action::More);
        assert!(native::render(&f).is_ok());
    }
}

#[test]
fn every_business_mode_accepts_preview_and_renders_at_multiple_scales() {
    for mode in ["auto-dot", "hover-only", "never", "pinned-header"] {
        let mut o = fixture("fish", "light");
        o.preview = true;
        o.island_collapse_mode = mode.into();
        let mut frame = business::frame(&o).unwrap();
        frame.show_dot = true;
        for side in [44, 55, 66, 77] {
            frame.width = side;
            frame.height = side;
            assert!(frame.valid());
            assert_eq!(input::hit(&frame, 20, 20), input::Action::Expand);
            assert_eq!(
                native::render(&frame).unwrap().len(),
                (side * side * 4) as usize
            );
        }
    }
}

#[test]
fn compact_popup_uses_its_own_bounds_instead_of_a_webview_hit_area() {
    use input::{hit, Action};
    let mut frame = business::frame(&fixture("fish", "dark")).unwrap();
    frame.show_dot = true;
    frame.width = 44;
    frame.height = 44;
    for (x, y) in [(0, 0), (22, 22), (43, 43), (430, 50)] {
        assert_eq!(hit(&frame, x, y), Action::Expand);
    }
    frame.width = 484;
    frame.height = 115;
    assert_eq!(hit(&frame, 430, 50), Action::Lock);
}

#[test]
fn fresh_session_restores_retry_budget() {
    let mut host = Host::default();
    host.presentation_failed();
    host.hide();
    host.presentation_failed();
    assert!(host.retry_at.is_none());
    host.switch_scene("shore");
    host.presentation_failed();
    assert!(host.retry_at.is_none());
    host.presentation_failed();
    assert!(host.retry_at.is_some());
}

#[test]
fn suspended_host_probes_again_after_cooldown() {
    let mut host = Host::default();
    let expected = [1u64, 2, 4, 8, 16, 32, 32];
    for (idx, &secs) in expected.iter().enumerate() {
        assert_eq!(host.backoff_seconds(), secs);
        host.presentation_failed();
        assert!(!host.cooling_down());
        let before = std::time::Instant::now();
        host.presentation_failed();
        assert!(host.cooling_down());
        assert!(!host.available());
        let remaining = host.retry_at.unwrap().saturating_duration_since(before);
        assert!(
            remaining >= std::time::Duration::from_secs(secs).saturating_sub(std::time::Duration::from_millis(50))
                && remaining <= std::time::Duration::from_secs(secs) + std::time::Duration::from_millis(50),
            "attempt {idx}: expected ~{secs}s, got {remaining:?}"
        );
        host.retry_at = Some(std::time::Instant::now());
        assert!(host.available());
        assert!(!host.cooling_down());
        assert!(!host.rebuild_attempted);
        assert!(host.retry_at.is_none());
    }
    assert_eq!(host.retry_count, expected.len() as u32);
    host.hide();
    assert_eq!(host.retry_count, 0);
    assert_eq!(host.backoff_seconds(), 1);
    assert!(!host.cooling_down());
}

#[test]
fn desktop_mode_avoids_foreground_game_except_in_preview() {
    let game = ScreenRect {
        left: 0,
        top: 0,
        right: 1920,
        bottom: 1080,
    };
    assert_eq!(business::desktop_avoid(false, Some(game)), Some(game));
    assert_eq!(business::desktop_avoid(false, None), None);
    assert_eq!(business::desktop_avoid(true, Some(game)), None);
}
