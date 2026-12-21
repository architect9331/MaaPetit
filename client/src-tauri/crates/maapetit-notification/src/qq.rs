use super::submission::{
    before_deadline, delivery_client, request_deadline, send_request, Deadline, Failure, Progress,
};
use super::{
    report_reqwest_error, DeliveryCode, NotificationOperation, RequestStage, QQ_USER_AGENT,
};
use serde::Deserialize;
use std::{
    sync::{
        atomic::{AtomicU64, Ordering},
        LazyLock, Mutex,
    },
    time::{Duration, Instant},
};

pub(super) struct Qq {
    pub app_id: String,
    pub app_secret: String,
    pub user_openid: String,
    pub markdown: Option<String>,
}

const QQ_TOKEN_URL: &str = "https://bots.qq.com/app/getAppAccessToken";
const QQ_API_BASE_URL: &str = "https://api.sgroup.qq.com";
pub(super) const QQ_TEXT_CHUNK_LIMIT: usize = 3800;
static QQ_MSG_SEQ: AtomicU64 = AtomicU64::new(0);
use std::sync::Arc;

struct CachedToken {
    key: [u8; 32],
    token: Arc<str>,
    expires_at: Instant,
}

static QQ_TOKEN_CACHE: LazyLock<Mutex<Option<CachedToken>>> =
    LazyLock::new(|| Mutex::new(None));

#[cfg(test)]
pub(super) fn has_cached_token() -> bool {
    QQ_TOKEN_CACHE.lock().unwrap().is_some()
}

fn next_qq_msg_seq() -> u64 {
    (QQ_MSG_SEQ.fetch_add(1, Ordering::SeqCst) % 0xFFFF_FFFF) + 1
}

/// 换取并缓存 access_token（按 expires_in 缓存，提前 60 秒失效）。
pub(super) async fn qq_access_token(
    client: &reqwest::Client,
    token_url: &str,
    app_id: &str,
    app_secret: &str,
    manual: bool,
) -> Result<Arc<str>, String> {
    use sha2::{Digest, Sha256};
    let mut hash = Sha256::new();
    for part in [token_url, app_id, app_secret] {
        hash.update(part.len().to_be_bytes());
        hash.update(part.as_bytes());
    }
    let key: [u8; 32] = hash.finalize().into();
    if !manual {
        if let Ok(cache) = QQ_TOKEN_CACHE.lock() {
            if let Some(entry) = cache.as_ref().filter(|entry| {
                entry.key == key && entry.expires_at > Instant::now() + Duration::from_secs(60)
            }) {
                return Ok(entry.token.clone());
            }
        }
    }
    let response = client
        .post(token_url)
        .header("User-Agent", QQ_USER_AGENT)
        .json(&serde_json::json!({ "appId": app_id, "clientSecret": app_secret }))
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|error| {
            report_reqwest_error(
                NotificationOperation::QqToken,
                RequestStage::RequestSend,
                &error,
                error.status().map(|status| status.as_u16()),
            )
        })?;
    let status = response.status().as_u16();
    let value: serde_json::Value = response.json().await.map_err(|error| {
        report_reqwest_error(
            NotificationOperation::QqToken,
            RequestStage::ResponseRead,
            &error,
            Some(status),
        )
    })?;
    if let Some(token) = value
        .get("access_token")
        .and_then(|v| v.as_str())
        .filter(|t| !t.is_empty())
    {
        let expires_in = value
            .get("expires_in")
            .and_then(|v| v.as_u64().or_else(|| v.as_str()?.parse().ok()))
            .unwrap_or(7200);
        let token: Arc<str> = token.into();
        if !manual {
            if let Ok(mut cache) = QQ_TOKEN_CACHE.lock() {
                *cache = Some(CachedToken {
                    key,
                    token: token.clone(),
                    expires_at: Instant::now()
                        .checked_add(Duration::from_secs(expires_in))
                        .unwrap_or_else(Instant::now),
                });
            }
        }
        return Ok(token);
    }
    Err("QQ 官方机器人获取 access_token 失败".into())
}

pub(super) fn chunk_text(text: &str, limit: usize) -> Vec<String> {
    let chars: Vec<char> = text.chars().collect();
    if chars.len() <= limit {
        return vec![text.to_string()];
    }
    let mut chunks = Vec::new();
    let mut start = 0;
    while start < chars.len() {
        let mut end = (start + limit).min(chars.len());
        if end < chars.len() {
            if let Some(pos) = chars[start..end].iter().rposition(|&c| c == '\n') {
                if pos > limit / 2 {
                    end = start + pos + 1;
                }
            }
        }
        chunks.push(chars[start..end].iter().collect());
        start = end;
    }
    chunks
}

