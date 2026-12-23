//! 诊断包来源验证（Attestation）与内存写入锚点（P0 + P1）。
//!
//! 职责收口：
//! - 64 KiB 流式 SHA-256 复制与文件哈希；
//! - 与反馈站服务端完全一致的确定性逐条目指纹（含 `export-manifest.txt`，排除 `attestation.json`）；
//! - 3 秒超时的短码签发请求（失败静默降级，绝不阻塞导出）；
//! - 进程生命周期内的纯内存写入锚点校验（`ok` / `externally_modified` / `unmanaged`），不落盘跨会话文件。

use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

/// 为 `attestation.json` 预留的压缩包预算字节数（4 KiB）。
pub const ATTESTATION_RESERVE_BYTES: u64 = 4 * 1024;
/// 凭证条目名（不参与指纹计算）。
pub const ATTESTATION_FILENAME: &str = "attestation.json";
/// 凭证 JSON 模式版本。
pub const ATTESTATION_SCHEMA_VERSION: u32 = 1;
/// 默认反馈站短码签发接口。
const DEFAULT_ATTEST_ENDPOINT: &str = "https://feedback.maapetit.com/api/v1/attest";
/// 发号请求超时（超时或网络失败静默降级为无凭证导出）。
const ATTEST_TIMEOUT: Duration = Duration::from_secs(3);
/// 流式读取与哈希块大小（64 KiB）。
const HASH_CHUNK_BYTES: usize = 64 * 1024;

/// 写入 `attestation.json` 的载荷。
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct AttestationPayload {
    pub schema: u32,
    pub code: String,
    pub digest: String,
    pub issued_at: String,
    pub client_version: String,
    pub integrity: String,
}

#[derive(Debug, serde::Serialize)]
struct AttestRequest<'a> {
    digest: &'a str,
    client_version: &'a str,
    integrity_state: &'a str,
}

#[derive(Debug, serde::Deserialize)]
struct AttestResponse {
    code: String,
    #[serde(default)]
    issued_at: String,
}

/// 单文件内存写入锚点（仅驻留进程内存，不跨会话落盘）。
#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentAnchor {
    pub filename: String,
    pub bytes: u64,
    pub sha256: String,
}

static RUNTIME_ANCHORS: OnceLock<Mutex<HashMap<String, ContentAnchor>>> = OnceLock::new();

fn anchor_store() -> &'static Mutex<HashMap<String, ContentAnchor>> {
    RUNTIME_ANCHORS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// 归一化归档/锚点文件名：统一 `/` 分隔符并去掉前导 `./` 或 `/`。
pub fn normalize_entry_name(name: &str) -> String {
    let mut s = name.replace('\\', "/");
    loop {
        if let Some(rest) = s.strip_prefix("./") {
            s = rest.to_string();
        } else if let Some(rest) = s.strip_prefix('/') {
            s = rest.to_string();
        } else {
            break;
        }
    }
    s
}

