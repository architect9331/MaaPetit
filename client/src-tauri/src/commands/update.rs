//! 更新安装相关命令
//!
//! 提供解压、增量/全量更新、文件移动等功能

use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use log::{info, warn};

use super::file_ops::get_exe_dir;
use super::project_patch::checked_join;
use super::types::ChangesJson;
use super::utils::{get_app_data_dir, get_exe_directory, normalize_path};

/// 单个压缩包允许解压的最大总字节数（4 GiB），防御 Zip Bomb / Tar Bomb
const MAX_EXTRACT_TOTAL_BYTES: u64 = 4 * 1024 * 1024 * 1024;
/// 同毫秒内创建批次目录的自增序号
static UPDATE_OLD_BATCH_SEQ: AtomicU64 = AtomicU64::new(1);

fn allowed_app_roots() -> Result<Vec<PathBuf>, String> {
    let mut roots = Vec::new();
    if let Ok(exe_dir) = get_exe_directory() {
        roots.push(std::fs::canonicalize(&exe_dir).unwrap_or_else(|_| normalize_path(&exe_dir.to_string_lossy())));
    }
    if let Ok(data_dir) = get_app_data_dir() {
        let canon = std::fs::canonicalize(&data_dir).unwrap_or_else(|_| normalize_path(&data_dir.to_string_lossy()));
        if !roots.iter().any(|r| r == &canon) {
            roots.push(canon);
        }
    }
    if roots.is_empty() {
        return Err("无法解析应用目录".to_string());
    }
    Ok(roots)
}

/// 校验目标路径必须严格位于 `data_dir` 或 `exe_dir` 内部（不得等于根目录本身，不得通过 `..` 或符号链接逃逸）。
fn validate_path_inside_roots(path: &Path, roots: &[PathBuf]) -> Result<PathBuf, String> {
    if path.as_os_str().is_empty() {
        return Err("路径不能为空".to_string());
    }
    if path.to_string_lossy().contains('\0') {
        return Err("路径包含非法字符".to_string());
    }

    let resolved = if path.exists() {
        std::fs::canonicalize(path)
            .map_err(|e| format!("无法解析路径 [{}]: {}", path.display(), e))?
    } else {
        normalize_path(&path.to_string_lossy())
    };

    let inside = roots
        .iter()
        .any(|root| resolved.starts_with(root) && resolved != *root);
    if !inside {
        return Err(format!(
            "拒绝操作应用目录之外的路径: {}",
            path.display()
        ));
    }

    Ok(resolved)
}

fn validate_path_inside_app_dirs(path: &Path) -> Result<PathBuf, String> {
    let roots = allowed_app_roots()?;
    validate_path_inside_roots(path, &roots)
}

fn sanitize_version_token(raw: &str) -> String {
    let stripped = raw.trim().trim_start_matches(['v', 'V']);
    let mut out: String = stripped
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
        .collect();
    while out.contains("..") {
        out = out.replace("..", "");
    }
    let trimmed = out.trim_matches('.');
    if trimmed.is_empty() {
        "unknown".to_string()
    } else {
        trimmed.to_string()
    }
}

/// 为本次更新创建一个独立的 `cache/old/update-<ts>-<seq>` 批次目录，避免逐文件清空 `cache/old` 导致 O(N²) 开销。
fn create_update_old_batch_dir() -> Result<PathBuf, String> {
    let exe_dir = get_exe_dir()?;
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let seq = UPDATE_OLD_BATCH_SEQ.fetch_add(1, Ordering::Relaxed);
    let batch_dir = Path::new(&exe_dir)
        .join("cache")
        .join("old")
        .join(format!("update-{ts}-{seq}"));
    std::fs::create_dir_all(&batch_dir)
        .map_err(|e| format!("无法创建更新备份目录 [{}]: {}", batch_dir.display(), e))?;
    Ok(batch_dir)
}

/// 解压压缩文件到指定目录，支持 zip 和 tar.gz/tgz 格式
#[tauri::command]
pub async fn extract_zip(zip_path: String, dest_dir: String) -> Result<(), String> {
    info!("extract_zip called: {} -> {}", zip_path, dest_dir);

    tokio::task::spawn_blocking(move || {
        let path_lower = zip_path.to_ascii_lowercase();

        // 根据文件扩展名判断格式
        if path_lower.ends_with(".tar.gz") || path_lower.ends_with(".tgz") {
            extract_tar_gz(&zip_path, &dest_dir)
        } else {
            extract_zip_file(&zip_path, &dest_dir)
        }
    })
    .await
    .map_err(|e| format!("解压任务异常: {}", e))?
}

