//! Minimal QQ Bot API helpers for the inbound command gateway.
//!
//! These are separate from the notification delivery path: the gateway needs a
//! token, the WebSocket gateway URL, and the ability to send a direct reply to a
//! C2C conversation (text or markdown + optional keyboard buttons).

use std::time::Duration;

const QQ_API_BASE: &str = "https://api.sgroup.qq.com";
const QQ_TOKEN_URL: &str = "https://bots.qq.com/app/getAppAccessToken";
const QQ_USER_AGENT: &str = "MaaPetit QQ Official Bot";

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .user_agent(QQ_USER_AGENT)
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败：{e}"))
}

/// Exchange appId + appSecret for an access token (valid ~2 hours).
pub async fn qq_access_token(app_id: &str, app_secret: &str) -> Result<String, String> {
    let response = client()?
        .post(QQ_TOKEN_URL)
        .json(&serde_json::json!({ "appId": app_id, "clientSecret": app_secret }))
        .send()
        .await
        .map_err(|e| format!("获取 QQ access_token 失败：{e}"))?;
    let status = response.status();
    let value: serde_json::Value = response
        .json()
        .await
        .map_err(|e| format!("解析 QQ token 响应失败：{e}"))?;
    if let Some(token) = value
        .get("access_token")
        .and_then(|v| v.as_str())
        .filter(|t| !t.is_empty())
    {
        return Ok(token.to_string());
    }
    let message = value
        .get("message")
        .and_then(|v| v.as_str())
        .unwrap_or("unknown error");
    Err(format!("获取 QQ access_token 失败（HTTP {status}）：{message}"))
}

/// Resolve the WebSocket gateway URL for the bot.
pub async fn qq_gateway_url(token: &str) -> Result<String, String> {
    let response = client()?
        .get(format!("{QQ_API_BASE}/gateway"))
        .header("Authorization", format!("QQBot {token}"))
        .send()
        .await
        .map_err(|e| format!("获取 QQ 网关地址失败：{e}"))?;
    let status = response.status();
    let value: serde_json::Value = response
        .json()
        .await
        .map_err(|e| format!("解析 QQ 网关响应失败：{e}"))?;
    value
        .get("url")
        .and_then(|v| v.as_str())
        .filter(|u| !u.is_empty())
        .map(str::to_string)
        .ok_or_else(|| format!("获取 QQ 网关地址失败（HTTP {status}）"))
}

/// Send a C2C reply. When `markdown` is `Some`, sends msg_type=2 with optional
/// `keyboard_rows` (array of `{ buttons: [...] }` objects) mounted below it.
pub async fn qq_send_reply(
    token: &str,
    openid: &str,
    msg_id: Option<&str>,
    seq: u64,
    content: &str,
    markdown: Option<&str>,
    keyboard_rows: Option<serde_json::Value>,
) -> Result<(), String> {
    let mut payload = serde_json::json!({
        "msg_seq": seq,
        "msg_type": if markdown.is_some() { 2 } else { 0 },
    });
    if let Some(id) = msg_id.filter(|s| !s.is_empty()) {
        payload["msg_id"] = serde_json::Value::String(id.to_string());
    }
    if let Some(md) = markdown {
        payload["markdown"] = serde_json::json!({ "content": md.chars().take(1900).collect::<String>() });
        if let Some(rows) = keyboard_rows {
            payload["keyboard"] = serde_json::json!({ "content": { "rows": rows } });
        }
    } else {
        payload["content"] = serde_json::Value::String(content.chars().take(1900).collect());
    }
    let response = client()?
        .post(format!("{QQ_API_BASE}/v2/users/{openid}/messages"))
        .header("Authorization", format!("QQBot {token}"))
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("发送 QQ 消息失败：{e}"))?;
    let status = response.status();
    let body = response.text().await.unwrap_or_default();
    if status.is_success() {
        // QQ errors can also come back as HTTP 200 with a non-zero code.
        if let Ok(value) = serde_json::from_str::<serde_json::Value>(&body) {
            let code = value.get("code").and_then(|v| v.as_i64()).unwrap_or(0);
            if code != 0 && value.get("id").is_none() {
                return Err(format!("QQ API 拒绝（{code}）"));
            }
        }
        return Ok(());
    }
    Err(format!("发送 QQ 消息失败（HTTP {}）：{}", status.as_u16(), body.chars().take(160).collect::<String>()))
}