/// 将 32 字节 SHA-256 摘要编码为 64 字符小写十六进制。
fn encode_hex(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

/// 计算内存字节切片的 SHA-256（小写十六进制）。
pub fn sha256_hex(data: &[u8]) -> String {
    let digest = Sha256::digest(data);
    encode_hex(&digest)
}

/// 流式复制 `reader -> writer`（64 KiB 分块），同时计算原始字节流 SHA-256。
pub fn copy_and_hash<R: Read, W: Write>(
    reader: &mut R,
    writer: &mut W,
) -> io::Result<(u64, String)> {
    let mut hasher = Sha256::new();
    let mut buf = [0u8; HASH_CHUNK_BYTES];
    let mut total: u64 = 0;
    loop {
        let n = reader.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        writer.write_all(&buf[..n])?;
        total = total.saturating_add(n as u64);
    }
    Ok((total, encode_hex(&hasher.finalize())))
}

/// 确定性逐条目指纹（与服务端 `feedback/attestation.py` 严格一致）：
/// - 仅计普通文件条目，跳过以 `/` 结尾的目录条目与 `attestation.json`；
/// - 路径统一 `/` 分隔符，按条目名 UTF-8 字节序升序排列；
/// - 逐条写入 `"{name}\n{sha256}\n"` 并取 SHA-256 小写十六进制。
pub fn compute_bundle_digest(entries: &[(String, String)]) -> String {
    let mut filtered: Vec<(String, &str)> = entries
        .iter()
        .filter_map(|(raw_name, sha)| {
            let name = normalize_entry_name(raw_name);
            if name.is_empty() || name.ends_with('/') || name == ATTESTATION_FILENAME {
                return None;
            }
            Some((name, sha.as_str()))
        })
        .collect();

    filtered.sort_by(|a, b| a.0.as_bytes().cmp(b.0.as_bytes()));

    let mut hasher = Sha256::new();
    for (name, sha) in filtered {
        hasher.update(name.as_bytes());
        hasher.update(b"\n");
        hasher.update(sha.as_bytes());
        hasher.update(b"\n");
    }
    encode_hex(&hasher.finalize())
}

/// 记录 Rust 侧写入文件的内存锚点（如 `debug_incidents` 写入的 `incident-*.jsonl`）。
pub fn record_content_anchor(filename: &str, bytes: u64, sha256: String) {
    let key = normalize_entry_name(filename);
    if key.is_empty() {
        return;
    }
    if let Ok(mut guard) = anchor_store().lock() {
        guard.insert(
            key.clone(),
            ContentAnchor {
                filename: key,
                bytes,
                sha256: sha256.to_ascii_lowercase(),
            },
        );
    }
}

/// 清空进程内所有 Rust 写入锚点（如用户清空日志/事件目录时）。
pub fn clear_content_anchors() {
    if let Ok(mut guard) = anchor_store().lock() {
        guard.clear();
    }
}

fn snapshot_runtime_anchors() -> HashMap<String, ContentAnchor> {
    anchor_store()
        .lock()
        .map(|guard| guard.clone())
        .unwrap_or_default()
}

/// 对文件前 `max_bytes` 字节做流式 SHA-256。
/// 返回 `(是否读满 max_bytes, sha256_hex)`，避免导出期间前台继续追加日志导致误报。
fn hash_file_prefix_streaming(path: &Path, max_bytes: u64) -> io::Result<(bool, String)> {
    let mut file = std::fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; HASH_CHUNK_BYTES];
    let mut remaining = max_bytes;
    while remaining > 0 {
        let to_read = (buf.len() as u64).min(remaining) as usize;
        let n = file.read(&mut buf[..to_read])?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        remaining -= n as u64;
    }
    Ok((remaining == 0, encode_hex(&hasher.finalize())))
}

fn is_valid_attest_code(code: &str) -> bool {
    let b = code.as_bytes();
    b.len() == 15
        && &b[..4] == b"MPA-"
        && b[9] == b'-'
        && b[4..9].iter().all(|c| c.is_ascii_hexdigit())
        && b[10..15].iter().all(|c| c.is_ascii_hexdigit())
}