/// 解压 ZIP 文件（使用 `file.is_dir()`、拒绝符号链接并限制解压总大小）
fn extract_zip_file(zip_path: &str, dest_dir: &str) -> Result<(), String> {
    let file = std::fs::File::open(zip_path)
        .map_err(|e| format!("无法打开 ZIP 文件 [{}]: {}", zip_path, e))?;

    let mut archive =
        zip::ZipArchive::new(file).map_err(|e| format!("无法解析 ZIP 文件: {}", e))?;

    // 确保目标目录存在
    std::fs::create_dir_all(dest_dir)
        .map_err(|e| format!("无法创建目录 [{}]: {}", dest_dir, e))?;

    let dest_root = Path::new(dest_dir);
    let mut total_written: u64 = 0;

    for i in 0..archive.len() {
        let file = archive
            .by_index(i)
            .map_err(|e| format!("无法读取 ZIP 条目 {}: {}", i, e))?;

        // 拒绝 Unix 符号链接条目（S_IFLNK = 0o120000）
        if file
            .unix_mode()
            .is_some_and(|mode| (mode & 0o170000) == 0o120000)
        {
            return Err(format!("更新包包含不允许的符号链接：{}", file.name()));
        }

        let rel_path = match file.enclosed_name() {
            Some(path) => path.to_path_buf(),
            None => return Err(format!("更新包文件路径无效：{}", file.name())),
        };
        let outpath = dest_root.join(&rel_path);

        if file.is_dir() {
            // 目录
            std::fs::create_dir_all(&outpath)
                .map_err(|e| format!("无法创建目录 [{}]: {}", outpath.display(), e))?;
        } else {
            // 先按头部声明大小做快速预检，再用 take() 强制限流防止伪造头部绕过
            let declared_size = file.size();
            if total_written.saturating_add(declared_size) > MAX_EXTRACT_TOTAL_BYTES {
                return Err(format!(
                    "更新包解压总大小超过上限 ({} bytes)",
                    MAX_EXTRACT_TOTAL_BYTES
                ));
            }

            if let Some(p) = outpath.parent() {
                if !p.exists() {
                    std::fs::create_dir_all(p)
                        .map_err(|e| format!("无法创建父目录 [{}]: {}", p.display(), e))?;
                }
            }

            let remaining = MAX_EXTRACT_TOTAL_BYTES.saturating_sub(total_written);
            let mut limited = file.take(remaining.saturating_add(1));
            let mut outfile = std::fs::File::create(&outpath)
                .map_err(|e| format!("无法创建文件 [{}]: {}", outpath.display(), e))?;
            let copied = std::io::copy(&mut limited, &mut outfile)
                .map_err(|e| format!("无法写入文件 [{}]: {}", outpath.display(), e))?;

            if copied > remaining {
                drop(outfile);
                let _ = std::fs::remove_file(&outpath);
                return Err(format!(
                    "更新包解压总大小超过上限 ({} bytes)",
                    MAX_EXTRACT_TOTAL_BYTES
                ));
            }
            total_written = total_written.saturating_add(copied);
        }
    }

    info!("extract_zip success ({} bytes extracted)", total_written);
    Ok(())
}

