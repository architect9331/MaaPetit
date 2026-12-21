//! Match V8 samples to native renderer samples on QPC. Keep the original
//! V8 profile as well, since its sampling period differs from ETW's.
use crate::{capture::Run, trace::Timeline};
use anyhow::{Result, ensure};
use serde::Deserialize;
use std::{collections::HashMap, fs, path::Path};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Profile {
    start_time: i64,
    nodes: Vec<Node>,
    samples: Vec<u32>,
    time_deltas: Vec<i64>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Node {
    id: u32,
    call_frame: Site,
    #[serde(default)]
    children: Vec<u32>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Site {
    function_name: String,
    url: String,
    line_number: i32,
}

pub fn attach(run: &Run, dir: &Path, main_tid: u32, out: &mut Timeline) -> Result<()> {
    let js: Profile = serde_json::from_slice(&fs::read(dir.join("js.cpuprofile"))?)?;
    ensure!(
        js.samples.len() == js.time_deltas.len(),
        "incomplete CPU profile"
    );
    let mut parents = HashMap::new();
    let mut sites = HashMap::new();
    for node in js.nodes {
        for child in node.children {
            parents.insert(child, node.id);
        }
        let site = node.call_frame;
        let path = site
            .url
            .split('?')
            .next()
            .unwrap_or_default()
            .trim_start_matches("http://localhost:1420/");
        let label = match site.function_name.as_str() {
            "(root)" | "(idle)" | "(program)" => None,
            name => Some(format!("JS {name} {path}:{}", site.line_number + 1)),
        };
        sites.insert(node.id, label);
    }
    let mut ts = js.start_time;
    let mut samples = Vec::new();
    for (id, dt) in js.samples.into_iter().zip(js.time_deltas) {
        ts += dt;
        let mut frames = Vec::new();
        let mut current = id;
        while let Some(Some(site)) = sites.get(&current) {
            frames.push(site.clone());
            let Some(parent) = parents.get(&current) else {
                break;
            };
            current = *parent;
            ensure!(frames.len() <= sites.len(), "cyclic V8 profile");
        }
        frames.reverse();
        if !frames.is_empty() && (run.start..run.end).contains(&ts) {
            out.span("V8 / sampled JS stacks", ts, ts, frames.join(" → "));
        }
        samples.push((ts, frames));
    }
    samples.sort_by_key(|(t, _)| *t);
    let mut joined = 0;
    for (time, pid, tid, stack) in &mut out.samples {
        if *tid != main_tid
            || *pid != run.target.renderer
            || !stack
                .iter()
                .any(|f| f.contains("v8::") || f.contains("Builtins_"))
        {
            continue;
        }
        let i = samples.partition_point(|s| s.0 < *time);
        if let Some((t, js)) = samples[i.saturating_sub(1)..(i + 1).min(samples.len())]
            .iter()
            .min_by_key(|s| s.0.abs_diff(*time))
            && !js.is_empty()
            && t.abs_diff(*time) <= 400
        {
            stack.push(format!("[nearest V8 sample {:+} us]", t - *time));
            stack.extend_from_slice(js);
            joined += 1;
        }
    }
    eprintln!("V8: {joined} time-correlated native stacks");
    Ok(())
}
