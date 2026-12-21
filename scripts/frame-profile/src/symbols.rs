//! Fetch public symbols for the local runtime, never upload traces or binaries.
use crate::capture::Run;
use anyhow::{Context, Result, ensure};
use std::{
    env, fs,
    path::{Path, PathBuf},
    process::Command,
};

fn field<'a>(output: &'a str, key: &str) -> Result<&'a str> {
    output
        .lines()
        .find_map(|line| line.trim().strip_prefix(key))
        .map(str::trim)
        .with_context(|| format!("missing {key}"))
}

fn inspect(cmd: &str, flags: &[&str], path: &Path) -> Result<String> {
    let data = Command::new(cmd).args(flags).arg(path).output()?;
    ensure!(data.status.success(), "{cmd} failed on {}", path.display());
    Ok(String::from_utf8(data.stdout)?)
}

/// The symbol server key uses the PE CodeView age. Stripped public PDBs may have a newer age.
fn verify(image: &str, path: &Path) -> Result<()> {
    let pdb = inspect("llvm-pdbutil", &["dump", "-summary"], path)?;
    ensure!(
        field(image, "PDBGUID:")?.eq_ignore_ascii_case(field(&pdb, "GUID:")?),
        "symbol mismatch: {}",
        path.display()
    );
    Ok(())
}
pub fn check(image: &Path, pdb: &Path) -> Result<()> {
    verify(
        &inspect("llvm-readobj", &["--coff-debug-directory"], image)?,
        pdb,
    )
}

fn fetch(image: &Path, cache: &Path) -> Result<()> {
    let info = inspect("llvm-readobj", &["--coff-debug-directory"], image)?;
    let name = field(&info, "PDBFileName:")?
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or_default();
    ensure!(
        name.ends_with(".pdb")
            && name
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c)),
        "invalid PDB name"
    );
    let guid = field(&info, "PDBGUID:")?.replace(['{', '}', '-'], "");
    let age: u32 = field(&info, "PDBAge:")?.parse()?;
    let dest = cache.join(format!(
        "{}.pdb",
        image.file_name().unwrap().to_string_lossy()
    ));
    if dest.is_file() {
        return verify(&info, &dest);
    }
    let url = format!("https://msdl.microsoft.com/download/symbols/{name}/{guid}{age:x}/{name}");
    let tmp = dest.with_extension("part");
    let result = Command::new("curl.exe")
        .args(["-fsSL", "--retry", "2", "--max-time", "600", &url, "-o"])
        .arg(&tmp)
        .status()?;
    ensure!(result.success(), "could not get {name}");
    verify(&info, &tmp)?;
    fs::rename(tmp, dest)?;
    Ok(())
}

pub fn prepare(run: &Run, cache: &Path) -> Result<()> {
    fs::create_dir_all(cache)?;
    fetch(Path::new(&run.target.edge), cache)?;
    let system = PathBuf::from(env::var("SystemRoot")?).join("System32");
    for module in [
        "dwmcore.dll",
        "d3d11.dll",
        "dxgi.dll",
        "ntdll.dll",
        "win32u.dll",
        "dcomp.dll",
        "ntoskrnl.exe",
        "win32kbase.sys",
        "win32kfull.sys",
        "drivers/dxgkrnl.sys",
        "drivers/dxgmms2.sys",
    ] {
        if let Err(err) = fetch(&system.join(module), cache) {
            eprintln!("{module}: {err:#}")
        }
    }
    Ok(())
}
