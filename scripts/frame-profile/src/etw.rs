//! Decode Windows Performance Toolkit events in one pass. Keep CPU samples
//! for the target processes and scheduler packets for their graphics contexts.
use crate::{capture::Run, trace::Timeline};
use anyhow::{Context, Result, ensure};
use std::{
    collections::{BTreeMap, HashMap},
    io::{BufRead, BufReader, Write},
    path::Path,
    process::{Command, Stdio},
    thread,
};

/// xperf timestamps are microseconds from the ETL's UTC FILETIME origin.
fn read(path: &Path, run: &Run, mut accept: impl FnMut(i64, &[&str])) -> Result<()> {
    let mut child = Command::new("xperf")
        .arg("-i")
        .arg(path)
        .args(["-a", "dumper", "-stacktimeshifting"])
        .stdout(Stdio::piped())
        .spawn()?;
    let mut src = BufReader::new(child.stdout.take().unwrap());
    let mut line = Vec::new();
    let mut origin = None;
    while src.read_until(b'\n', &mut line)? > 0 {
        let text = String::from_utf8_lossy(&line);
        if let Some((_, stamp)) = text.split_once(", Trace Start: ") {
            let filetime: i64 = stamp.split(',').next().unwrap().parse()?;
            origin = Some(filetime / 10 - 11644473600000000 - run.epoch_us);
            ensure!(
                text.contains("Events Lost: 0, Buffers lost: 0"),
                "lost ETW events: {text}"
            );
        } else if let Some(base) = origin {
            let event = text.trim_start();
            if event.starts_with("Stack,")
                || event.starts_with("SampledProfile,")
                || event.starts_with("I-DC")
                || event.starts_with("Microsoft-Windows-DxgKrnl/QueuePacket/win:Start")
                || event.starts_with("Microsoft-Windows-DxgKrnl/DmaPacket/")
            {
                let fields: Vec<_> = event.trim_end().split(',').map(str::trim).collect();
                if fields.len() > 4
                    && let Ok(dt) = fields[1].parse::<i64>()
                {
                    accept(base + dt, &fields)
                }
            }
        }
        line.clear();
    }
    ensure!(
        child.wait()?.success() && origin.is_some(),
        "cannot read {}",
        path.display()
    );
    Ok(())
}

fn pid(s: &str) -> Option<u32> {
    s.rsplit_once('(')?
        .1
        .trim_end_matches(')')
        .trim()
        .parse()
        .ok()
}
fn addr(s: &str) -> Option<u64> {
    u64::from_str_radix(s.strip_prefix("0x")?, 16).ok()
}

