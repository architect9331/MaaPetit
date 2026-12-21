//! Map a single current phase. Python merges nested fields across phases.
use super::{n, s, tr};
use crate::Capsule;
use serde_json::Value;

fn label(v: &Value, field: &str, key: &str, fallback: &str) -> String {
    let mapped = tr(v, key);
    if mapped.is_empty() {
        if field.is_empty() {
            tr(v, fallback).into()
        } else {
            field.into()
        }
    } else {
        mapped.into()
    }
}

pub fn apply(f: &mut Capsule, t: &Value, w: &Value) {
    if !t.is_object() || !matches!(s(t, "category"), "" | "fishing") {
        return;
    }
    let l = |key: &str| tr(w, key);
    let count =
        |k: &str, v: &Value| l(k).replace("{{count}}", &v.as_u64().unwrap_or(0).to_string());
    let mode = label(
        w,
        s(t, "mode"),
        &format!("mode.{}", s(t, "mode")),
        "modeGeneric",
    );
    let fish = &t["fishing"];
    let r = &fish["reel"];
    let b = &fish["bite"];
    let sh = &fish["fish_shadow"];
    let p = &fish["patrol"];
    let timer = &t["timer"];
    let elapsed = n(timer, "elapsed_s");
    let limit = n(timer, "timeout_s");
    let progress = |fallback: f64| {
        if !timer["elapsed_s"].is_number() {
            fallback
        } else if limit > 0. {
            elapsed / limit
        } else {
            0.
        }
    };
    let mut meta = if n(fish, "cast_no") > 0. {
        l("castOrdinal").replace("{{n}}", &fish["cast_no"].to_string())
    } else {
        mode.clone()
    };
    let phase = s(t, "phase");
    let detail = s(t, "detail");
    let fallback = |other: String| {
        if detail.is_empty() {
            other
        } else {
            detail.into()
        }
    };
    let state = s(sh, "state");
    let shadow = || label(w, state, &format!("shadow.{state}"), "shadowIdle");
    let outcome = |code: &str| label(w, code, &format!("outcome.{code}"), "reelDone");
    let green = 0x34d399;
    let yellow = 0xfbbf24;
    let blue = 0x38bdf8;
    f.danger = false;
    let (badge, text, color, pct) = match phase {
        "reeling" if s(r, "line_state") == "done" => {
            let mut code = s(r, "outcome");
            if code.is_empty() {
                code = s(t, "outcome")
            }
            let caught = code == "caught";
            let text = l("liveOutcomeRed")
                .replace("{{outcome}}", &outcome(code))
                .replace("{{red}}", &count("redPauses", &r["red_pauses"]));
            (
                l(if caught { "outcomeCaught" } else { "reelDone" }),
                fallback(text),
                if caught { green } else { yellow },
                if caught { 1. } else { 0. },
            )
        }
        "reeling" => {
            let down = r["lmb_down"] == true;
            let line = s(r, "line_state");
            f.danger = line == "red_danger";
            let warn = matches!(line, "red_clearing" | "hdr_heartbeat");
            let key = match line {
                "red_danger" if down => "reelRedPulse",
                "red_danger" => "reelRedRelease",
                "red_clearing" => "reelRedClearing",
                "hdr_heartbeat" => "reelHdr",
                "initial_lift" => "reelLiftGuard",
                "safe_pull" => "reelSafePull",
                "tab_confirm" => "reelTabConfirm",
                _ => "reelSafe",
            };
            let mut parts = vec![l(key).to_owned()];
            if r.is_object() {
                parts.push(l(if down { "reelHold" } else { "reelRelease" }).into())
            }
            parts.push(count("redPauses", &r["red_pauses"]));
            if r["line_locked"] == true {
                parts.push(l("lineLocked").into())
            }
            if r["hdr_guard"] == true {
                parts.push("HDR".into())
            }
            if timer["elapsed_s"].is_number() {
                meta = format!(
                    "{elapsed:.1}s/{}",
                    if limit > 0. {
                        format!("{limit:.0}s")
                    } else {
                        "--".into()
                    }
                )
            }
            let ratio = if r["elapsed_s"].is_number() && n(r, "timeout_s") > 0. {
                n(r, "elapsed_s") / n(r, "timeout_s")
            } else {
                progress(0.64)
            };
            (
                l(if f.danger {
                    "reelAlert"
                } else if warn {
                    "reelBuffer"
                } else {
                    "reelSafe"
                }),
                parts.join(" · "),
                if f.danger {
                    0xfb7185
                } else if warn {
                    yellow
                } else {
                    green
                },
                ratio,
            )
        }
        "bite_detected" | "waiting_bite" | "casting" => {
            let hit = phase == "bite_detected" || b["hit"] == true;
            let e = b["elapsed_s"].as_f64().unwrap_or(elapsed);
            let end = b["timeout_s"]
                .as_f64()
                .or(timer["timeout_s"].as_f64())
                .unwrap_or(25.);
            let message = if hit {
                let score = if phase == "bite_detected" && !b["cc_score"].is_number() {
                    l("liveHookLift").into()
                } else {
                    l("liveHookLiftScore").replace("{{score}}", &format!("{:.2}", n(b, "cc_score")))
                };
                if phase == "bite_detected" {
                    fallback(score)
                } else {
                    score
                }
            } else if b.is_object() {
                let mut a = format!(
                    "{} · {e:.1}s / {end}s",
                    l(if b["fish_present"] == false {
                        "biteAway"
                    } else {
                        "biteWatch"
                    })
                );
                for (field, key) in [("tab_streak", "tabStreak"), ("miss_streak", "missStreak")] {
                    if n(b, field) > 0. {
                        a.push_str(" · ");
                        a.push_str(&count(key, &b[field]));
                        break;
                    }
                }
                a
            } else {
                fallback(l("liveSplash").into())
            };
            (
                l(if hit {
                    "liveHooked"
                } else if phase == "casting" {
                    "liveCasting"
                } else {
                    "liveWaitingBite"
                }),
                message,
                if hit { green } else { 0x22d3ee },
                if hit {
                    1.
                } else if end > 0. {
                    e / end
                } else {
                    0.45
                },
            )
        }
        "bite_timeout" | "retreating" | "stall_recovery" | "lost_coast" | "pier_bypass" => {
            let badge = match phase {
                "bite_timeout" => "liveBiteTimeout",
                "stall_recovery" => "liveUnstuck",
                "lost_coast" => "liveFindCoast",
                "pier_bypass" => "liveBypassPier",
                _ => "liveRecover",
            };
            let text = if phase == "stall_recovery" && !s(p, "recovery").is_empty() {
                l("liveUnstuckDetail").replace("{{detail}}", s(p, "recovery"))
            } else if matches!(phase, "retreating" | "bite_timeout")
                && !s(sh, "retreat_reason").is_empty()
            {
                let mut a = l("liveRetreatDetail").replace("{{reason}}", s(sh, "retreat_reason"));
                if n(sh, "cooldown_s") > 0. {
                    a.push_str(&format!(" ({}s)", n(sh, "cooldown_s")))
                }
                a
            } else {
                fallback(shadow())
            };
            if n(p, "stall_streak") > 0. {
                meta = count("stallStep", &p["stall_streak"])
            }
            (l(badge), text, yellow, progress(0.5))
        }
        "aiming" | "fish_spotted" | "verifying_fish" => {
            let mut parts = vec![shadow()];
            if sh["is_gold"] == true {
                meta = l("goldShadow").into();
                parts.push(meta.clone())
            }
            if sh["x"].is_number() && sh["y"].is_number() {
                parts.push(format!("({},{})", sh["x"], sh["y"]));
                if n(sh, "dist_px") > 0. {
                    parts.push(format!("{:.0}px", n(sh, "dist_px")))
                }
            }
            if !s(sh, "reticle_state").is_empty() {
                parts.push(l("reticle").replace("{{state}}", s(sh, "reticle_state")))
            }
            (
                l(if state == "locked" {
                    "liveLocked"
                } else if phase == "fish_spotted" {
                    "shadowSpotted"
                } else if phase == "verifying_fish" {
                    "liveVerify"
                } else {
                    "liveAimLoop"
                }),
                parts.join(" · "),
                0xa78bfa,
                if state == "locked" {
                    0.9
                } else {
                    progress(0.58)
                },
            )
        }
        "patrol" | "patrolling" => {
            meta = mode;
            let text = if p.is_object() {
                let side = l(match s(p, "ocean_side") {
                    "left" => "oceanLeft",
                    "right" => "oceanRight",
                    _ => "liveAlongShore",
                });
                let mut parts = vec![l("livePatrolMove").replace("{{side}}", side).replace(
                    "{{speed}}",
                    l(if p["sprinting"] == true {
                        "sprint"
                    } else {
                        "walk"
                    }),
                )];
                if p["ocean_ratio"].is_number() {
                    parts.push(
                        l("ocean")
                            .replace("{{pct}}", &format!("{:.0}", 100. * n(p, "ocean_ratio"))),
                    )
                }
                parts.push(count("stallTicks", &p["stall_ticks"]));
                parts.join(" · ")
            } else {
                fallback(l("shadowSearching").into())
            };
            (
                l(if p.is_object() {
                    "livePatrolShore"
                } else {
                    "livePatrolSeek"
                }),
                text,
                blue,
                progress(0.35),
            )
        }
        _ => {
            let running = t["running"] == true;
            let badge = if !s(t, "phase_label").is_empty() {
                s(t, "phase_label")
            } else if !phase.is_empty() {
                phase
            } else {
                l(if running { "liveRunning" } else { "liveEnded" })
            };
            let text = if !running && !s(t, "outcome").is_empty() {
                l("liveModeOutcome")
                    .replace("{{mode}}", &mode)
                    .replace("{{outcome}}", &outcome(s(t, "outcome")))
            } else {
                mode
            };
            (
                badge,
                fallback(text),
                if running { blue } else { 0x94a3b8 },
                progress(if running { 0.45 } else { 0. }),
            )
        }
    };
    f.status = badge.into();
    f.detail = format!("{text}  {meta}").trim().into();
    f.accent = color;
    f.progress = pct.clamp(0., 1.) as f32;
}
