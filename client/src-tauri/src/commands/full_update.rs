//! Stage a complete update before replacing installed entries.
use std::ffi::OsString;
use std::fs;
use std::io;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

const TRANSACTION_DIR: &str = ".maapetit-full-update";

fn copy_entry(source: &Path, destination: &Path) -> io::Result<()> {
    let file_type = fs::symlink_metadata(source)?.file_type();
    if file_type.is_file() {
        fs::copy(source, destination)?;
    } else if file_type.is_dir() {
        fs::create_dir(destination)?;
        for entry in fs::read_dir(source)? {
            let entry = entry?;
            copy_entry(&entry.path(), &destination.join(entry.file_name()))?;
        }
    } else {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "更新包包含特殊文件",
        ));
    }
    Ok(())
}

fn stage(
    source: &Path,
    staged: &Path,
    mut copy: impl FnMut(&Path, &Path) -> io::Result<()>,
) -> io::Result<Vec<OsString>> {
    fs::create_dir(staged)?;
    let mut names = Vec::new();
    for entry in fs::read_dir(source)? {
        let name = entry?.file_name();
        // 运行产生的本地数据留在原处。
        let normalized = name.to_string_lossy().to_ascii_lowercase();
        if matches!(
            normalized.as_str(),
            "changes.json" | "config" | "cache" | "debug"
        ) || normalized.starts_with(TRANSACTION_DIR)
        {
            continue;
        }
        names.push(name);
    }
    names.sort();
    if names.is_empty() {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "完整更新包为空"));
    }
    for name in &names {
        copy(&source.join(name), &staged.join(name))?;
    }
    Ok(names)
}

struct Replacement<'a> {
    name: &'a OsString,
    backed_up: bool,
    installed: bool,
}

fn publish(
    names: &[OsString],
    staged: &Path,
    backup: &Path,
    target: &Path,
    mut install: impl FnMut(&Path, &Path) -> io::Result<()>,
) -> Result<(), (io::Error, Vec<String>)> {
    let mut replacements = Vec::new();
    let result = (|| {
        fs::create_dir(backup)?;
        for name in names {
            let installed = target.join(name);
            let backed_up = match fs::symlink_metadata(&installed) {
                Ok(_) => {
                    fs::rename(&installed, backup.join(name))?;
                    true
                }
                Err(error) if error.kind() == io::ErrorKind::NotFound => false,
                Err(error) => return Err(error),
            };
            replacements.push(Replacement {
                name,
                backed_up,
                installed: false,
            });
            install(&staged.join(name), &installed)?;
            replacements.last_mut().unwrap().installed = true;
        }
        Ok(())
    })();

    result.map_err(|error| {
        let mut failures = Vec::new();
        for replacement in replacements.into_iter().rev() {
            let name = replacement.name;
            let installed = target.join(name);
            let restored = (|| {
                if replacement.installed {
                    fs::rename(&installed, staged.join(name))?;
                }
                if replacement.backed_up {
                    fs::rename(backup.join(name), &installed)?;
                }
                Ok::<(), io::Error>(())
            })();
            if let Err(failure) = restored {
                failures.push(format!("{}：{failure}", name.to_string_lossy()));
            }
        }
        (error, failures)
    })
}

