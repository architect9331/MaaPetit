use serde::Deserialize;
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
    fn codes(&self) -> [&serde_json::Value; 4] {
        [&self.code, &self.retcode, &self.errcode, &self.errno]
    }

    fn confirms_acceptance(&self) -> bool {
        self.has_message_id()
            && self.timestamp.as_ref().is_some_and(|time| {
                time.is_i64() || time.as_str().is_some_and(|time| !time.trim().is_empty())
            })
            && self
                .codes()
                .iter()
                .all(|code| code.as_i64() == Some(0) || code.as_str() == Some("0"))
    }

    fn has_message_id(&self) -> bool {
        self.id
            .as_ref()
            .and_then(serde_json::Value::as_str)
            .is_some_and(|id| !id.trim().is_empty())
    }

    fn rejection_code(&self) -> Option<i64> {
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

    fn rejects_token(&self) -> bool {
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

#[derive(Debug, PartialEq, Eq)]
pub(super) enum ReceiptDecision {
    Accepted,
    Auth(Option<i64>),
    Rejected(Option<i64>),
    Unknown(&'static str),
}

pub(super) fn classify_response(status: reqwest::StatusCode, body: &[u8]) -> ReceiptDecision {
    Evidence::parse(body).decision(status)
}

pub(super) struct Evidence(Option<QqReceipt>);

impl Evidence {
    pub(super) fn parse(body: &[u8]) -> Evidence {
        let receipt = std::str::from_utf8(body)
            .ok()
            .filter(|text| text.trim_start().starts_with('{'))
            .and_then(|text| serde_json::from_str(text).ok());
        Evidence(receipt)
    }

    pub(super) fn rejects_token(&self) -> bool {
        self.0.as_ref().is_some_and(QqReceipt::rejects_token)
    }
    pub(super) fn decision(&self, status: reqwest::StatusCode) -> ReceiptDecision {
        let receipt = &self.0;
        let code = receipt.as_ref().and_then(QqReceipt::rejection_code);
        let has_message_id = receipt.as_ref().is_some_and(QqReceipt::has_message_id);
        let rejects_token = self.rejects_token();
        if has_message_id {
            if status.is_success() && receipt.as_ref().is_some_and(QqReceipt::confirms_acceptance) {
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
}