#[derive(Clone, Copy)]
pub(super) struct QqService<'a> {
    pub(super) token_url: &'a str,
    pub(super) api_url: &'a str,
}

pub(super) const QQ_SERVICE: QqService<'static> = QqService {
    token_url: QQ_TOKEN_URL,
    api_url: QQ_API_BASE_URL,
};

#[derive(Debug, PartialEq, Eq)]
pub(super) enum ReceiptDecision {
    Accepted,
    Auth(Option<i64>),
    Rejected(Option<i64>),
    Unknown(&'static str),
}

pub(super) fn classify_response(status: reqwest::StatusCode, body: &[u8]) -> ReceiptDecision {
    let receipt = QqReceipt::parse(body);
    decision(status, receipt.as_ref())
}

fn decision(
    status: reqwest::StatusCode,
    receipt: Option<&QqReceipt>,
) -> ReceiptDecision {
    let code = receipt.and_then(QqReceipt::rejection_code);
    let has_message_id = receipt.is_some_and(QqReceipt::has_message_id);
    let rejects_token = receipt.is_some_and(QqReceipt::rejects_token);
    if has_message_id {
        if status.is_success() && receipt.is_some_and(QqReceipt::confirms_acceptance) {
            return ReceiptDecision::Accepted;
        }
        // An id means the request may have been accepted. Never refresh the
        // token or send a fallback after an ambiguous receipt with an id.
        return ReceiptDecision::Unknown("回执未确认受理");
    }
    if matches!(status.as_u16(), 408 | 429 | 500..=599) {
        return ReceiptDecision::Unknown("服务端返回错误");
    }
    if rejects_token && code.is_none() {
        return ReceiptDecision::Unknown("回执未确认受理");
    }
    if rejects_token || status == reqwest::StatusCode::UNAUTHORIZED {
        return ReceiptDecision::Auth(code);
    }
    if status.is_success() {
        if receipt.is_some() && code.is_some() {
            return ReceiptDecision::Rejected(code);
        }
        return ReceiptDecision::Unknown("回执未确认受理");
    }
    if status.is_client_error() {
        return ReceiptDecision::Rejected(code);
    }
    ReceiptDecision::Unknown("服务端返回错误")
}

// Named fields reject duplicate receipt keys. Missing error codes are equivalent to zero,
// while an explicitly supplied null or other malformed value leaves delivery unconfirmed.
#[derive(Deserialize)]
struct QqReceipt {
    id: Option<serde_json::Value>,
    timestamp: Option<serde_json::Value>,
    #[serde(default = "zero_qq_code")]
    code: serde_json::Value,
    #[serde(default = "zero_qq_code")]
    retcode: serde_json::Value,
    #[serde(default = "zero_qq_code")]
    errcode: serde_json::Value,
    #[serde(default = "zero_qq_code")]
    errno: serde_json::Value,
}

fn zero_qq_code() -> serde_json::Value {
    0.into()
}

impl QqReceipt {
    pub(super) fn parse(body: &[u8]) -> Option<Self> {
        std::str::from_utf8(body).ok()
            .filter(|text| text.trim_start().starts_with('{'))
            .and_then(|text| serde_json::from_str(text).ok())
    }

    fn codes(&self) -> [&serde_json::Value; 4] {
        [&self.code, &self.retcode, &self.errcode, &self.errno]
    }

    pub(super) fn confirms_acceptance(&self) -> bool {
        self.has_message_id()
            && self.timestamp.as_ref().is_some_and(|time| {
                time.is_i64() || time.as_str().is_some_and(|time| !time.trim().is_empty())
            })
            && self
                .codes()
                .iter()
                .all(|code| code.as_i64() == Some(0) || code.as_str() == Some("0"))
    }

    pub(super) fn has_message_id(&self) -> bool {
        self.id
            .as_ref()
            .and_then(serde_json::Value::as_str)
            .is_some_and(|id| !id.trim().is_empty())
    }

    pub(super) fn rejection_code(&self) -> Option<i64> {
        let code = self
            .codes()
            .into_iter()
            .filter_map(parse_qq_receipt_code)
            .find(|code| *code != 0)?;
        (!self.has_message_id()
            && self.codes().into_iter().all(|value| {
                parse_qq_receipt_code(value).is_some_and(|value| value == 0 || value == code)
            }))
        .then_some(code)
    }