/// 解压 tar.gz/tgz 文件（显式拒绝符号链接、硬链接、路径穿越并限制解压总大小）
fn extract_tar_gz(tar_path: &str, dest_dir: &str) -> Result<(), String> {
    use flate2::read::GzDecoder;
    use tar::Archive;

    let file = std::fs::File::open(tar_path)
        .map_err(|e| format!("无法打开 tar.gz 文件 [{}]: {}", tar_path, e))?;

    let gz = GzDecoder::new(file);
    let mut archive = Archive::new(gz);

    // 确保目标目录存在
    std::fs::create_dir_all(dest_dir)
        .map_err(|e| format!("无法创建目录 [{}]: {}", dest_dir, e))?;

    let dest_root = Path::new(dest_dir);
    let mut total_written: u64 = 0;

    let entries = archive
        .entries()
        .map_err(|e| format!("无法读取 tar.gz 条目: {}", e))?;

    for entry_res in entries {
        let entry = entry_res.map_err(|e| format!("读取 tar.gz 条目失败: {}", e))?;
        let entry_type = entry.header().entry_type();

        if entry_type.is_symlink() || entry_type.is_hard_link() {
            return Err("更新包包含不允许的链接条目".to_string());
        }

        let entry_path = entry
            .path()
            .map_err(|e| format!("读取 tar.gz 路径失败: {}", e))?;

        let mut clean_rel = PathBuf::new();
        for comp in entry_path.components() {
            match comp {
                Component::Normal(part) => clean_rel.push(part),
                Component::CurDir => {}
                Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                    return Err(format!(
                        "更新包文件路径无效：{}",
                        entry_path.display()
                    ));
                }
            }
        }
        if clean_rel.as_os_str().is_empty() {
            continue;
        }

        let outpath = dest_root.join(&clean_rel);

        if entry_type.is_dir() {
            std::fs::create_dir_all(&outpath)
                .map_err(|e| format!("无法创建目录 [{}]: {}", outpath.display(), e))?;
        } else if entry_type.is_file() {
            if let Some(p) = outpath.parent() {
                if !p.exists() {
                    std::fs::create_dir_all(p)
                        .map_err(|e| format!("无法创建父目录 [{}]: {}", p.display(), e))?;
                }
            }

            let remaining = MAX_EXTRACT_TOTAL_BYTES.saturating_sub(total_written);
            let mut limited = entry.take(remaining.saturating_add(1));
            let mut outfile = std::fs::File::create(&outpath)
                .map_err(|e| format!("无法创建文件 [{}]: {}", outpath.display(), e))?;
            let copied = std::io::copy(&mut limited, &mut outfile)
                .map_err(|e| format!("无法写入文件 [{}]: {}", outpath.display(), e))?;

            if copied > remaining {
                drop(outfile);
                let _ = std::fs::remove_file(&outpath);
                return Err(format!(
                    "更新包解压总大小超过上限 ({} bytes)",
                    MAX_EXTRACT_TOTAL_BYTES
                ));
            }
            total_written = total_written.saturating_add(copied);
        } else {
            return Err(format!(
                "更新包包含不支持的条目类型：{:?}",
                entry_type
            ));
        }
    }

    info!("extract_tar_gz success ({} bytes extracted)", total_written);
    Ok(())
}

/// 检查解压目录中是否存在 changes.json（增量包标识）
#[tauri::command]
pub fn check_changes_json(extract_dir: String) -> Result<Option<ChangesJson>, String> {
    let changes_path = std::path::Path::new(&extract_dir).join("changes.json");

    if !changes_path.exists() {
        return Ok(None);
    }

    let content = std::fs::read_to_string(&changes_path)
        .map_err(|e| format!("无法读取 changes.json: {}", e))?;

    let changes: ChangesJson =
        serde_json::from_str(&content).map_err(|e| format!("无法解析 changes.json: {}", e))?;

    Ok(Some(changes))
}

/// 递归清理目录内容，逐个删除文件和空目录，返回 (成功数, 失败数)
pub fn cleanup_dir_contents(dir: &std::path::Path) -> (usize, usize) {
    let mut deleted = 0;
    let mut failed = 0;

    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                // 递归清理子目录
                let (d, f) = cleanup_dir_contents(&path);
                deleted += d;
                failed += f;
                // 尝试删除空目录
                if std::fs::remove_dir(&path).is_ok() {
                    deleted += 1;
                }
            } else {
                // 删除文件
                match std::fs::remove_file(&path) {
                    Ok(()) => deleted += 1,
                    Err(_) => failed += 1,
                }
            }
        }
    }

    // 尝试删除根目录本身
    let _ = std::fs::remove_dir(dir);

    (deleted, failed)
}

/// 将文件或目录移动到程序目录下的 `cache/old/update-<ts>-<seq>/` 批次文件夹，处理重名冲突
/// 供前端调用，统一文件移动逻辑（严格校验路径在 data_dir / exe_dir 内）
#[tauri::command]
pub fn move_file_to_old(file_path: String) -> Result<(), String> {
    let path = Path::new(&file_path);
    move_to_old_folder(path)
}

