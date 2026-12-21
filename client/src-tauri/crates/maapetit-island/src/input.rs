//! Hit testing in logical coordinates, independent of the platform event loop.
use crate::Capsule;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Action {
    Lock,
    Expand,
    More,
    Scope(bool),
    Start,
    Ignore,
    Analysis(usize),
    Mode(u8),
    StrategyScope(u32),
    StrategyGoal(u8),
    StrategyView(u32),
    Compare(u64),
    Extra,
    Series(u8),
    Filter(usize),
    Inspect(usize),
    Scroll(i32),
    Thumb(i32),
    Drag(i32, i32),
    Freeze,
    Issues,
    Replay,
    Export,
}

pub fn hit(f: &Capsule, x: i32, y: i32) -> Action {
    if f.compact() {
        return Action::Expand;
    }
    if let Some(drawer) = &f.drawer {
        if drawer.menu {
            let row = y - drawer.top as i32;
            return if (18..466).contains(&x) && (4..40).contains(&row) {
                match (x - 18) / 112 {
                    0 => Action::Start,
                    1 => Action::Lock,
                    2 => Action::Expand,
                    _ => Action::More,
                }
            } else {
                Action::More
            };
        }
        if let Some(track) = drawer
            .scrollbar()
            .filter(|t| x >= 466 && (t.top..=t.top + t.height).contains(&(y as f32)))
        {
            let grab = if (track.thumb..track.thumb + track.length).contains(&(y as f32)) {
                y as f32 - track.thumb
            } else {
                track.length / 2.
            };
            return Action::Thumb(grab.round() as i32);
        }
        let row = y - drawer.top as i32;
        if row >= 0 {
            if drawer.debug && row >= 64 {
                return Action::Inspect(((row - 69).max(0) / 23) as usize);
            }
            if drawer.debug && (32..64).contains(&row) {
                return Action::Filter(((x - 15).clamp(0, 453) * 5 / 454) as usize);
            }
            if !drawer.debug && drawer.controls.len() == 4 {
                if row < 36 {
                    return Action::Analysis(((x - 15).clamp(0, 453) / 114) as usize);
                }
                if let Some(s) = &drawer.strategy {
                    if (43..75).contains(&row) {
                        if (382..470).contains(&x) {
                            return Action::StrategyGoal(u8::from(x >= 426));
                        }
                        if (15..375).contains(&x) && !s.scopes.is_empty() {
                            let width = (360 / s.scopes.len() as i32).min(96);
                            if width > 0 && (x - 15) / width < s.scopes.len() as i32 {
                                return Action::StrategyScope(((x - 15) / width) as u32);
                            }
                        }
                    }
                    if (150..179).contains(&row) && x >= 15 && (x - 15) / 40 < s.views.len() as i32
                    {
                        return Action::StrategyView(((x - 15) / 40) as u32);
                    }
                    if row >= 314 && x >= 427 {
                        return Action::More;
                    }
                    return Action::Ignore;
                }
                if drawer.versions.is_some() {
                    let height = (f.height as f64 * 484. / f.width as f64).round() as i32;
                    if (399..471).contains(&x) && (height - 29..height - 5).contains(&y) {
                        return Action::More;
                    }
                    return if (39..69).contains(&row) && (258..468).contains(&x) {
                        Action::Mode(((x - 258) / 35) as u8)
                    } else {
                        Action::Ignore
                    };
                }
                if let Some(history) = &drawer.history {
                    if (39..69).contains(&row) && (258..468).contains(&x) {
                        return Action::Mode(((x - 258) / 35) as u8);
                    }
                    if (98..198).contains(&row) && (23..461).contains(&x) {
                        let slot = (x - 23) as usize * history.recent.len() / 438;
                        if let Some(bar) = history.recent.get(slot).filter(|b| b.key != 0) {
                            return Action::Compare(bar.key);
                        }
                    }
                    if (207..236).contains(&row) && x >= 390 && history.best != 0 {
                        return Action::Compare(history.best);
                    }
                    if row
                        >= (f.height as f64 * 484. / f.width as f64).round() as i32
                            - drawer.top as i32
                            - 30
                        && x >= 400
                    {
                        return Action::More;
                    }
                    if !drawer.metrics.is_empty()
                        && (39..69).contains(&row)
                        && (158..252).contains(&x)
                    {
                        return Action::Extra;
                    }
                    return Action::Ignore;
                }
                if row
                    >= (f.height as f64 * 484. / f.width as f64).round() as i32
                        - drawer.top as i32
                        - 28
                {
                    return if x >= 399 {
                        Action::More
                    } else {
                        Action::Ignore
                    };
                }
                if drawer.controls[0].1 && (40..68).contains(&row) && x >= 134 {
                    return Action::Series(((x - 134) / 84).min(3) as u8);
                }
                if !drawer.controls[0].1 && row < 67 && !drawer.filters.is_empty() {
                    return Action::Analysis(
                        4 + ((x - 15).clamp(0, 453) as usize * drawer.filters.len() / 454),
                    );
                }
                return Action::Expand;
            }
            return if row >= 32 {
                Action::Expand
            } else if x >= 398 {
                Action::More
            } else if x >= 314 {
                Action::Start
            } else if drawer.debug {
                match x {
                    0..=84 => Action::Freeze,
                    85..=161 => Action::Issues,
                    162..=238 => Action::Replay,
                    _ => Action::Export,
                }
            } else {
                Action::Start
            };
        }
    }
    let lock_y = if f.panel.is_some() { 17 } else { 50 };
    if (417..447).contains(&x) && (y - lock_y).abs() <= 15 {
        return Action::Lock;
    }
    if f.panel.is_none() && (12..94).contains(&x) && (5..32).contains(&y) {
        return Action::Scope(x >= 53);
    }
    Action::Expand
}