/// Symbolize all RVAs in one LLVM invocation. Drain output while feeding stdin.
fn symbols(image: &Path, pdb: &Path, addresses: Vec<u64>) -> Result<HashMap<u64, String>> {
    ensure!(pdb.is_file(), "missing Edge PDB");
    let mut child = Command::new("llvm-symbolizer")
        .arg(format!("--obj={}", image.display()))
        .arg(format!("--pdb={}", pdb.display()))
        .args(["--relative-address", "--no-inlines", "--functions=linkage"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    let mut input = child.stdin.take().unwrap();
    let result = thread::scope(|scope| -> Result<_> {
        let feed = scope.spawn(|| -> std::io::Result<()> {
            let mut writer = std::io::BufWriter::new(&mut input);
            for a in &addresses {
                writeln!(writer, "0x{a:x}")?
            }
            writer.flush()
        });
        let mut output = BufReader::new(child.stdout.take().unwrap()).lines();
        let mut result = HashMap::new();
        for a in &addresses {
            let name = output.next().context("short LLVM response")??;
            output.next().context("missing line number")??;
            ensure!(
                output.next().context("missing separator")??.is_empty(),
                "unexpected symbolizer format"
            );
            if name != "??" {
                result.insert(
                    *a,
                    format!("{}!{name}", image.file_name().unwrap().to_string_lossy()),
                );
            }
        }
        feed.join().unwrap()?;
        Ok(result)
    })?;
    drop(input);
    ensure!(
        child.wait()?.success() && !result.is_empty(),
        "symbol resolution failed"
    );
    Ok(result)
}

pub fn cpu(run: &Run, dir: &Path, pdb: &Path, out: &mut Timeline) -> Result<()> {
    let t = &run.target;
    let targets = [t.gpu, t.renderer, t.browser, t.app, t.dwm];
    let mut bases = HashMap::new();
    let mut samples = Vec::new();
    let mut selected = None;
    read(&dir.join("cpu.etl"), run, |time, f| {
        if f[0].starts_with("I-DC")
            && f.len() > 8
            && let (Some(p), Some(base)) = (pid(f[2]), addr(f[3]))
            && (targets.contains(&p) || p == 0)
        {
            let module = f[8]
                .trim_matches('"')
                .rsplit('\\')
                .next()
                .unwrap()
                .to_lowercase();
            bases.insert((p, module), base);
        }
        if !(run.start..run.end).contains(&time) {
            return;
        }
        if f[0] == "SampledProfile" {
            selected = None;
            if let Some(p) = pid(f[2])
                && targets.contains(&p)
                && let Ok(tid) = f[3].parse::<u32>()
            {
                selected = Some((time, tid));
                samples.push((time, p, tid, Vec::new()));
            }
        } else if f[0] == "Stack"
            && let Some((ts, tid)) = selected
            && ts == time
            && f[2].parse::<u32>() == Ok(tid)
            && f.len() > 5
        {
            let (_, _, _, stack) = samples.last_mut().unwrap();
            stack.push((addr(f[4]).unwrap_or_default(), f[5].to_owned()));
        }
    })?;
    let resolve = |p: u32, pc: u64, name: &str| {
        let module = name.split_once('!')?.0.to_lowercase();
        let base = bases
            .get(&(p, module.clone()))
            .or_else(|| bases.get(&(0, module.clone())))?;
        Some((module, pc.checked_sub(*base)?))
    };
    let mut tables = BTreeMap::new();
    for (_, p, _, stack) in &samples {
        for (pc, name) in stack {
            if let Some((module, rva)) = resolve(*p, *pc, name) {
                tables
                    .entry(module)
                    .or_insert_with(BTreeMap::new)
                    .insert(rva, ());
            }
        }
    }
    let mut names = HashMap::new();
    for (module, addresses) in tables {
        if module == "mxu.exe"
            && let Some(exe) = std::env::var_os("PROFILE_APP")
        {
            let image = Path::new(&exe);
            let local = image.with_extension("pdb");
            crate::symbols::check(image, &local)?;
            let table = symbols(image, &local, addresses.into_keys().collect())?;
            eprintln!("mxu.exe: {} resolved addresses", table.len());
            names.insert(module, table);
            continue;
        }
        let edge = module == "msedge.dll";
        let symbols_path = if edge {
            pdb.to_owned()
        } else {
            pdb.with_file_name(format!("{module}.pdb"))
        };
        if !symbols_path.is_file() {
            continue;
        }
        let mut image = if edge {
            t.edge.clone().into()
        } else {
            std::path::PathBuf::from(std::env::var("SystemRoot")?)
                .join("System32")
                .join(&module)
        };
        if !image.is_file() && !edge {
            image = image.with_file_name("drivers").join(&module);
        }
        if !image.is_file() {
            continue;
        }
        crate::symbols::check(&image, &symbols_path)?;
        let table = symbols(&image, &symbols_path, addresses.into_keys().collect())?;
        eprintln!("{module}: {} resolved addresses", table.len());
        names.insert(module, table);
    }
    ensure!(names.contains_key("msedge.dll"), "missing Edge symbols");
    for (time, p, tid, stack) in samples {
        let frames = stack
            .into_iter()
            .rev()
            .map(|(pc, name)| {
                if let Some((module, rva)) = resolve(p, pc, &name)
                    && let Some(symbol) = names.get(&module).and_then(|m| m.get(&rva))
                {
                    return symbol.clone();
                }
                name
            })
            .collect();
        out.samples.push((time, p, tid, frames));
    }
    Ok(())
}

/// Match DxgKrnl DMA submission and completion by graphics context and packet id.
/// These spans include scheduler occupancy, not per-shader instruction counts.
pub fn graphics(run: &Run, dir: &Path, out: &mut Timeline) -> Result<()> {
    let mut pending = HashMap::new();
    let mut owners = HashMap::new();
    let mut contexts = HashMap::new();
    let mut count = 0;
    read(&dir.join("gpu.etl"), run, |time, f| {
        if !(run.start..run.end).contains(&time) || f.len() < 14 {
            return;
        }
        if f[0] == "Microsoft-Windows-DxgKrnl/QueuePacket/win:Start" {
            if let Some(owner) = pid(f[2]) {
                owners.insert(f[9].to_owned(), owner);
            }
        } else if f[0] == "Microsoft-Windows-DxgKrnl/DmaPacket/win:Start" {
            pending.insert((f[9].to_owned(), f[12].to_owned()), time);
        } else if f[0] == "Microsoft-Windows-DxgKrnl/DmaPacket/win:Stop"
            && let Some(start) = pending.remove(&(f[9].to_owned(), f[11].to_owned()))
        {
            let label = match owners.get(f[9]).copied() {
                Some(p) if p == run.target.gpu => "WebView2",
                Some(p) if p == run.target.dwm => "DWM",
                _ => return,
            };
            let next = contexts.len() + 1;
            let ctx = contexts.entry(f[9].to_owned()).or_insert(next);
            out.span(
                &format!("GPU / {label} / context {ctx}"),
                start,
                time,
                format!(
                    "DMA {} / type {} / submit {} / preempted {}",
                    f[11], f[10], f[12], f[13]
                ),
            );
            count += 1;
        }
    })?;
    eprintln!("DxgKrnl: {count} matched DMA packets");
    ensure!(count > 0, "no GPU scheduler data");
    Ok(())
}
