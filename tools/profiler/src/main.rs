mod export;
mod symbols;
mod video;

use clap::Parser;
use std::{
    env,
    ffi::OsString,
    fs,
    path::{Path, PathBuf},
    process::Command,
};
use windows_sys::Win32::System::Performance::{QueryPerformanceCounter, QueryPerformanceFrequency};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

#[derive(Parser)]
/// Profile one desktop command. Records the primary display and starts a kernel trace.
struct Args {
    #[arg(long)]
    out: PathBuf,
    /// Additional process to include in the ETW export. Repeat for multiple processes.
    #[arg(long)]
    pid: Vec<u32>,
    /// Directory of matching PDB files.
    #[arg(long)]
    symbols: Option<PathBuf>,
    #[arg(last = true, required = true)]
    command: Vec<OsString>,
}

struct KernelTrace;
impl KernelTrace {
    fn start(path: &Path) -> Result<Self> {
        let status = Command::new("xperf")
            .args([
                "-on",
                "PROC_THREAD+LOADER+PROFILE+CSWITCH",
                "-stackwalk",
                "Profile+CSwitch",
                "-buffersize",
                "1024",
                "-MinBuffers",
                "64",
                "-MaxBuffers",
                "256",
                "-f",
            ])
            .arg(path)
            .status()?;
        if !status.success() {
            return Err("cannot start kernel logger, check elevation and active sessions".into());
        }
        Ok(Self)
    }
}
impl Drop for KernelTrace {
    fn drop(&mut self) {
        if !Command::new("xperf")
            .arg("-stop")
            .status()
            .is_ok_and(|s| s.success())
        {
            eprintln!("Could not stop ETW. Check xperf -loggers.");
        }
    }
}

fn main() -> Result<()> {
    let args = Args::parse();
    let tool = Path::new(env!("CARGO_MANIFEST_DIR"));
    fs::create_dir(&args.out)?;
    let dir = args.out.canonicalize()?;
    let trace = dir.join("profile.etl");
    let probe = dir.join("probe");
    fs::create_dir(&probe)?;
    fs::write(
        probe.join("sitecustomize.py"),
        include_str!("../sitecustomize.py"),
    )?;
    let mut pythonpath = vec![probe];
    if let Some(old) = env::var_os("PYTHONPATH") {
        pythonpath.extend(env::split_paths(&old))
    }
    let mut ids = args.pid;
    let log = KernelTrace::start(&trace)?;
    let ((status, end), times) = video::record(dir.join("profiled.mp4"), || {
        let mut child = Command::new(&args.command[0])
            .args(&args.command[1..])
            .env("MAAPETIT_PROFILE_DIR", &dir)
            .env("PYTHONPATH", env::join_paths(pythonpath)?)
            .spawn()?;
        ids.push(child.id());
        Ok((child.wait()?, timestamp()))
    })?;
    drop(log);
    fs::write(dir.join("frames.json"), serde_json::to_vec(&times)?)?;
    let mut samples = vec![];
    for entry in fs::read_dir(&dir)? {
        let path = entry?.path();
        if path.extension().is_some_and(|s| s == "jsonl") {
            let id = path.file_stem().unwrap().to_string_lossy().parse::<u32>()?;
            ids.push(id);
            samples.push((id, path))
        }
    }
    let filter = ids.iter().map(u32::to_string).collect::<Vec<_>>().join(",");
    let result = Command::new("dotnet")
        .arg("run")
        .arg("--project")
        .arg(tool.join("etw"))
        .args(["-c", "Release", "--"])
        .arg(trace)
        .arg(filter)
        .arg(dir.join("events"))
        .status()?;
    if !result.success() {
        return Err("TraceEvent export failed".into());
    }
    export::write(&dir, &times, end, &samples, args.symbols.as_deref())?;
    println!("{} ({status})", dir.join("index.html").display());
    if !status.success() {
        return Err("profiled command failed".into());
    }
    Ok(())
}

/// Same 100 ns clock as Direct3D11CaptureFrame.SystemRelativeTime.
fn timestamp() -> i64 {
    let (mut count, mut freq) = (0, 0);
    // SAFETY: both out parameters point to writable 64-bit integers.
    unsafe {
        QueryPerformanceCounter(&mut count);
        QueryPerformanceFrequency(&mut freq);
    }
    (i128::from(count) * 10_000_000 / i128::from(freq)) as i64
}
