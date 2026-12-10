"""Prepare, verify, and package a portable Linux x86_64 tar.gz build.

Requires Python 3.11+ on the build host. Uses only the standard library and
reuses source/license verification helpers from scripts/release.py.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path, PurePosixPath
import platform
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import uuid
import zipfile

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import release  # noqa: E402

ROOT = release.ROOT
LINUX_MAAFW_SDK_SHA256 = {
    "5.14.2": "638d61b914861f9cb7b500fe3fcc3232f552421fe5f0f65d7e88352c929a7706",
}

LAUNCHER_SCRIPT = """#!/usr/bin/env sh
set -eu
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
export MAAFW_BINARY_PATH="$DIR/maafw"
export LD_LIBRARY_PATH="$DIR/maafw${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
cd "$DIR"
exec "$DIR/MaaPetit" "$@"
"""

PYTHON_STDLIB_EXCLUDES = {
    "ensurepip",
    "idlelib",
    "pydoc_data",
    "test",
    "tests",
    "tkinter",
    "turtledemo",
}

ARCHIVE_SKIP_TOP_DIRS = {"debug", "cache", "config", "logs"}


def linux_maafw_archive(version: str | None = None) -> dict[str, str]:
    maafw_ver = version or release.locked_maafw_version()
    digest = LINUX_MAAFW_SDK_SHA256.get(maafw_ver)
    if digest is None:
        raise ValueError(
            f"Unsupported Linux MaaFramework SDK version {maafw_ver}; "
            "update LINUX_MAAFW_SDK_SHA256 in scripts/package_linux.py"
        )
    name = f"MAA-linux-x86_64-v{maafw_ver}.zip"
    return {
        "name": name,
        "url": f"https://github.com/MaaXYZ/MaaFramework/releases/download/v{maafw_ver}/{name}",
        "sha256": digest,
    }


def _safe_target(destination: Path, relative: str) -> Path:
    path = PurePosixPath(relative)
    if not path.parts or path.is_absolute() or ".." in path.parts or "\\" in relative or ":" in relative:
        raise ValueError(f"Unsafe archive path: {relative}")
    dest_root = destination.resolve()
    target = dest_root.joinpath(*path.parts)
    if not target.parent.resolve().is_relative_to(dest_root) and target.parent != dest_root:
        raise ValueError(f"Unsafe archive parent path: {relative}")
    return target


def extract_zip_member_unix(
    archive: zipfile.ZipFile,
    member: zipfile.ZipInfo,
    destination: Path,
    relative: str,
) -> Path:
    """Extract a ZIP member while preserving Unix symlinks and executable bits."""
    target = _safe_target(destination, relative)
    dest_root = destination.resolve()
    if member.is_dir():
        target.mkdir(parents=True, exist_ok=True)
        return target

    target.parent.mkdir(parents=True, exist_ok=True)
    mode = member.external_attr >> 16
    if stat.S_ISLNK(mode):
        link_target = archive.read(member).decode("utf-8").strip()
        if not link_target or os.path.isabs(link_target):
            raise ValueError(f"Unsafe symlink target in archive ({relative} -> {link_target})")
        resolved_link = (target.parent / link_target).resolve()
        if not resolved_link.is_relative_to(dest_root):
            raise ValueError(f"Symlink escapes extraction root ({relative} -> {link_target})")
        if target.exists() or target.is_symlink():
            target.unlink()
        os.symlink(link_target, target)
        return target

    if target.exists() or target.is_symlink():
        target.unlink()
    with archive.open(member) as source, target.open("wb") as out:
        shutil.copyfileobj(source, out)
    perms = mode & 0o777
    if perms:
        os.chmod(target, perms)
    return target


def _is_shared_library_name(name: str) -> bool:
    return name.endswith(".so") or ".so." in name


def extract_linux_maafw_sdk(archive_path: Path, output: Path) -> None:
    """Extract MaaFramework Linux shared libraries, MaaAgentBinary, and license."""
    maafw_dir = output / "maafw"
    maafw_dir.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(archive_path) as archive:
        members = archive.infolist()
        lib_prefix: str | None = None
        for member in members:
            norm = member.filename.replace("\\", "/")
            if norm == "libMaaFramework.so" or norm.endswith("/libMaaFramework.so"):
                lib_prefix = norm.rsplit("libMaaFramework.so", 1)[0]
                break
        if lib_prefix is None:
            raise ValueError(f"libMaaFramework.so not found in {archive_path.name}")

        extracted_libs = 0
        for member in members:
            norm = member.filename.replace("\\", "/")
            if member.is_dir():
                continue
            if norm.startswith(lib_prefix):
                rel = norm[len(lib_prefix):]
                if "/" not in rel and _is_shared_library_name(rel):
                    extract_zip_member_unix(archive, member, maafw_dir, rel)
                    extracted_libs += 1
                    continue
            if "share/MaaAgentBinary/" in norm:
                rel = norm.split("share/MaaAgentBinary/", 1)[1]
                if rel:
                    extract_zip_member_unix(archive, member, maafw_dir / "MaaAgentBinary", rel)
                    continue
            if norm == "LICENSE.md" or norm.endswith("/LICENSE.md"):
                extract_zip_member_unix(archive, member, output / "licenses", "MaaFramework-LGPL-3.0.md")

    if extracted_libs == 0 or not (maafw_dir / "libMaaFramework.so").exists():
        raise ValueError(f"Failed to extract MaaFramework shared libraries from {archive_path.name}")
    validate_internal_symlinks(maafw_dir)


def validate_internal_symlinks(root: Path) -> None:
    """Ensure every symlink under root is relative, stays inside root, and resolves."""
    root_resolved = root.resolve()
    for current, dirs, files in os.walk(root, followlinks=False):
        current_path = Path(current)
        for name in [*dirs, *files]:
            entry = current_path / name
            if not entry.is_symlink():
                continue
            link_target = os.readlink(entry)
            if os.path.isabs(link_target):
                raise ValueError(f"Absolute symlink is not portable: {entry} -> {link_target}")
            resolved = (entry.parent / link_target).resolve()
            if not resolved.is_relative_to(root_resolved):
                raise ValueError(f"Symlink escapes runtime root: {entry} -> {link_target}")
            if not resolved.exists():
                raise ValueError(f"Broken symlink in runtime: {entry} -> {link_target}")


def find_managed_python_home(python_version: str) -> Path:
    """Locate uv's managed standalone relocatable CPython home directory."""
    uv = shutil.which("uv")
    if uv is None:
        raise FileNotFoundError("uv is required to locate standalone Python")
    result = subprocess.run(
        [uv, "python", "find", "--managed-python", python_version],
        cwd=ROOT,
        check=True,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    py_exec = Path(result.stdout.strip())
    if not py_exec.exists():
        raise FileNotFoundError(f"Managed Python executable not found: {py_exec}")
    if py_exec.parent.name != "bin":
        raise ValueError(f"Unexpected standalone Python layout: {py_exec}")
    return py_exec.parent.parent.resolve()


def stage_standalone_python(python_home: Path, output: Path, python_version: str) -> Path:
    """Copy a relocatable standalone CPython tree into output/python."""
    py_major_minor = ".".join(python_version.split(".")[:2])
    dest = output / "python"
    stdlib_rel = Path("lib") / f"python{py_major_minor}"

    def ignore_python_entries(directory: str, names: list[str]) -> list[str]:
        current = Path(directory)
        rel = current.relative_to(python_home)
        ignored: list[str] = []
        for name in names:
            if name == "__pycache__" or name.endswith((".pyc", ".pyo", ".a")):
                ignored.append(name)
                continue
            if rel == Path(".") and name in {"include", "share"}:
                ignored.append(name)
                continue
            if rel == Path("lib") and name == "pkgconfig":
                ignored.append(name)
                continue
            if rel == stdlib_rel and (name in PYTHON_STDLIB_EXCLUDES or name.startswith("config-")):
                ignored.append(name)
                continue
        return ignored

    shutil.copytree(python_home, dest, symlinks=True, ignore=ignore_python_entries)

    # Remove unneeded developer/GUI wrapper scripts or broken symlinks in bin/.
    bin_dir = dest / "bin"
    keep_bin = {f"python{py_major_minor}", "python3", "python"}
    if bin_dir.is_dir():
        for entry in list(bin_dir.iterdir()):
            if entry.name not in keep_bin:
                if entry.is_dir() and not entry.is_symlink():
                    shutil.rmtree(entry)
                else:
                    entry.unlink()

    if not (bin_dir / "python3").exists():
        if (bin_dir / f"python{py_major_minor}").exists():
            os.symlink(f"python{py_major_minor}", bin_dir / "python3")
        else:
            raise FileNotFoundError(f"Standalone Python missing bin/python3: {dest}")

    # Prune any broken symlinks left over after dropping excluded dev trees (e.g. tcl/tk).
    for current, dirs, files in os.walk(dest, followlinks=False):
        current_path = Path(current)
        for name in [*dirs, *files]:
            entry = current_path / name
            if entry.is_symlink() and not (entry.parent / os.readlink(entry)).exists():
                entry.unlink()

    validate_internal_symlinks(dest)
    return dest


def install_linux_wheels(output: Path, python_version: str) -> None:
    """Install locked Linux x86_64 wheels into output/python/lib/pythonX.Y/site-packages."""
    uv = shutil.which("uv")
    if uv is None:
        raise FileNotFoundError("uv is required to install locked Python wheels")
    py_major_minor = ".".join(python_version.split(".")[:2])
    site_packages = output / "python" / "lib" / f"python{py_major_minor}" / "site-packages"
    site_packages.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="maapetit-linux-uv-export-") as temp:
        exported = Path(temp) / "requirements.lock"
        subprocess.run(
            [
                uv, "export", "--quiet", "--frozen", "--no-default-groups",
                "--no-emit-project", "--no-annotate",
                "--output-file", str(exported),
            ],
            cwd=ROOT,
            check=True,
        )
        subprocess.run(
            [
                uv, "pip", "install",
                "--target", str(site_packages),
                "--python-version", py_major_minor,
                "--python-platform", "x86_64-unknown-linux-gnu",
                "--no-deps",
                "--only-binary", ":all:",
                "--require-hashes",
                "--no-compile",
                "-r", str(exported),
            ],
            cwd=ROOT,
            check=True,
        )
    subprocess.run(
        [
            uv, "pip", "install",
            "--target", str(site_packages),
            "--python-version", py_major_minor,
            "--python-platform", "x86_64-unknown-linux-gnu",
            "--no-deps",
            "--no-compile",
            str(ROOT),
        ],
        cwd=ROOT,
        check=True,
    )
    # The SDK supplies identical native .so files in maafw/. Avoid a duplicate set.
    shutil.rmtree(site_packages / "maa/bin", ignore_errors=True)
    shutil.rmtree(site_packages / "bin", ignore_errors=True)
    (site_packages / ".lock").unlink(missing_ok=True)