pub(crate) fn apply(source: &Path, target: &Path) -> Result<Option<String>, String> {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| error.to_string())?
        .as_nanos();
    let lock = target.join(TRANSACTION_DIR);
    fs::create_dir(&lock)
        .map_err(|error| format!("无法锁定完整更新目录 {}：{error}", lock.display()))?;
    let transaction = target.join(format!("{TRANSACTION_DIR}-{}-{stamp}", std::process::id()));
    if let Err(error) = fs::create_dir(&transaction) {
        let _ = fs::remove_dir(&lock);
        return Err(format!(
            "无法创建完整更新暂存目录 {}：{error}",
            transaction.display()
        ));
    }
    let staged = transaction.join("new");
    let backup = transaction.join("old");
    let result = stage(source, &staged, copy_entry)
        .map_err(|error| (error, Vec::new()))
        .and_then(|names| {
            publish(&names, &staged, &backup, target, |from, to| {
                fs::rename(from, to)
            })
        });

    if let Err((error, failures)) = &result {
        if !failures.is_empty() {
            return Err(format!(
                "完整更新失败：{error}。恢复失败：{}。备份保留在 {}",
                failures.join("；"),
                backup.display(),
            ));
        }
    }
    let warnings: Vec<_> = [
        (fs::remove_dir_all(&transaction), &transaction),
        (fs::remove_dir(&lock), &lock),
    ]
    .into_iter()
    .filter_map(|(result, path)| {
        result
            .err()
            .map(|error| format!("无法清理 {}：{error}", path.display()))
    })
    .collect();
    let cleanup = (!warnings.is_empty()).then(|| warnings.join("；"));
    match result {
        Ok(()) => Ok(cleanup),
        Err((error, _)) => Err(format!(
            "完整更新失败，原安装已保留：{error}{}",
            cleanup
                .map(|warning| format!("；{warning}"))
                .unwrap_or_default(),
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fixture {
        root: std::path::PathBuf,
        source: std::path::PathBuf,
        target: std::path::PathBuf,
    }

    impl Fixture {
        fn new(label: &str) -> Self {
            let root = std::env::temp_dir().join(format!(
                "maapetit-full-update-{}-{label}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos(),
            ));
            let source = root.join("source");
            let target = root.join("target");
            fs::create_dir_all(&source).unwrap();
            fs::create_dir_all(target.join("config")).unwrap();
            fs::write(source.join("a.exe"), b"new a").unwrap();
            fs::write(source.join("b.json"), b"new b").unwrap();
            fs::write(target.join("a.exe"), b"old a").unwrap();
            fs::write(target.join("b.json"), b"old b").unwrap();
            fs::write(target.join("config/user.json"), b"user").unwrap();
            Self {
                root,
                source,
                target,
            }
        }

        fn assert_preserved(&self) {
            assert_eq!(fs::read(self.target.join("a.exe")).unwrap(), b"old a");
            assert_eq!(fs::read(self.target.join("b.json")).unwrap(), b"old b");
            assert_eq!(
                fs::read(self.target.join("config/user.json")).unwrap(),
                b"user"
            );
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    #[test]
    fn failed_second_copy_keeps_installation() {
        let fixture = Fixture::new("copy");
        let staged = fixture.root.join("new");
        let mut count = 0;
        let result = stage(&fixture.source, &staged, |source, destination| {
            count += 1;
            if count == 2 {
                return Err(io::Error::other("simulated copy failure"));
            }
            copy_entry(source, destination)
        });
        assert!(result.is_err());
        assert!(staged.join("a.exe").exists());
        fixture.assert_preserved();
    }

    #[test]
    fn failed_second_replacement_restores_installation() {
        let fixture = Fixture::new("publish");
        let staged = fixture.root.join("new");
        let backup = fixture.root.join("old");
        let names = stage(&fixture.source, &staged, copy_entry).unwrap();
        let mut count = 0;
        let result = publish(&names, &staged, &backup, &fixture.target, |from, to| {
            count += 1;
            if count == 2 {
                return Err(io::Error::other("simulated installation failure"));
            }
            fs::rename(from, to)
        });
        assert!(result.unwrap_err().1.is_empty());
        fixture.assert_preserved();
    }

    #[test]
    fn a_second_update_cannot_enter_the_installation() {
        let fixture = Fixture::new("locked");
        fs::create_dir(fixture.target.join(TRANSACTION_DIR)).unwrap();
        assert!(apply(&fixture.source, &fixture.target).is_err());
        fixture.assert_preserved();
    }

    #[test]
    fn successful_update_replaces_files_and_preserves_config() {
        let fixture = Fixture::new("success");
        fs::create_dir(fixture.source.join("config")).unwrap();
        fs::write(fixture.source.join("config/user.json"), b"replacement").unwrap();
        assert_eq!(apply(&fixture.source, &fixture.target).unwrap(), None);
        assert_eq!(fs::read(fixture.target.join("a.exe")).unwrap(), b"new a");
        assert_eq!(fs::read(fixture.target.join("b.json")).unwrap(), b"new b");
        assert_eq!(
            fs::read(fixture.target.join("config/user.json")).unwrap(),
            b"user"
        );
        assert!(!fixture.target.join(TRANSACTION_DIR).exists());
    }
}