/// 在导出时刻核对本次导出的条目与进程内写入锚点：
/// - 命中锚点且 `(bytes, sha256)` 一致 -> `"ok"`
/// - 命中锚点但不一致（截断/替换/追加）-> `"externally_modified"`
/// - 无锚点（MaaFW 组件日志、截图、配置摘要等）-> `"unmanaged"`
pub fn evaluate_content_anchors(
    entry_names: &[String],
    source_map: &[(String, PathBuf)],
    frontend_anchors: &[ContentAnchor],
) -> Vec<(String, &'static str)> {
    let mut anchors: HashMap<String, ContentAnchor> = snapshot_runtime_anchors();
    for a in frontend_anchors {
        let norm_name = normalize_entry_name(&a.filename);
        let norm_sha = a.sha256.to_ascii_lowercase();
        if !norm_name.is_empty()
            && a.bytes > 0
            && norm_sha.len() == 64
            && norm_sha.bytes().all(|b| b.is_ascii_hexdigit())
        {
            // Rust 进程内锚点优先：前端只补空缺，不能用 WebView 覆盖本机记录。
            anchors.entry(norm_name.clone()).or_insert(ContentAnchor {
                filename: norm_name,
                bytes: a.bytes,
                sha256: norm_sha,
            });
        }
    }

    let check_path = |path: &Path, expected: &ContentAnchor| -> &'static str {
        match hash_file_prefix_streaming(path, expected.bytes) {
            Ok((true, prefix_sha)) => {
                let actual_len = std::fs::metadata(path).map(|meta| meta.len()).ok();
                if actual_len == Some(expected.bytes) && prefix_sha == expected.sha256 {
                    "ok"
                } else {
                    // 前缀一致但文件更长 = 导出前被追加；长度不符同样是改动。
                    "externally_modified"
                }
            }
            Ok(_) => "externally_modified",
            Err(_) => "unmanaged",
        }
    };

    let mut checked = Vec::new();

    for archive_name in entry_names {
        if archive_name.ends_with('/') || archive_name == ATTESTATION_FILENAME {
            continue;
        }
        let lower = archive_name.to_ascii_lowercase();
        let raw_path = source_map
            .iter()
            .find(|(name, _)| name == archive_name)
            .map(|(_, path)| path);
        if !(lower.ends_with(".log") || lower.ends_with(".jsonl")) {
            // 截图、on_error 与配置摘要不是本进程写入的原始字节（或由导出器重新编码），
            // 没有写入锚点可比对，按规格统一标 `unmanaged`。
            checked.push((archive_name.clone(), "unmanaged"));
            continue;
        }
        let status = match raw_path {
            Some(path) => {
                let raw_basename = path.file_name().and_then(|s| s.to_str()).unwrap_or("");
                match anchors.get(raw_basename).or_else(|| anchors.get(archive_name)) {
                    None => "unmanaged",
                    Some(expected) => check_path(path, expected),
                }
            }
            None => "unmanaged",
        };
        checked.push((archive_name.clone(), status));
    }

    checked.sort_by(|a, b| a.0.as_bytes().cmp(b.0.as_bytes()));
    checked
}

/// 将锚点核对结果格式化为 `export-manifest.txt` 的 `[Content Anchors]` 段落。
pub fn format_content_anchors_section(results: &[(String, &str)]) -> String {
    if results.is_empty() {
        return String::new();
    }
    let mut out = String::from("\n[Content Anchors]\n");
    for (name, status) in results {
        out.push_str(&format!("  {}: {}\n", name, status));
    }
    out
}

/// 向反馈站申请一次性短码凭证。
/// 任何网络错误、超时（3s）、非 2xx 响应或解析异常都静默降级为 `None`，绝不影响导出。
static HTTP_CLIENT: OnceLock<Option<reqwest::Client>> = OnceLock::new();

fn shared_http_client() -> Option<&'static reqwest::Client> {
    HTTP_CLIENT
        .get_or_init(|| {
            match reqwest::Client::builder().timeout(ATTEST_TIMEOUT).build() {
                Ok(c) => Some(c),
                Err(err) => {
                    log::debug!("初始化日志验证 HTTP 客户端失败，静默降级: {}", err);
                    None
                }
            }
        })
        .as_ref()
}

fn resolve_attest_endpoint() -> String {
    if let Ok(raw) = std::env::var("MAAPETIT_ATTEST_URL") {
        let trimmed = raw.trim();
        if let Ok(parsed) = reqwest::Url::parse(trimmed) {
            let is_https = parsed.scheme() == "https" && parsed.host_str().is_some();
            let is_loopback_http = parsed.scheme() == "http"
                && matches!(parsed.host_str(), Some("127.0.0.1") | Some("localhost") | Some("[::1]"));
            if is_https || is_loopback_http {
                return parsed.to_string();
            }
        }
    }
    DEFAULT_ATTEST_ENDPOINT.to_string()
}