def verify_linux_runtime(runtime_dir: Path, *, check_agent: bool = True) -> None:
    """Verify bundled Python, native dependencies, MaaFramework resources, and agent imports."""
    runtime_dir = runtime_dir.resolve()
    python_exec = runtime_dir / "python/bin/python3"
    if not python_exec.exists():
        raise FileNotFoundError(f"Bundled Python not found: {python_exec}")

    check_core = """
import pathlib
import cv2, numpy, scipy, strenum
from maa.resource import Resource
from maa.tasker import Tasker
from maapetit.agent.ort_ctypes import find_onnxruntime_dll
root = pathlib.Path.cwd()
ort = find_onnxruntime_dll()
assert ort is not None and ort.exists(), f'ONNX Runtime shared library not found in {root / "maafw"}'
Tasker.set_log_dir(str(root / 'debug'))
resource = Resource()
resource.use_cpu()
job = resource.post_bundle(root / 'resource').wait()
assert job.succeeded and resource.loaded, 'MaaFramework resource loading failed'
print(f'Linux runtime verified: native imports, ORT ({ort.name}), OCR and pipeline resources.')
"""
    env = os.environ.copy()
    maafw_dir = str(runtime_dir / "maafw")
    env["MAAFW_BINARY_PATH"] = maafw_dir
    existing_ld = env.get("LD_LIBRARY_PATH", "")
    env["LD_LIBRARY_PATH"] = f"{maafw_dir}:{existing_ld}" if existing_ld else maafw_dir
    env["PYTHONUTF8"] = "1"

    checks = [check_core]
    if check_agent:
        checks.append(
            "import maapetit.agent.main, maapetit.mcp; "
            "print('Linux agent imports and action/recognition registrations verified.')"
        )
    for code in checks:
        result = subprocess.run(
            [str(python_exec), "-B", "-c", code],
            cwd=runtime_dir,
            env=env,
            timeout=180,
        )
        if result.returncode:
            raise RuntimeError(f"Linux runtime verification failed (exit {result.returncode})")