/// 将单个文件或目录移动到独立的 `cache/old/update-<ts>-<seq>/` 目录（内部函数，O(1) 不清空旧备份）
pub fn move_to_old_folder(source: &Path) -> Result<(), String> {
    if !source.exists() {
        return Ok(());
    }
    let validated = validate_path_inside_app_dirs(source)?;
    let batch_dir = create_update_old_batch_dir()?;
    move_to_batch_dir(&validated, &batch_dir, None)
}

/// 将文件或目录移动到本次更新专属的批次备份目录，避免反复清空 `cache/old`
fn move_to_batch_dir(
    source: &Path,
    batch_dir: &Path,
    target_root: Option<&Path>,
) -> Result<(), String> {
    if !source.exists() {
        return Ok(());
    }

    let mut dest = if let Some(rel) = target_root.and_then(|root| source.strip_prefix(root).ok()) {
        if !rel.as_os_str().is_empty() {
            batch_dir.join(rel)
        } else {
            let file_name = source
                .file_name()
                .ok_or_else(|| format!("无法获取文件名: {}", source.display()))?;
            batch_dir.join(file_name)
        }
    } else {
        let file_name = source
            .file_name()
            .ok_or_else(|| format!("无法获取文件名: {}", source.display()))?;
        batch_dir.join(file_name)
    };

    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("无法创建备份父目录 [{}]: {}", parent.display(), e))?;
    }

    // 如果目标仍然存在，添加 .bak001 等后缀
    if dest.exists() {
        let parent = dest.parent().unwrap_or(batch_dir).to_path_buf();
        let base_name = dest
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| "item".to_string());
        for i in 1..=999 {
            let candidate = parent.join(format!("{}.bak{:03}", base_name, i));
            if !candidate.exists() {
                dest = candidate;
                break;
            }
        }
    }

    std::fs::rename(source, &dest).map_err(|e| {
        format!(
            "无法移动 [{}] -> [{}]: {}",
            source.display(),
            dest.display(),
            e
        )
    })?;

    info!("Moved to old: {} -> {}", source.display(), dest.display());
    Ok(())
}

/// 删除文件或目录（目录递归删除）
fn remove_path(path: &std::path::Path) -> std::io::Result<()> {
    if path.is_dir() {
        std::fs::remove_dir_all(path)
    } else {
        std::fs::remove_file(path)
    }
}

