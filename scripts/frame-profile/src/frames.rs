//! Correlate renderer commits, Viz swaps, DXGI presents and DWM completions.
//! All clocks here are microseconds; joins reject ambiguous or missing events.
use crate::{capture::Run, trace::Timeline};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::{env, path::Path, process::Command};

#[derive(Deserialize)]
struct Pipeline {
    tid: u32,
    seq: u64,
    resize: i64,
    start: i64,
    commit_end: i64,
    activated: i64,
    submitted: i64,
    draw: i64,
    swap: i64,
    js: i64,
    style: i64,
    layout: i64,
    pre: i64,
    paint: i64,
    layers: i64,
}

#[derive(Deserialize)]
struct Present {
    #[serde(rename = "QPCTime")]
    qpc: f64,
    #[serde(rename = "Dropped")]
    dropped: u8,
    #[serde(rename = "msUntilRenderComplete")]
    gpu: f64,
    #[serde(rename = "msUntilDisplayed")]
    shown: f64,
    #[serde(rename = "msGPUActive")]
    active: f64,
}
impl Present {
    fn time(&self) -> i64 {
        (self.qpc * 1e6).round() as i64
    }
    fn ready(&self) -> i64 {
        self.time() + (self.gpu * 1e3).round() as i64
    }
    fn display(&self) -> i64 {
        self.time() + (self.shown * 1e3).round() as i64
    }
}

#[derive(Serialize)]
struct Frame {
    seq: u64,
    start_us: i64,
    resize_mark_us: i64,
    input_us: Option<i64>,
    input_to_mark_us: Option<i64>,
    main_us: i64,
    js_callbacks_us: i64,
    style_us: i64,
    layout_us: i64,
    prepaint_us: i64,
    paint_us: i64,
    layerize_us: i64,
    commit_to_activation_us: i64,
    activation_to_submit_us: i64,
    submit_to_draw_us: i64,
    draw_to_present_us: i64,
    gpu_finish_after_present_us: i64,
    gpu_active_us: i64,
    app_ready_to_dwm_ready_us: i64,
    dwm_ready_us: i64,
    display_us: i64,
    display_tail_us: i64,
    main_to_dwm_us: i64,
    input_to_dwm_us: Option<i64>,
}

/// Match a unique event in the tolerance window, never the first present after input.
fn unique<T>(mut candidates: impl Iterator<Item = T>) -> Option<T> {
    let first = candidates.next()?;
    candidates.next().is_none().then_some(first)
}
fn load(path: &Path) -> Result<Vec<Present>> {
    let mut reader = csv::Reader::from_path(path)?;
    let rows: Vec<Present> = reader.deserialize().collect::<csv::Result<_>>()?;
    Ok(rows
        .into_iter()
        .filter(|p| p.dropped == 0 && p.shown > 0.)
        .collect())
}

pub fn join(run: &Run, dir: &Path, out: &mut Timeline) -> Result<u32> {
    let processor = env::var_os("TRACE_PROCESSOR")
        .context("set TRACE_PROCESSOR to trace_processor_shell.exe")?;
    let sql = include_str!("frames.sql").replace("$renderer", &run.target.renderer.to_string());
    let result = Command::new(processor)
        .args(["query", "--format", "csv"])
        .arg(dir.join("webview.pftrace"))
        .arg(format!(" {sql}"))
        .output()?;
    ensure!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    let mut rows = csv::Reader::from_reader(result.stdout.as_slice());
    let app = load(&dir.join("app.csv"))?;
    let desktop = load(&dir.join("desktop.csv"))?;
    let mut writer = csv::Writer::from_path(dir.join("frames.csv"))?;
    let mut tid = None;
    let mut matched = 0;
    let mut total = 0;
    for row in rows.deserialize() {
        let f: Pipeline = row?;
        tid = Some(f.tid);
        if f.start < run.start || f.start > run.end {
            continue;
        }
        if matches!(run.scenario.as_str(), "step" | "resize") && f.resize == 0 {
            continue;
        }
        total += 1;
        let Some(p) = unique(
            app.iter()
                .filter(|p| p.time().abs_diff(f.swap) <= 1500 && p.time() >= f.draw),
        ) else {
            continue;
        };
        let Some(d) = unique(desktop.iter().filter(|d| {
            d.display().abs_diff(p.display()) <= 250
                && d.ready() >= p.ready()
                && d.ready() <= p.display()
        })) else {
            continue;
        };
        // Isolated steps have a quiet interval. Continuous input can be coalesced,
        // so never label the most recent SetWindowPos as its causal input.
        let input = if run.scenario == "step" {
            unique(
                run.inputs
                    .iter()
                    .filter(|(t, _)| *t <= f.resize && f.resize - *t < 90000)
                    .map(|x| x.0),
            )
        } else {
            None
        };
        let start = input.unwrap_or(f.start);
        let frame = Frame {
            seq: f.seq,
            start_us: f.start,
            resize_mark_us: f.resize,
            input_us: input,
            input_to_mark_us: input.map(|t| f.resize - t),
            main_us: f.commit_end - f.start,
            js_callbacks_us: f.js,
            style_us: f.style,
            layout_us: f.layout,
            prepaint_us: f.pre,
            paint_us: f.paint,
            layerize_us: f.layers,
            commit_to_activation_us: f.activated - f.commit_end,
            activation_to_submit_us: f.submitted - f.activated,
            submit_to_draw_us: f.draw - f.submitted,
            draw_to_present_us: p.time() - f.draw,
            gpu_finish_after_present_us: p.ready() - p.time(),
            gpu_active_us: (p.active * 1000.).round() as i64,
            app_ready_to_dwm_ready_us: d.ready() - p.ready(),
            dwm_ready_us: d.ready(),
            display_us: p.display(),
            display_tail_us: p.display() - d.ready(),
            main_to_dwm_us: d.ready() - f.start,
            input_to_dwm_us: input.map(|t| d.ready() - t),
        };
        writer.serialize(&frame)?;
        let mut prev = start;
        for (end, name) in [
            (f.start, "Before main"),
            (f.commit_end, "Renderer main"),
            (f.activated, "Activate"),
            (f.submitted, "Submit"),
            (f.draw, "Viz wait"),
            (p.time(), "Draw to DXGI"),
            (p.ready(), "App GPU completion"),
            (d.ready(), "Queue and DWM"),
            (p.display(), "Display tail"),
        ] {
            if end > prev {
                out.span(
                    &format!("Frame path / {}", matched % 8),
                    prev,
                    end,
                    format!("#{} {name}", f.seq),
                );
            }
            prev = end;
        }
        matched += 1;
    }
    writer.flush()?;
    eprintln!("Frame links: {matched}/{total} presented pipelines");
    ensure!(
        matched > 0,
        "no unambiguous DWM matches; check PresentMon clocks and target"
    );
    tid.context("no renderer main thread")
}
