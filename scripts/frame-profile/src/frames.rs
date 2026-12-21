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
    received: i64,
    feedback: i64,
    next_begin: i64,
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
    #[serde(rename = "SwapChainAddress")]
    chain: String,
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
    submit_to_receive_us: Option<i64>,
    receive_to_draw_us: Option<i64>,
    receive_to_next_begin_us: Option<i64>,
    feedback_to_display_us: Option<i64>,
    app_ready_to_dwm_present_us: i64,
    dwm_present_to_ready_us: i64,
    draw_to_present_us: i64,
    gpu_finish_after_present_us: i64,
    gpu_active_us: i64,
    app_ready_to_dwm_ready_us: i64,
    dwm_ready_us: i64,
    display_us: i64,
    display_tail_us: i64,
    main_to_app_ready_us: i64,
    input_to_app_ready_us: Option<i64>,
    main_to_dwm_us: i64,
    input_to_dwm_us: Option<i64>,
}

/// Match a unique event in the tolerance window, never the first present after input.
fn unique<T>(mut candidates: impl Iterator<Item = T>) -> Option<T> {
    let first = candidates.next()?;
    candidates.next().is_none().then_some(first)
}
/// Swap chains may change during resize. Compare display times across chains.
pub fn cadence(dir: &Path, run: &Run) -> Result<()> {
    let start = run.inputs.first().context("missing resize inputs")?.0;
    let end = run.inputs.last().unwrap().0;
    let (presents, dropped) = load(&dir.join("app.csv"))?;
    display_intervals(dir, run, &presents, &dropped)?;
    ensure!(
        presents.iter().any(|p| p.display() >= end),
        "capture ended before resize"
    );
    let mut times: Vec<_> = presents
        .iter()
        .map(Present::display)
        .filter(|t| (start..=end).contains(t))
        .collect();
    times.sort_unstable();
    times.dedup();
    ensure!(times.len() >= 2, "insufficient display events");
    let gaps = times.windows(2).map(|w| w[1] - w[0]);
    let fps = (times.len() - 1) as f64 * 1e6 / (times.last().unwrap() - times[0]) as f64;
    let slow = gaps.clone().filter(|&gap| gap > 25_000).count();
    let worst = gaps.max().unwrap() as f64 / 1000.;
    println!(
        "{} ms, {fps:.2} FPS, {slow} gaps >25 ms, worst {worst:.2} ms",
        (end - start) / 1000
    );
    Ok(())
}

/// Include every system display report, independent of Chromium frame linkage.
pub fn present_tracks(dir: &Path, run: &Run, out: &mut Timeline) -> Result<()> {
    let (presented, dropped) = load(&dir.join("app.csv"))?;
    let mut times = Vec::new();
    for p in presented {
        if (run.start..=run.end).contains(&p.display()) {
            times.push(p.display());
            out.span("PresentMon / Submission", p.time(), p.time(), "Displayed");
        }
    }
    for p in dropped {
        let t = p.time();
        if (run.start..=run.end).contains(&t) {
            out.span("PresentMon / Submission", t, t, "Dropped");
        }
    }
    times.sort_unstable();
    times.dedup();
    for pair in times.windows(2) {
        let ms = (pair[1] - pair[0]) as f64 / 1000.;
        out.span(
            "PresentMon / Display interval",
            pair[0],
            pair[1],
            format!("{ms:.2} ms"),
        );
    }
    Ok(())
}
/// Adjacent physical display reports, including those without a Chromium link.
/// A missed refresh can reflect both skipped submissions and a change in queue time.
fn display_intervals(dir: &Path, run: &Run, app: &[Present], dropped: &[Present]) -> Result<()> {
    let (Some(&(start, _)), Some(&(end, _))) = (run.inputs.first(), run.inputs.last()) else {
        return Ok(());
    };
    let mut shown: Vec<_> = app
        .iter()
        .filter(|p| (start..=end).contains(&p.display()))
        .collect();
    shown.sort_by_key(|p| p.display());
    let mut chains = std::collections::BTreeMap::new();
    for &p in &shown {
        chains.entry(&p.chain).or_insert_with(Vec::new).push(p);
    }
    let mut separate = csv::Writer::from_path(dir.join("chain-intervals.csv"))?;
    separate.write_record([
        "chain",
        "display_us",
        "interval_us",
        "dropped_between",
        "max_present_gap_us",
    ])?;
    for (chain, events) in chains {
        for pair in events.windows(2) {
            let [a, b] = [pair[0], pair[1]];
            let detail = submissions(a, b, dropped);
            separate.serialize((
                chain,
                b.display(),
                b.display() - a.display(),
                detail.map(|d| d.0),
                detail.map(|d| d.1),
            ))?;
        }
    }
    separate.flush()?;
    let mut out = csv::Writer::from_path(dir.join("intervals.csv"))?;
    let mut events = csv::Writer::from_path(dir.join("gap-presents.csv"))?;
    events.write_record([
        "display_us",
        "interval_us",
        "chain",
        "role",
        "present_us",
        "present_from_previous_display_us",
        "gpu_ready_us",
        "gpu_active_us",
    ])?;
    out.write_record([
        "display_us",
        "interval_us",
        "present_spacing_us",
        "queue_delta_us",
        "dropped_between",
        "previous_chain",
        "chain",
        "latest_requested_width_px",
    ])?;
    let mut groups = shown.chunk_by(|a, b| a.display() == b.display());
    let Some(mut prev) = groups.next() else {
        return Ok(());
    };
    for next in groups {
        let gap = next[0].display() - prev[0].display();
        // Keep both endpoints. The first delayed submission may start before
        // the last good frame reaches the display. Never infer cross-chain drops.
        if gap > 25_000
            && let ([a], [b]) = (prev, next)
        {
            let mut write = |role: &str, p: &Present| {
                events.serialize((
                    b.display(),
                    gap,
                    &p.chain,
                    role,
                    p.time(),
                    p.time() - a.display(),
                    p.ready(),
                    (p.active * 1000.).round() as i64,
                ))
            };
            write("previous", a)?;
            for p in between(a, b, dropped) {
                write("dropped", p)?;
            }
            write("next", b)?;
        }
        // Multiple swaps on one refresh cannot be assigned to one submission.
        let detail = match (prev, next) {
            ([a], [b]) => submissions(a, b, dropped).map(|(skipped, _)| {
                let spacing = b.time() - a.time();
                (spacing, gap - spacing, skipped)
            }),
            _ => None,
        };
        out.serialize((
            next[0].display(),
            gap,
            detail.map(|d| d.0),
            detail.map(|d| d.1),
            detail.map(|d| d.2),
            unique(prev.iter().map(|p| &p.chain)),
            unique(next.iter().map(|p| &p.chain)),
            run.inputs[run.inputs.partition_point(|(t, _)| *t <= next[0].display()) - 1].1,
        ))?;
        prev = next;
    }
    events.flush()?;
    out.flush()?;
    Ok(())
}

