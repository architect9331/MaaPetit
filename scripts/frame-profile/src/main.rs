//! Local WebView2 frame investigation.
mod capture;
mod cdp;
mod etw;
mod frames;
mod js;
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
    if action == "export" {
        let run: capture::Run = serde_json::from_slice(&std::fs::read(dir.join("run.json"))?)?;
        let mut tl = trace::Timeline::default();
        let pdb = PathBuf::from(args.next().context("missing Edge PDB path")?);
        etw::cpu(&run, &dir, &pdb, &mut tl)?;
        etw::graphics(&run, &dir, &mut tl)?;
        let tid = frames::join(&run, &dir, &mut tl)?;
        js::attach(&run, &dir, tid, &mut tl)?;
        for (t, w) in &run.inputs {
            tl.span("Input / SetWindowPos", *t, *t, format!("{w} px"));
        }
        return tl.write(&dir, run.start);
    }
    capture::record(
        &dir,
        action,
        args.next().unwrap_or_else(|| "19347".to_owned()).parse()?,
    )
}
