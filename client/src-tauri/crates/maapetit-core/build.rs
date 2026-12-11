use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;

/// 占位前端页面，在未运行 `pnpm build` 的 dev/test 环境下满足 `rust-embed` 目录校验。
const PLACEHOLDER_INDEX_HTML: &str =
    "<!DOCTYPE html><html><body>Frontend not built. Run <code>pnpm build</code> first.</body></html>";

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=../../../dist");

    compile_macos_scstream_bridge();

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

fn compile_macos_scstream_bridge() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos") {
        return;
    }

    let src = "src/macos_capture/scstream_bridge.m";
    println!("cargo:rerun-if-changed={src}");

    let out_dir = std::path::PathBuf::from(
        std::env::var("OUT_DIR").expect("OUT_DIR must be set by Cargo"),
    );
    let obj_path = out_dir.join("scstream_bridge.o");
    let lib_path = out_dir.join("libmaapetit_scstream.a");

    let arch = match std::env::var("CARGO_CFG_TARGET_ARCH").as_deref() {
        Ok("aarch64") => "arm64",
        Ok("x86_64") => "x86_64",
        _ => "arm64",
    };

    let status = std::process::Command::new("clang")
        .args([
            "-fobjc-arc",
            "-O2",
            "-arch",
            arch,
            "-mmacosx-version-min=14.0",
            "-c",
            src,
            "-o",
        ])
        .arg(&obj_path)
        .status()
        .expect("failed to invoke clang for scstream_bridge.m");
    assert!(status.success(), "clang failed to compile {src}");

    let ar_status = std::process::Command::new("ar")
        .args(["rcs"])
        .arg(&lib_path)
        .arg(&obj_path)
        .status()
        .expect("failed to invoke ar for libmaapetit_scstream.a");
    assert!(ar_status.success(), "ar failed to archive libmaapetit_scstream.a");

    println!("cargo:rustc-link-search=native={}", out_dir.display());
    println!("cargo:rustc-link-lib=static=maapetit_scstream");
    for framework in [
        "ScreenCaptureKit",
        "CoreMedia",
        "CoreVideo",
        "CoreGraphics",
        "Foundation",
    ] {
        println!("cargo:rustc-link-lib=framework={framework}");
    }
}
