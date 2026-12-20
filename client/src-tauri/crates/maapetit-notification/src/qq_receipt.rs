use super::qq::QqReceipt;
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

pub(super) fn decision(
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