def collect_tar_entries(stage: Path) -> list[Path]:
    """Collect sorted release entries (regular files and symlinks) from a staged directory."""
    entries: list[Path] = []
    stage_resolved = stage.resolve()
    for current, dirs, files in os.walk(stage_resolved, followlinks=False):
        current_path = Path(current)
        rel_dir = current_path.relative_to(stage_resolved)
        pruned_dirs: list[str] = []
        for dirname in sorted(dirs):
            full_dir = current_path / dirname
            rel_parts = (rel_dir / dirname).parts if rel_dir != Path(".") else (dirname,)
            if rel_parts[0] in ARCHIVE_SKIP_TOP_DIRS or dirname == "__pycache__":
                continue
            if release.is_local_helper(full_dir, root=stage_resolved):
                continue
            if full_dir.is_symlink():
                entries.append(full_dir)
            else:
                pruned_dirs.append(dirname)
        dirs[:] = pruned_dirs

        for filename in sorted(files):
            full_file = current_path / filename
            rel_parts = (rel_dir / filename).parts if rel_dir != Path(".") else (filename,)
            if rel_parts[0] in ARCHIVE_SKIP_TOP_DIRS:
                continue
            if full_file.suffix in release.GENERATED_SUFFIXES:
                continue
            if release.is_local_helper(full_file, root=stage_resolved):
                continue
            entries.append(full_file)
    return sorted(entries, key=lambda p: p.relative_to(stage_resolved).as_posix())