pub async fn request_attestation(
    digest: &str,
    client_version: &str,
    integrity_state: &str,
) -> Option<AttestationPayload> {
    let endpoint = resolve_attest_endpoint();
    let client = shared_http_client()?;

    let body = AttestRequest {
        digest,
        client_version,
        integrity_state,
    };

    let resp = match client.post(&endpoint).json(&body).send().await {
        Ok(r) => r,
        Err(err) => {
            log::debug!("请求日志验证短码失败，静默降级为离线导出: {}", err);
            return None;
        }
    };

    if !resp.status().is_success() {
        log::debug!(
            "日志验证短码接口返回非成功状态 {}，静默降级",
            resp.status()
        );
        return None;
    }

    let parsed: AttestResponse = match resp.json().await {
        Ok(p) => p,
        Err(err) => {
            log::debug!("解析日志验证短码响应失败，静默降级: {}", err);
            return None;
        }
    };

    let code_upper = parsed.code.trim().to_ascii_uppercase();
    if !is_valid_attest_code(&code_upper) {
        return None;
    }
    if parsed.issued_at.len() > 64 {
        return None;
    }

    Some(AttestationPayload {
        schema: ATTESTATION_SCHEMA_VERSION,
        code: code_upper,
        digest: digest.to_string(),
        issued_at: parsed.issued_at,
        client_version: client_version.to_string(),
        integrity: integrity_state.to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn cross_language_fixed_vectors_match_python_exactly() {
        // Vector 1: normal bundle (export-manifest.txt + logs/client-main.log)
        let v1 = vec![
            (
                "export-manifest.txt".to_string(),
                sha256_hex(b"Exported: 2026-12-23\n\n[Environment]\n  Client: 1.2.3\n"),
            ),
            (
                "logs/client-main.log".to_string(),
                sha256_hex(b"2026-12-23 INFO started\n"),
            ),
        ];
        assert_eq!(
            compute_bundle_digest(&v1),
            "2804da4fba63fd7bf212223b9a78f482b51f7b370f1b210adc7a9d7016146301"
        );

        // Vector 2: Chinese UTF-8 filename + unsorted input + backslash normalization + attestation.json excluded
        let v2 = vec![
            (
                "logs\\日志-主窗口.log".to_string(),
                sha256_hex("你好 MaaPetit\n".as_bytes()),
            ),
            (
                "export-manifest.txt".to_string(),
                sha256_hex(b"Exported: 2026-12-23\n"),
            ),
            ("a.txt".to_string(), sha256_hex(b"alpha")),
            (
                "attestation.json".to_string(),
                sha256_hex(b"{\"schema\":1,\"code\":\"MPA-11111-22222\"}"),
            ),
        ];
        assert_eq!(
            compute_bundle_digest(&v2),
            "73fe7a4d4ff75aa84776a29225598b8add03599ae3b3be51dcc6e33aabf835e2"
        );

        // Vector 3: empty directory entry skipped
        let v3 = vec![
            ("empty-dir/".to_string(), sha256_hex(b"")),
            (
                "export-manifest.txt".to_string(),
                sha256_hex(b"Exported: 2026-12-23\n"),
            ),
            ("nested/file.txt".to_string(), sha256_hex(b"content")),
        ];
        assert_eq!(
            compute_bundle_digest(&v3),
            "78c7cd3dda88819e35e02614436d2c36629f678acb527be92bba2e518f435806"
        );

        // Vector 4 (Negative): modifying only Client version in manifest changes digest
        let v4 = vec![
            (
                "export-manifest.txt".to_string(),
                sha256_hex(b"Exported: 2026-12-23\n\n[Environment]\n  Client: 9.9.9\n"),
            ),
            (
                "logs/client-main.log".to_string(),
                sha256_hex(b"2026-12-23 INFO started\n"),
            ),
        ];
        assert_eq!(
            compute_bundle_digest(&v4),
            "12967ced3cffa11bdfe824280022c502c48f3203d439964f272ea7b8fff251e8"
        );
        assert_ne!(compute_bundle_digest(&v1), compute_bundle_digest(&v4));
    }

    #[test]
    fn copy_and_hash_streams_accurately_across_chunk_boundaries() {
        let payload = vec![b'A'; HASH_CHUNK_BYTES * 2 + 137];
        let mut reader = Cursor::new(&payload);
        let mut out = Vec::new();
        let (written, digest) = copy_and_hash(&mut reader, &mut out).unwrap();
        assert_eq!(written as usize, payload.len());
        assert_eq!(out, payload);
        assert_eq!(digest, sha256_hex(&payload));
    }

    #[test]
    fn evaluate_content_anchors_detects_ok_modified_and_unmanaged() {
        let tmp = std::env::temp_dir().join(format!(
            "maapetit-anchor-test-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();

        let ok_content = b"line1\nline2\n";
        let tampered_content = b"line1\nTAMPERED\n";
        std::fs::write(tmp.join("client-main.log"), ok_content).unwrap();
        std::fs::write(tmp.join("incident-1.jsonl"), tampered_content).unwrap();
        std::fs::write(tmp.join("maafw.log"), b"framework log\n").unwrap();
        std::fs::write(tmp.join("appended.log"), b"line1\nline2\nAPPENDED\n").unwrap();

        let frontend = vec![
            ContentAnchor {
                filename: "client-main.log".to_string(),
                bytes: ok_content.len() as u64,
                sha256: sha256_hex(ok_content),
            },
            ContentAnchor {
                filename: "incident-1.jsonl".to_string(),
                bytes: ok_content.len() as u64,
                sha256: sha256_hex(ok_content),
            },
            ContentAnchor {
                filename: "appended.log".to_string(),
                bytes: ok_content.len() as u64,
                sha256: sha256_hex(ok_content),
            },
        ];

        let source_map = vec![
            ("logs/0.log".to_string(), tmp.join("client-main.log")),
            ("logs/1.jsonl".to_string(), tmp.join("incident-1.jsonl")),
            ("maafw-2.log".to_string(), tmp.join("maafw.log")),
            ("screenshots/0.png".to_string(), tmp.join("screenshot.png")),
            ("logs/2.log".to_string(), tmp.join("appended.log")),
        ];
        let entry_names: Vec<String> = source_map.iter().map(|(name, _)| name.clone()).collect();
        let results = evaluate_content_anchors(&entry_names, &source_map, &frontend);

        assert_eq!(
            results,
            vec![
                ("logs/0.log".to_string(), "ok"),
                ("logs/1.jsonl".to_string(), "externally_modified"),
                ("logs/2.log".to_string(), "externally_modified"),
                ("maafw-2.log".to_string(), "unmanaged"),
                ("screenshots/0.png".to_string(), "unmanaged"),
            ]
        );

        let section = format_content_anchors_section(&results);
        assert!(section.contains("[Content Anchors]"));
        assert!(section.contains("  logs/0.log: ok\n"));
        assert!(section.contains("  logs/1.jsonl: externally_modified\n"));
        assert!(section.contains("  maafw-2.log: unmanaged\n"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn attest_response_deserializes_server_contract_with_or_without_issued_at() {
        let full: AttestResponse = serde_json::from_str(
            r#"{"ok":true,"code":"MPA-12345-ABCDE","issued_at":"2026-12-23T12:00:00Z","expires_at":"2026-12-24T12:00:00Z"}"#,
        )
        .unwrap();
        assert_eq!(full.code, "MPA-12345-ABCDE");
        assert_eq!(full.issued_at, "2026-12-23T12:00:00Z");

        let minimal: AttestResponse = serde_json::from_str(
            r#"{"ok":true,"code":"MPA-12345-ABCDE","expires_at":"2026-12-24T12:00:00Z"}"#,
        )
        .unwrap();
        assert_eq!(minimal.code, "MPA-12345-ABCDE");
        assert_eq!(minimal.issued_at, "");
    }
}