/// 应用增量更新：将 deleted 中的文件移动到本次更新专属的 `cache/old/update-<ts>/` 文件夹，然后复制新文件
/// 即使移动旧文件失败，也会继续复制新文件，确保程序可用
#[tauri::command]
pub async fn apply_incremental_update(
    extract_dir: String,
    target_dir: String,
    deleted_files: Vec<String>,
    deleted_dirs: Option<Vec<String>>,
) -> Result<(), String> {
    info!("apply_incremental_update called");
    info!("extract_dir: {}, target_dir: {}", extract_dir, target_dir);
    info!("deleted_files: {:?}", deleted_files);

    tokio::task::spawn_blocking(move || {
        let target_path = Path::new(&target_dir);
        // Validate all declared paths before mutating the installation, including
        // directories supplied by MirrorChyan's incremental manifest.
        let changes = check_changes_json(extract_dir.clone())?
            .ok_or_else(|| "增量包缺少 changes.json".to_string())?;
        for name in changes
            .added
            .iter()
            .chain(&changes.modified)
            .chain(&changes.deleted)
            .chain(&changes.added_dir)
            .chain(&changes.deleted_dir)
        {
            checked_join(target_path, name)?;
        }
        let removed: Vec<_> = deleted_files
            .into_iter()
            .chain(deleted_dirs.unwrap_or_default())
            .map(|name| checked_join(target_path, &name))
            .collect::<Result<_, _>>()?;
        let batch_dir = create_update_old_batch_dir()?;
        let mut move_errors: Vec<String> = Vec::new();

        // 1. 尝试将 deleted 中列出的文件移动到本次更新批次 old 目录（失败时兜底直接删除）
        for file_path in removed {
            if file_path.exists() {
                if let Err(e) = move_to_batch_dir(&file_path, &batch_dir, Some(target_path)) {
                    warn!("移动旧文件失败（将继续更新）: {}", e);
                    move_errors.push(e);
                    // 兜底：即使无法备份到 old，也要确保 deleted 文件被删除
                    let remove_result = remove_path(&file_path);
                    if let Err(remove_err) = remove_result {
                        warn!(
                            "兜底删除失败（可能残留旧文件）: {} -> {}",
                            file_path.display(),
                            remove_err
                        );
                    } else {
                        info!("已兜底删除 deleted 文件: {}", file_path.display());
                    }
                }
            }
        }

        // Empty added directories may exist only in the manifest.
        for name in &changes.added_dir {
            let path = checked_join(target_path, name)?;
            std::fs::create_dir_all(&path)
                .map_err(|error| format!("无法创建更新目录 {}：{error}", path.display()))?;
        }

        // 2. 复制新包内容到目标目录（覆盖）- 这一步必须执行
        copy_dir_contents(
            &extract_dir,
            &target_dir,
            Some(&["changes.json"]),
            Some(&batch_dir),
            Some(target_path),
        )?;

        if !move_errors.is_empty() {
            info!(
                "apply_incremental_update completed with {} move warnings",
                move_errors.len()
            );
        } else {
            info!("apply_incremental_update success");
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("增量更新任务异常: {}", e))?
}

/// 应用全量更新：将与新包根目录同名的文件夹/文件移动到本次更新专属的 old 目录，然后复制新文件
/// 即使移动旧文件失败，也会继续复制新文件，确保程序可用
#[tauri::command]
pub async fn apply_full_update(extract_dir: String, target_dir: String) -> Result<(), String> {
    info!("apply_full_update called");
    info!("extract_dir: {}, target_dir: {}", extract_dir, target_dir);

    tokio::task::spawn_blocking(move || {
        let extract_path = Path::new(&extract_dir);
        let target_path = Path::new(&target_dir);
        let batch_dir = create_update_old_batch_dir()?;
        let mut move_errors: Vec<String> = Vec::new();

        // 1. 获取解压目录中的根级条目
        let entries: Vec<_> = std::fs::read_dir(extract_path)
            .map_err(|e| format!("无法读取解压目录: {}", e))?
            .filter_map(|e| e.ok())
            .collect();

        // 2. 尝试将目标目录中与新包同名的文件/文件夹移动到本次更新批次 old 目录（失败不阻断）
        for entry in &entries {
            let name = entry.file_name();
            let target_item = target_path.join(&name);

            // 跳过 changes.json
            if name == "changes.json" {
                continue;
            }

            if target_item.exists() {
                if let Err(e) = move_to_batch_dir(&target_item, &batch_dir, Some(target_path)) {
                    warn!("移动旧文件失败（将继续更新）: {}", e);
                    move_errors.push(e);
                    // 兜底：全量更新若无法备份旧目录，直接删除后再复制，避免残留已移除文件
                    if let Err(remove_err) = remove_path(&target_item) {
                        warn!(
                            "全量更新兜底删除失败（可能残留旧文件）: {} -> {}",
                            target_item.display(),
                            remove_err
                        );
                    } else {
                        info!("全量更新已兜底删除旧条目: {}", target_item.display());
                    }
                }
            }
        }

        // 3. 复制新包内容到目标目录 - 这一步必须执行
        copy_dir_contents(
            &extract_dir,
            &target_dir,
            Some(&["changes.json"]),
            Some(&batch_dir),
            Some(target_path),
        )?;

        if !move_errors.is_empty() {
            info!(
                "apply_full_update completed with {} move warnings",
                move_errors.len()
            );
        } else {
            info!("apply_full_update success");
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("全量更新任务异常: {}", e))?
}

/// 复制单个文件，先尝试将目标文件移动到本次更新批次 old 目录再复制
/// 如果移动失败，直接尝试覆盖（确保新文件能被复制）
fn copy_file_with_move_old(
    src: &Path,
    dst: &Path,
    batch_dir: Option<&Path>,
    target_root: Option<&Path>,
) -> Result<(), String> {
    // 如果目标文件存在，先尝试移动到 old 目录
    if dst.exists() {
        let move_res = match batch_dir {
            Some(dir) => move_to_batch_dir(dst, dir, target_root),
            None => move_to_old_folder(dst),
        };
        if let Err(e) = move_res {
            warn!("移动旧文件到 old 目录失败，将直接覆盖: {}", e);
            // 移动失败时，尝试直接删除旧文件以便覆盖
            if let Err(del_err) = std::fs::remove_file(dst) {
                warn!("删除旧文件也失败: {}，尝试直接覆盖", del_err);
            }
        }
    }

    // 复制新文件
    std::fs::copy(src, dst).map_err(|e| {
        format!(
            "无法复制文件 [{}] -> [{}]: {}",
            src.display(),
            dst.display(),
            e
        )
    })?;

    Ok(())
}

/// 递归复制目录内容（不包含根目录本身）
fn copy_dir_contents(
    src: &str,
    dst: &str,
    skip_files: Option<&[&str]>,
    batch_dir: Option<&Path>,
    target_root: Option<&Path>,
) -> Result<(), String> {
    let src_path = Path::new(src);
    let dst_path = Path::new(dst);

    // 确保目标目录存在
    std::fs::create_dir_all(dst_path).map_err(|e| format!("无法创建目录 [{}]: {}", dst, e))?;

    for entry in
        std::fs::read_dir(src_path).map_err(|e| format!("无法读取目录 [{}]: {}", src, e))?
    {
        let entry = entry.map_err(|e| format!("无法读取目录条目: {}", e))?;
        let file_name = entry.file_name();
        let file_name_str = file_name.to_string_lossy();

        // 检查是否需要跳过
        if let Some(skip) = skip_files {
            if skip.iter().any(|s| *s == file_name_str) {
                continue;
            }
        }

        let src_item = entry.path();
        let dst_item = dst_path.join(&file_name);

        if src_item.is_dir() {
            copy_dir_recursive(&src_item, &dst_item, batch_dir, target_root)?;
        } else {
            copy_file_with_move_old(&src_item, &dst_item, batch_dir, target_root)?;
        }
    }

    Ok(())
}

/// 递归复制整个目录
fn copy_dir_recursive(
    src: &Path,
    dst: &Path,
    batch_dir: Option<&Path>,
    target_root: Option<&Path>,
) -> Result<(), String> {
    std::fs::create_dir_all(dst).map_err(|e| format!("无法创建目录 [{}]: {}", dst.display(), e))?;

    for entry in
        std::fs::read_dir(src).map_err(|e| format!("无法读取目录 [{}]: {}", src.display(), e))?
    {
        let entry = entry.map_err(|e| format!("无法读取目录条目: {}", e))?;
        let src_item = entry.path();
        let dst_item = dst.join(entry.file_name());

        if src_item.is_dir() {
            copy_dir_recursive(&src_item, &dst_item, batch_dir, target_root)?;
        } else {
            copy_file_with_move_old(&src_item, &dst_item, batch_dir, target_root)?;
        }
    }

    Ok(())
}

/// 更新完成后清理残留产物：
/// 1. 删除 target_dir/changes.json（增量包标识，更新后无需保留）
/// 2. 删除 cache_dir 下所有 *.downloading 临时文件
#[tauri::command]
pub fn cleanup_update_artifacts(target_dir: String, cache_dir: String) -> Result<(), String> {
    // 删除 target_dir/changes.json
    let changes_path = std::path::Path::new(&target_dir).join("changes.json");
    if changes_path.exists() {
        match std::fs::remove_file(&changes_path) {
            Ok(()) => info!("已删除 changes.json: {}", changes_path.display()),
            Err(e) => warn!("删除 changes.json 失败（忽略）: {}", e),
        }
    }

    // 删除 cache_dir 下所有 *.downloading 文件
    let cache_path = std::path::Path::new(&cache_dir);
    if cache_path.exists() {
        if let Ok(entries) = std::fs::read_dir(cache_path) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_file() {
                    let name = path.file_name().unwrap_or_default().to_string_lossy();
                    if name.ends_with(".downloading") {
                        match std::fs::remove_file(&path) {
                            Ok(()) => info!("已删除临时下载文件: {}", path.display()),
                            Err(e) => warn!("删除临时下载文件失败（忽略）: {}", e),
                        }
                    }
                }
            }
        }
    }

    Ok(())
}

/// 清理临时解压目录（校验目标必须严格位于 `data_dir` / `exe_dir` 内部）
#[tauri::command]
pub async fn cleanup_extract_dir(extract_dir: String) -> Result<(), String> {
    info!("cleanup_extract_dir: {}", extract_dir);

    tokio::task::spawn_blocking(move || {
        let path = Path::new(&extract_dir);
        let validated = validate_path_inside_app_dirs(path)?;
        if validated.exists() {
            std::fs::remove_dir_all(&validated)
                .map_err(|e| format!("无法清理目录 [{}]: {}", extract_dir, e))?;
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("清理目录任务异常: {}", e))?
}

/// 兜底更新：当正常更新失败时，将新文件解压到 v版本号 文件夹
/// 并复制 config 文件夹，让用户可以临时使用新版本
#[tauri::command]
pub async fn fallback_update(
    extract_dir: String,
    target_dir: String,
    new_version: String,
) -> Result<String, String> {
    info!(
        "fallback_update called: extract_dir={}, target_dir={}, new_version={}",
        extract_dir, target_dir, new_version
    );

    tokio::task::spawn_blocking(move || {
        let target_path = Path::new(&target_dir);

        // 清洗版本号至 [A-Za-z0-9._-]，防止通过版本号进行路径穿越
        let safe_version = sanitize_version_token(&new_version);
        let version_folder_name = format!("v{}", safe_version);
        let fallback_dir = target_path.join(&version_folder_name);

        // 如果已存在同名文件夹，加后缀
        let mut final_fallback_dir = fallback_dir;
        let mut suffix = 0;
        while final_fallback_dir.exists() {
            suffix += 1;
            final_fallback_dir = target_path.join(format!("{}-{}", version_folder_name, suffix));
        }

        if !final_fallback_dir.starts_with(target_path) {
            return Err("兜底更新目录路径非法".to_string());
        }

        info!("创建兜底目录: {}", final_fallback_dir.display());

        // 创建兜底目录
        std::fs::create_dir_all(&final_fallback_dir)
            .map_err(|e| format!("无法创建兜底目录: {}", e))?;

        // 复制解压的新文件到兜底目录（新目录中无旧文件，不需要触发 old 迁移）
        let dst_str = final_fallback_dir
            .to_str()
            .ok_or_else(|| "兜底目录路径包含无效 UTF-8 字符".to_string())?;
        copy_dir_contents(&extract_dir, dst_str, Some(&["changes.json"]), None, None)?;

        // 复制 config 文件夹（如果存在）
        let config_src = target_path.join("config");
        if config_src.exists() {
            let config_dst = final_fallback_dir.join("config");
            if let Err(e) = copy_dir_recursive(&config_src, &config_dst, None, None) {
                warn!("复制 config 文件夹失败: {}", e);
            } else {
                info!("已复制 config 文件夹到兜底目录");
            }
        }

        let result_path = dst_str.to_string();
        info!("fallback_update success: {}", result_path);

        Ok(result_path)
    })
    .await
    .map_err(|e| format!("兜底更新任务异常: {}", e))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn sanitize_version_token_strips_unsafe_characters() {
        assert_eq!(sanitize_version_token("v0.1.18"), "0.1.18");
        assert_eq!(sanitize_version_token("V2.7.1-maapetit.16"), "2.7.1-maapetit.16");
        assert_eq!(sanitize_version_token("../../evil"), "evil");
        assert_eq!(sanitize_version_token("..."), "unknown");
    }

    #[test]
    fn validate_path_inside_roots_blocks_root_and_escape() {
        let root = std::env::temp_dir().join(format!("maapetit_update_root_{}", std::process::id()));
        let outside = std::env::temp_dir().join(format!("maapetit_update_out_{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&outside);
        fs::create_dir_all(root.join("cache/extract")).unwrap();
        fs::create_dir_all(&outside).unwrap();

        let canon_root = fs::canonicalize(&root).unwrap();
        assert!(validate_path_inside_roots(
            &root.join("cache/extract"),
            std::slice::from_ref(&canon_root),
        )
        .is_ok());
        assert!(validate_path_inside_roots(&root, std::slice::from_ref(&canon_root)).is_err());
        assert!(validate_path_inside_roots(&outside, &[canon_root]).is_err());

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&outside);
    }
}