def write_tar_gz(archive_path: Path, entries: list[Path], base: Path) -> Path:
    """Write a reproducible gzip-compressed tar archive preserving symlinks and modes."""
    archive_path = archive_path.resolve()
    archive_path.parent.mkdir(parents=True, exist_ok=True)
    temporary = archive_path.with_name(archive_path.name + ".partial")
    base_resolved = base.resolve()

    def normalize(info: tarfile.TarInfo) -> tarfile.TarInfo:
        info.uid = 0
        info.gid = 0
        info.uname = "root"
        info.gname = "root"
        return info

    try:
        with tarfile.open(temporary, "w:gz", compresslevel=6) as tar:
            for source in entries:
                arcname = source.relative_to(base_resolved).as_posix()
                tar.add(source, arcname=arcname, recursive=False, filter=normalize)
        temporary.replace(archive_path)
    except Exception:
        temporary.unlink(missing_ok=True)
        raise
    return archive_path


def verify_tarball_relocatable(archive_path: Path) -> None:
    """Extract the generated tarball into a fresh directory and verify binary + Python runtime."""
    with tempfile.TemporaryDirectory(prefix="maapetit-linux-smoke-") as temp:
        dest = Path(temp) / "extracted"
        dest.mkdir(parents=True, exist_ok=True)
        with tarfile.open(archive_path, "r:gz") as tar:
            tar.extractall(dest, filter="tar")
        exe = dest / "MaaPetit"
        launcher = dest / "MaaPetit.sh"
        for required in (exe, launcher, dest / "interface.json", dest / "maafw/libMaaFramework.so"):
            if not required.exists():
                raise RuntimeError(f"Tarball missing required entry: {required.name}")
        if not os.access(exe, os.X_OK):
            raise RuntimeError("Tarball MaaPetit binary is not executable")
        if not os.access(launcher, os.X_OK):
            raise RuntimeError("Tarball MaaPetit.sh launcher is not executable")
        validate_internal_symlinks(dest / "maafw")
        validate_internal_symlinks(dest / "python")
        verify_linux_runtime(dest, check_agent=False)
        ldd = shutil.which("ldd")
        if ldd:
            env = os.environ.copy()
            env["LD_LIBRARY_PATH"] = str(dest / "maafw")
            res = subprocess.run([ldd, str(exe)], capture_output=True, text=True, env=env)
            missing = [line.strip() for line in res.stdout.splitlines() if "not found" in line]
            if missing:
                raise RuntimeError(f"MaaPetit binary has unresolved shared libraries: {missing}")
    print(f"Relocatable tarball smoke test passed: {archive_path.name}", flush=True)