    pub(super) fn rejects_token(&self) -> bool {
        self.codes().into_iter().any(|code| {
            matches!(
                parse_qq_receipt_code(code),
                Some(401 | 401001 | 11200 | 11201)
            )
        })
    }
}

fn parse_qq_receipt_code(value: &serde_json::Value) -> Option<i64> {
    value.as_i64().or_else(|| value.as_str()?.parse().ok())
}

/// Evict only the rejected issuance, even if QQ reuses the same token bytes.
pub fn qq_bot_invalidate_token(token: &Arc<str>) {
    if let Ok(mut cache) = QQ_TOKEN_CACHE.lock() {
        if cache.as_ref().is_some_and(|entry| Arc::ptr_eq(&entry.token, token)) {
            *cache = None;
        }
    }
}

/// Shared QQ Bot access token lookup for notification delivery and the command gateway.
/// Uses the same cache and expiry handling as automatic notifications.
pub async fn qq_bot_access_token(app_id: &str, app_secret: &str) -> Result<Arc<str>, String> {
    let client = reqwest::Client::builder()
        .retry(reqwest::retry::never())
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .user_agent(QQ_USER_AGENT)
        .build()
        .map_err(|_| "无法初始化 QQ 请求客户端".to_string())?;
    qq_access_token(&client, QQ_TOKEN_URL, app_id, app_secret, false).await
}

/// Split a QQ text reply with the same limits used by automatic notifications.
pub fn qq_bot_text_chunks(content: &str) -> Vec<String> {
    let chunks = chunk_text(content, QQ_TEXT_CHUNK_LIMIT - 16);
    let total = chunks.len();
    chunks
        .into_iter()
        .enumerate()
        .map(|(index, chunk)| {
            if total > 1 {
                format!("[{}/{}]\n{chunk}", index + 1, total)
            } else {
                chunk
            }
        })
        .collect()
}

/// Split a QQ Markdown reply with the same limits used by automatic notifications.
pub fn qq_bot_markdown_chunks(content: &str) -> Result<Vec<String>, String> {
    markdown_chunks(content).map_err(|_| "QQ Markdown 内容为空或单行过长".to_string())
}

// Local UTF-16 budget, independent of the plain text limit. Keep complete
// lines together so inline formatting and escape sequences never span requests.
pub(super) const QQ_MARKDOWN_LIMIT: usize = 1800;

pub(super) fn markdown_chunks(body: &str) -> Result<Vec<String>, Failure> {
    let mut chunks = split_markdown_lines(body, QQ_MARKDOWN_LIMIT)?;
    if chunks.len() == 1 {
        return Ok(chunks);
    }

    // Reserve the longest prefix before sending anything. Repacking can
    // increase the total across a digit boundary (e.g. 9 -> 10).
    let prefix = |index, total| format!("（{index}/{total}）  \n");
    loop {
        let total = chunks.len();
        let reserved = prefix(total, total).encode_utf16().count();
        chunks = split_markdown_lines(body, QQ_MARKDOWN_LIMIT - reserved)?;
        let total = chunks.len();
        if prefix(total, total).encode_utf16().count() <= reserved {
            for (index, chunk) in chunks.iter_mut().enumerate() {
                chunk.insert_str(0, &prefix(index + 1, total));
            }
            return Ok(chunks);
        }
    }
}

pub(super) fn split_markdown_lines(body: &str, budget: usize) -> Result<Vec<String>, Failure> {
    let mut chunks = Vec::new();
    let mut chunk = String::new();
    let mut used = 0;
    let mut paragraph = false;
    for line in body.lines() {
        if line.is_empty() {
            paragraph = true;
            continue;
        }
        let size = line.encode_utf16().count();
        if size > budget {
            return Err((DeliveryCode::InvalidConfig, "QQ Markdown 单行过长".into()));
        }
        // Keep a paragraph break only when both lines fit in this message.
        let separator = if paragraph { "\n\n" } else { "  \n" };
        if !chunk.is_empty() {
            if used + separator.len() + size > budget {
                chunks.push(std::mem::take(&mut chunk));
                used = 0;
            } else {
                chunk.push_str(separator);
                used += separator.len();
            }
        }
        chunk.push_str(line);
        used += size;
        paragraph = false;
    }
    if chunk.is_empty() {
        return Err((DeliveryCode::InvalidConfig, "QQ Markdown 内容为空".into()));
    }
    chunks.push(chunk);
    Ok(chunks)
}

pub(super) fn qq_payload(markdown: bool, text: String) -> serde_json::Value {
    let seq = next_qq_msg_seq();
    if markdown {
        serde_json::json!({"markdown": {"content": text}, "msg_type": 2, "msg_seq": seq})
    } else {
        serde_json::json!({"content": text, "msg_type": 0, "msg_seq": seq})
    }
}

pub(super) async fn send_qq_bot(
    config: &Qq,
    title: &str,
    content: &str,
    deadline: Deadline,
    progress: &Progress,
    manual: bool,
    service: QqService<'_>,
) -> Result<(), Failure> {
    let app_id = config.app_id.trim();
    let secret = config.app_secret.trim();
    let openid = config.user_openid.trim();
    if app_id.is_empty() || secret.is_empty() || openid.is_empty() {
        return Err((
            DeliveryCode::InvalidConfig,
            "QQ 机器人尚未绑定，请先扫码绑定".into(),
        ));
    }
    let client = delivery_client(progress, NotificationOperation::QqSend)?;
    let markdown = config.markdown.is_some();
    let chunks = if markdown {
        markdown_chunks(config.markdown.as_deref().unwrap_or_default())?
    } else {
        chunk_text(&format!("{title}\n{content}"), QQ_TEXT_CHUNK_LIMIT - 16)
    };
    let total = chunks.len();
    let url = format!(
        "{}/v2/users/{}/messages",
        service.api_url,
        urlencoding::encode(openid)
    );
    for (offset, chunk) in chunks.into_iter().enumerate() {
        let index = offset + 1;
        progress
            .lock()
            .unwrap()
            .prepare_token(index, total, deadline)?;
        let token = before_deadline(
            request_deadline(deadline),
            qq_access_token(&client, service.token_url, app_id, secret, manual),
        )
        .await?
        .map_err(|_| {
            (
                DeliveryCode::TokenFailed,
                "无法获取 QQ 令牌，请检查绑定和网络".into(),
            )
        })?;
        let text = if !markdown && total > 1 {
            format!("[{index}/{total}]\n{chunk}")
        } else {
            chunk
        };
        let request = client
            .post(&url)
            .header("Authorization", format!("QQBot {token}"))
            .header("X-Union-Appid", app_id)
            .header("User-Agent", QQ_USER_AGENT)
            .json(&qq_payload(markdown, text))
            .build()
            .map_err(|_| (DeliveryCode::InvalidConfig, "QQ 请求配置无效".into()))?;
        progress.lock().unwrap().connecting();
        let request_end = request_deadline(deadline);
        let response = send_request(
            NotificationOperation::QqSend,
            &client,
            request,
            request_end,
            progress,
        )
        .await?;
        let status = response.status();
        if matches!(
            status,
            reqwest::StatusCode::UNAUTHORIZED | reqwest::StatusCode::FORBIDDEN
        ) {
            qq_bot_invalidate_token(&token);
        }
        let body = before_deadline(request_end, response.bytes())
            .await?
            .map_err(|error| {
                report_reqwest_error(
                    NotificationOperation::QqSend,
                    RequestStage::ResponseRead,
                    &error,
                    Some(status.as_u16()),
                );
                (DeliveryCode::ResponseReadFailed, "无法读取 QQ 响应".into())
            })?;
        let receipt = QqReceipt::parse(&body);
        if receipt.as_ref().is_some_and(QqReceipt::rejects_token) {
            qq_bot_invalidate_token(&token);
        }
        let decision = decision(status, receipt.as_ref());
        if decision != ReceiptDecision::Accepted {
            if status.is_success() || status.is_client_error() {
                let rejection = match decision {
                    ReceiptDecision::Rejected(Some(40054004)) => Some("QQ 拒收通知，请先在 QQ 中添加机器人为好友。"),
                    ReceiptDecision::Auth(Some(401 | 401001 | 11200 | 11201)) => {
                        Some("QQ 拒收通知，机器人令牌无效。若再次失败，请检查扫码绑定。")
                    }
                    _ => None,
                };
                if let Some(detail) = rejection {
                    return Err((DeliveryCode::QqRejected, detail.into()));
                }
            }
            return Err((
                DeliveryCode::QqResponseUnconfirmed,
                "未能确认 QQ 已受理".into(),
            ));
        }
        progress.lock().unwrap().accept();
    }
    Ok(())
}