fn between<'a>(
    a: &'a Present,
    b: &'a Present,
    dropped: &'a [Present],
) -> impl Iterator<Item = &'a Present> {
    let start = dropped.partition_point(|p| p.time() <= a.time());
    dropped[start..]
        .iter()
        .take_while(move |p| p.time() < b.time())
        .filter(move |p| a.chain == b.chain && p.chain == a.chain)
}

fn submissions(a: &Present, b: &Present, dropped: &[Present]) -> Option<(usize, i64)> {
    if a.chain != b.chain || a.time() >= b.time() {
        return None;
    }
    let mut last = a.time();
    let mut count = 0;
    let mut longest = 0;
    for p in between(a, b, dropped) {
        longest = longest.max(p.time() - last);
        last = p.time();
        count += 1;
    }
    Some((count, longest.max(b.time() - last)))
}

fn load(path: &Path) -> Result<(Vec<Present>, Vec<Present>)> {
    let mut reader = csv::Reader::from_path(path)?;
    let rows: Vec<Present> = reader.deserialize().collect::<csv::Result<_>>()?;
    let (mut dropped, mut shown): (Vec<_>, Vec<_>) = rows.into_iter().partition(|p| p.dropped != 0);
    dropped.sort_by_key(Present::time);
    shown.retain(|p| p.shown > 0.);
    Ok((shown, dropped))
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
    let (app, dropped) = load(&dir.join("app.csv"))?;
    display_intervals(dir, run, &app, &dropped)?;
    let (desktop, _) = load(&dir.join("desktop.csv"))?;
    let mut writer = csv::Writer::from_path(dir.join("frames.csv"))?;
    let mut tid = None;
    let mut distribution = std::collections::BTreeMap::<&str, Vec<i64>>::new();
    let mut displays = Vec::new();
    let mut lanes = Vec::new();
    let mut matched = 0;
    let mut last = None;
    let mut total = 0;
    for row in rows.deserialize() {
        let f: Pipeline = row?;
        tid = Some(f.tid);
        if f.start < run.start || f.start > run.end {
            continue;
        }
        if matches!(
            run.scenario.as_str(),
            "step" | "resize" | "pressure" | "stall"
        ) && f.resize == 0
        {
            continue;
        }
        if run.inputs.first().is_some_and(|(t, _)| f.resize < *t) {
            continue;
        }
        ensure!(last != Some(f.start), "ambiguous main frame at {}", f.start);
        last = Some(f.start);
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
            submit_to_receive_us: (f.received > 0).then_some(f.received - f.submitted),
            receive_to_draw_us: (f.received > 0).then_some(f.draw - f.received),
            receive_to_next_begin_us: (f.next_begin > 0).then_some(f.next_begin - f.received),
            feedback_to_display_us: (f.feedback > 0).then_some(p.display() - f.feedback),
            app_ready_to_dwm_present_us: d.time() - p.ready(),
            dwm_present_to_ready_us: d.ready() - d.time(),
            draw_to_present_us: p.time() - f.draw,
            gpu_finish_after_present_us: p.ready() - p.time(),
            gpu_active_us: (p.active * 1000.).round() as i64,
            app_ready_to_dwm_ready_us: d.ready() - p.ready(),
            dwm_ready_us: d.ready(),
            display_us: p.display(),
            display_tail_us: p.display() - d.ready(),
            main_to_app_ready_us: p.ready() - f.start,
            input_to_app_ready_us: input.map(|t| p.ready() - t),
            main_to_dwm_us: d.ready() - f.start,
            input_to_dwm_us: input.map(|t| d.ready() - t),
        };
        writer.serialize(&frame)?;
        for (label, value) in [
            ("04a Submit to receive", frame.submit_to_receive_us),
            ("04b Receive to draw", frame.receive_to_draw_us),
            (
                "Viz wait marker: receive to next BeginFrame",
                frame.receive_to_next_begin_us,
            ),
            (
                "Display minus Chromium feedback",
                frame.feedback_to_display_us,
            ),
        ] {
            if let Some(us) = value {
                distribution.entry(label).or_default().push(us);
            }
        }
        for (label, value) in [
            ("01 Main frame", f.commit_end - f.start),
            ("02 Commit to activation", f.activated - f.commit_end),
            ("03 Activation to submit", f.submitted - f.activated),
            ("04 Submit to Viz draw", f.draw - f.submitted),
            ("05 Viz draw to Present", p.time() - f.draw),
            ("06 Present to GPU completion", p.ready() - p.time()),
            ("07 App GPU to DWM completion", d.ready() - p.ready()),
            (
                "07a DWM Present minus app ready",
                frame.app_ready_to_dwm_present_us,
            ),
            ("07b DWM Present to ready", frame.dwm_present_to_ready_us),
            ("08 Display tail", p.display() - d.ready()),
            ("Main to app GPU completion", frame.main_to_app_ready_us),
            ("App GPU active", frame.gpu_active_us),
            ("Main to DWM completion", d.ready() - f.start),
            ("Main to display", p.display() - f.start),
        ] {
            distribution.entry(label).or_default().push(value);
        }
        if let Some(input) = input {
            distribution
                .entry("Input to app GPU completion")
                .or_default()
                .push(p.ready() - input);
            distribution
                .entry("Input to DWM completion")
                .or_default()
                .push(d.ready() - input);
            distribution
                .entry("Input to display")
                .or_default()
                .push(p.display() - input);
        }
        let lane = lanes
            .iter()
            .position(|&end| end <= start)
            .unwrap_or(lanes.len());
        if lane == lanes.len() {
            lanes.push(0);
        }
        lanes[lane] = p.display();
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
                    &format!("Frame path / {}", lane),
                    prev,
                    end,
                    format!("#{} {name}", f.seq),
                );
            }
            prev = end;
        }
        displays.push(frame.display_us);
        matched += 1;
    }
    writer.flush()?;
    eprintln!("Frame links: {matched}/{total} presented pipelines");
    ensure!(
        matched > 0,
        "no unambiguous DWM matches; check PresentMon clocks and target"
    );
    if run.scenario != "step" && displays.len() > 1 {
        displays.sort_unstable();
        distribution.insert(
            "Matched display interval",
            displays.windows(2).map(|w| w[1] - w[0]).collect(),
        );
    }
    let mut summary = csv::Writer::from_path(dir.join("summary.csv"))?;
    summary.write_record(["stage", "count", "p50_ms", "p95_ms", "max_ms", "over_5ms"])?;
    for (label, mut values) in distribution {
        values.sort_unstable();
        let n = values.len();
        summary.serialize((
            label,
            n,
            values[n / 2] as f64 / 1000.,
            values[n * 95 / 100] as f64 / 1000.,
            values[n - 1] as f64 / 1000.,
            values.iter().filter(|v| **v > 5000).count(),
        ))?;
    }
    summary.flush()?;
    tid.context("no renderer main thread")
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn interleaved_chains_do_not_mask_submission_gaps() {
        let event = |chain: &str, ms: f64| Present {
            chain: chain.into(),
            qpc: ms / 1000.,
            gpu: 0.,
            shown: 1.,
            active: 0.,
            dropped: 0,
        };
        let a = event("a", 0.);
        let b = event("a", 50.);
        let drops = [event("b", 10.), event("a", 30.), event("b", 40.)];
        assert_eq!(submissions(&a, &b, &drops), Some((1, 30_000)));
        assert_eq!(submissions(&a, &event("b", 50.), &drops), None);
        assert_eq!(submissions(&b, &a, &drops), None);
    }
    #[test]
    fn ambiguous_presents_are_excluded() {
        assert_eq!(unique([100, 101].into_iter()), None);
        assert_eq!(unique([100].into_iter()), Some(100));
        assert_eq!(unique(std::iter::empty::<u64>()), None);
    }
    #[test]
    fn presentmon_v1_clock_has_seconds_and_millisecond_offsets() {
        let p = Present {
            chain: "a".into(),
            qpc: 1036420.0303507,
            gpu: 1.0622,
            shown: 32.2576,
            active: 2.0,
            dropped: 0,
        };
        assert_eq!(p.time(), 1036420030351);
        assert_eq!(p.ready(), 1036420031413);
        assert_eq!(p.display(), 1036420062609);
    }
}