def prepare_linux_runtime(
    output: Path,
    *,
    python_home: Path | None = None,
    verify: bool = True,
) -> Path:
    if platform.system() != "Linux" or platform.machine().lower() not in ("x86_64", "amd64"):
        raise RuntimeError("This packager targets Linux x86_64 only")
    if verify:
        release.verify_source()
    output = release.build_output(output)
    py_ver = release.pinned_python_version()
    maafw_ver = release.locked_maafw_version()

    resolved_python_home = python_home.resolve() if python_home else find_managed_python_home(py_ver)
    stage_standalone_python(resolved_python_home, output, py_ver)

    sdk_zip = release.download(linux_maafw_archive(maafw_ver))
    extract_linux_maafw_sdk(sdk_zip, output)
    install_linux_wheels(output, py_ver)

    for directory in release.RUNTIME_DIRS:
        shutil.copytree(ROOT / directory, output / directory, ignore=release.runtime_ignored)
    shutil.copy2(ROOT / "interface.json", output / "interface.json")
    if (ROOT / "licenses").is_dir():
        shutil.copytree(ROOT / "licenses", output / "licenses", dirs_exist_ok=True)
    shutil.copytree(ROOT / "docs", output / "docs", ignore=release.runtime_ignored, dirs_exist_ok=True)
    for name in ("README.md", "README.en.md", "CHANGELOG.md",
                 "THIRD_PARTY_NOTICES.md", "LICENSE", "LICENSE.md"):
        if (ROOT / name).is_file():
            shutil.copy2(ROOT / name, output / name)

    framework_files = {
        path.name: {"size": path.stat().st_size, "sha256": release.sha256(path)}
        for path in sorted((output / "maafw").iterdir())
        if path.is_file() and not path.is_symlink() and _is_shared_library_name(path.name)
    }
    (output / "maafw/integrity.json").write_text(
        json.dumps(
            {"schema_version": 1, "maafw_version": maafw_ver, "files": framework_files},
            ensure_ascii=False,
            indent=2,
        ) + "\n",
        encoding="utf-8",
    )

    verify_linux_runtime(output, check_agent=True)
    print(f"Linux runtime prepared: {output}", flush=True)
    return output


def package_linux(
    executable: Path,
    *,
    python_home: Path | None = None,
    output_dir: Path | None = None,
) -> tuple[Path, Path]:
    if not executable.is_file():
        raise FileNotFoundError(f"Build the Linux desktop client first: {executable}")
    release.verify_source()
    version = release.read_json(ROOT / "interface.json")["version"]
    stage = ROOT / ".build/staging" / f"linux-{uuid.uuid4().hex}"
    try:
        stage = prepare_linux_runtime(stage, python_home=python_home, verify=False)

        binary_dst = stage / "MaaPetit"
        shutil.copy2(executable, binary_dst)
        os.chmod(binary_dst, 0o755)

        launcher_dst = stage / "MaaPetit.sh"
        launcher_dst.write_text(LAUNCHER_SCRIPT, encoding="utf-8", newline="\n")
        os.chmod(launcher_dst, 0o755)

        release.collect_dependency_licenses(stage)

        entries = collect_tar_entries(stage)
        out = (output_dir or (ROOT / "artifacts")).resolve()
        archive_path = out / f"MaaPetit-v{version}-linux-x86_64.tar.gz"
        write_tar_gz(archive_path, entries, stage)
        verify_tarball_relocatable(archive_path)

        checksum_path = out / f"{archive_path.name}.sha256"
        checksum_path.write_text(f"{release.sha256(archive_path)}  {archive_path.name}\n", encoding="utf-8")
        size_mib = archive_path.stat().st_size / (1024 * 1024)
        print(f"Linux release archive: {archive_path} ({size_mib:.1f} MiB)\nChecksum: {checksum_path}", flush=True)
        return archive_path, checksum_path
    finally:
        if stage.exists():
            shutil.rmtree(stage, ignore_errors=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)

    prep = sub.add_parser("prepare", help="Assemble and verify a clean Linux x86_64 runtime")
    prep.add_argument("--output", type=Path, required=True)
    prep.add_argument("--python-home", type=Path, default=None)

    pkg = sub.add_parser("package", help="Package a built Linux binary into a portable tar.gz")
    pkg.add_argument("--executable", type=Path, default=ROOT / "client/src-tauri/target/release/mxu")
    pkg.add_argument("--python-home", type=Path, default=None)
    pkg.add_argument("--output-dir", type=Path, default=ROOT / "artifacts")

    args = parser.parse_args()
    if args.command == "prepare":
        prepare_linux_runtime(args.output, python_home=args.python_home)
    else:
        package_linux(
            args.executable.resolve(),
            python_home=args.python_home.resolve() if args.python_home else None,
            output_dir=args.output_dir,
        )


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        print(f"Linux packaging failed: {error}", file=sys.stderr)
        sys.exit(1)
