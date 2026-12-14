use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;

/// 占位前端页面，在未运行 `pnpm build` 的 dev/test 环境下满足 `rust-embed` 目录校验。
const PLACEHOLDER_INDEX_HTML: &str =
    "<!DOCTYPE html><html><body>Frontend not built. Run <code>pnpm build</code> first.</body></html>";

fn main() {
    const MANIFEST: &str = "../../../../interface.json";
    println!("cargo:rerun-if-changed={MANIFEST}");
    let source = fs::read_to_string(MANIFEST).expect("read MaaPetit interface.json");
    let manifest: serde_json::Value = serde_json::from_str(source.trim_start_matches('\u{feff}'))
        .expect("parse MaaPetit interface.json");
    let version = manifest["version"]
        .as_str()
        .expect("missing MaaPetit version");
    assert!(
        !version.is_empty()
            && version.len() <= 56
            && version
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'+')),
        "invalid MaaPetit version for iLink"
    );
    println!("cargo:rustc-env=MAAPETIT_PROJECT_VERSION={version}");
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=../../../dist");

    // `rust-embed` 在编译期要求目录存在；与 `mxu/build.rs` 并行执行时通过
    // `create_dir_all` + `create_new(true)` 原子创建占位 `index.html`，
    // 避免 Windows 并发截断写入竞争，也不会覆盖真实前端构建产物。
    let dist_dir = Path::new("../../../dist");
    let _ = fs::create_dir_all(dist_dir);
    if let Ok(mut file) = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(dist_dir.join("index.html"))
    {
        let _ = file.write_all(PLACEHOLDER_INDEX_HTML.as_bytes());
    }
}
