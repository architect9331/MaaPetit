use crate::{symbols::Symbols, Result};
use serde_json::json;
use std::{
    collections::{BTreeMap, HashMap},
    fs,
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
};

type Event = (f64, f64, usize, u64);
struct Profile {
    frames: Vec<String>,
    stacks: Vec<Vec<usize>>,
    tracks: BTreeMap<String, Vec<Event>>,
    start: i64,
    end: f64,
}
impl Profile {
    fn add(&mut self, track: String, (start, end, id, tid): Event) {
        if start <= self.end && end >= 0. {
            self.tracks
                .entry(track)
                .or_default()
                .push((start.max(0.), end.min(self.end), id, tid));
        }
    }
    fn ms(&self, tick: i64) -> f64 {
        (tick - self.start) as f64 / 10000.
    }
    fn python(&mut self, pid: u32, path: &Path) -> Result<()> {
        let mut previous = HashMap::new();
        let mut names = HashMap::new();
        for line in BufReader::new(fs::File::open(path)?).lines() {
            let (tick, tid, stack): (i64, u64, Option<Vec<String>>) = serde_json::from_str(&line?)?;
            if let Some(stack) = stack {
                let ids = stack
                    .into_iter()
                    .map(|name| {
                        *names.entry(name.clone()).or_insert_with(|| {
                            self.frames.push(name);
                            self.frames.len() - 1
                        })
                    })
                    .collect();
                previous.insert(tid, self.stacks.len());
                self.stacks.push(ids);
            }
            let t = self.ms(tick);
            self.add(format!("Python · {pid}"), (t, t + 0.1, previous[&tid], tid));
        }
        Ok(())
    }
    fn native(&mut self, path: &Path, freq: f64) -> Result<()> {
        let mut pending = HashMap::new();
        let mut reasons = HashMap::new();
        for line in BufReader::new(fs::File::open(path)?).lines() {
            let line = line?;
            let fields = line.split_whitespace().collect::<Vec<_>>();
            let [tick, pid, tid, kind, id, reason] = fields[..] else {
                return Err("invalid TraceEvent row".into());
            };
            let t = self.ms((tick.parse::<f64>()? * 1e7 / freq).round() as i64);
            let key = (pid.parse::<u32>()?, tid.parse::<u64>()?);
            match kind {
                "in" => {
                    if let Some((start, stack)) = pending.remove(&key) {
                        self.add(format!("切出 · {pid}"), (start, t, stack, key.1));
                    }
                }
                "out" => {
                    let stack = *reasons
                        .entry((id.parse::<i64>()?, reason.to_owned()))
                        .or_insert_with(|| {
                            let mut frames = vec![self.frames.len()];
                            self.frames.push(format!("CSwitch · {reason}"));
                            if let Ok(i) = id.parse::<usize>() {
                                frames.extend(&self.stacks[i])
                            }
                            self.stacks.push(frames);
                            self.stacks.len() - 1
                        });
                    pending.insert(key, (t, stack));
                }
                "cpu" => {
                    if let Ok(i) = id.parse::<usize>() {
                        self.add(format!("CPU · {pid}"), (t, t + 0.1, i, key.1));
                    }
                }
                _ => return Err("unknown TraceEvent".into()),
            }
        }
        Ok(())
    }
}

pub fn write(
    dir: &Path,
    times: &[i64],
    end: i64,
    samples: &[(u32, PathBuf)],
    symbols: Option<&Path>,
) -> Result<()> {
    let mut native: serde_json::Value =
        serde_json::from_reader(fs::File::open(dir.join("events.json"))?)?;
    let symbols = Symbols::load(symbols)?;
    let codes: Vec<(String, u64)> = serde_json::from_value(native["codes"].take())?;
    let frames = codes
        .into_iter()
        .map(|(module, addr)| {
            let label = symbols
                .find(&module, addr)
                .unwrap_or_else(|| format!("0x{addr:x}"));
            format!("{module}!{label}")
        })
        .collect();
    let mut profile = Profile {
        frames,
        stacks: serde_json::from_value(native["all"].take())?,
        tracks: BTreeMap::new(),
        start: times[0],
        end: ((end - times[0]) as f64 / 10000.).max(1.),
    };
    profile.native(
        &dir.join("events"),
        serde_json::from_value(native["freq"].take())?,
    )?;
    for (pid, path) in samples {
        profile.python(*pid, path)?
    }
    for events in profile.tracks.values_mut() {
        events.sort_by(|a, b| a.0.total_cmp(&b.0))
    }
    let stamps = times.iter().map(|&t| profile.ms(t)).collect::<Vec<_>>();
    let data = json!({"end":profile.end,"frames":profile.frames,"stacks":profile.stacks,"tracks":profile.tracks,"videos":{"d":stamps}});
    fs::write(dir.join("profile.js"), format!("window.P={data}"))?;
    fs::write(dir.join("sessions.js"),"window.sessions={profile:{name:'桌面采样',summary:'WGC · ETW',details:'按进程和线程查看。切出表示线程未占用 CPU，包含调度等待。Python 栈为定期采样。'}}")?;
    for (name, body) in [
        ("index.html", include_str!("../viewer/index.html")),
        ("style.css", include_str!("../viewer/style.css")),
        ("viewer.js", include_str!("../viewer/viewer.js")),
    ] {
        fs::write(dir.join(name), body)?
    }
    Ok(())
}
