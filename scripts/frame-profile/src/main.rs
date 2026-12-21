//! Local WebView2 frame investigation.
mod capture;
mod cdp;
mod etw;
mod frames;
mod js;
mod symbols;
mod trace;
use anyhow::{Context, Result};
use std::{env, path::PathBuf};
fn main() -> Result<()> {
    let mut args = env::args().skip(1);
    let dir = PathBuf::from(
        args.next()
            .context("usage: frame-profile OUTPUT SCENARIO [PORT]")?,
    );
    let action = args.next().context("missing scenario")?;
    if action == "intervals" {
        let run = serde_json::from_slice(&std::fs::read(dir.join("run.json"))?)?;
        return frames::cadence(&dir, &run);
    }
    if matches!(action.as_str(), "cadence" | "cadence60") {
        return capture::cadence(&dir, if action == "cadence60" { 1 } else { 4 }, false);
    }
    if action == "native" {
        env::var_os("PROFILE_SYMBOLS").context("set PROFILE_SYMBOLS")?;
        capture::cadence(&dir, 4, true)?;
    } else if !matches!(action.as_str(), "symbols" | "export" | "timings") {
        capture::record(
            &dir,
            action.clone(),
            args.next().unwrap_or_else(|| "19347".to_owned()).parse()?,
        )?;
        if env::var_os("PROFILE_SYMBOLS").is_none() && env::var_os("PROFILE_TIMING_ONLY").is_none()
        {
            return Ok(());
        }
    }
    let run: capture::Run = serde_json::from_slice(&std::fs::read(dir.join("run.json"))?)?;
    let mut tl = trace::Timeline::default();
    if action == "symbols" {
        return symbols::prepare(
            &run,
            &PathBuf::from(args.next().context("missing symbol cache directory")?),
        );
    }
    let native = run.scenario == "native";
    let tid = if native {
        None
    } else {
        Some(frames::join(&run, &dir, &mut tl)?)
    };
    if action == "timings" {
        return Ok(());
    }
    if !run.timing_only {
        let pdb = if action == "export" {
            PathBuf::from(args.next().context("missing Edge PDB path")?)
        } else {
            PathBuf::from(env::var_os("PROFILE_SYMBOLS").unwrap()).join("msedge.dll.pdb")
        };
        etw::cpu(&run, &dir, &pdb, &mut tl)?;
        etw::graphics(&run, &dir, &mut tl)?;
        if let Some(tid) = tid {
            js::attach(&run, &dir, tid, &mut tl)?;
        }
    }
    frames::present_tracks(&dir, &run, &mut tl)?;
    for (t, w) in &run.inputs {
        tl.span("Input / SetWindowPos", *t, *t, format!("{w} px"));
    }
    tl.write(&dir, run.start, native)
}
