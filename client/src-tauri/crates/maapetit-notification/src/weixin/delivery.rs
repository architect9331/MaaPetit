use crate::submission::{
    before_deadline, interrupted, request_deadline, submit, Deadline, Failure, Progress,
};
use crate::{weixin, DeliveryCode, DeliveryPhase};

pub(crate) async fn deliver(
    id: &str,
    title: &str,
    content: &str,
    manual: bool,
    deadline: Deadline,
    progress: &Progress,
) -> Result<(), Failure> {
    if weixin::too_long(title.chars().chain(['\n']).chain(content.chars())) {
        return Err((DeliveryCode::WeixinTooLong, weixin::TOO_LONG.into()));
    }
    let text = format!("{title}\n{content}");
    let prepared = before_deadline(
        request_deadline(deadline),
        weixin::prepare(id.to_owned(), text, manual),
    )
    .await?;
    let (request, consent) = prepared.map_err(|error| match error {
        weixin::CONSENT_EXPIRED => interrupted(),
        weixin::CHANGED => (DeliveryCode::WeixinChanged, error.into()),
        _ => (DeliveryCode::InvalidConfig, error.into()),
    })?;
    let end = request_deadline(deadline);
    progress
        .lock()
        .unwrap()
        .prepare(1, 1, DeliveryPhase::Connect);
    let mut submitted = false;
    let outcome = submit(
        progress,
        end,
        || consent.is_none_or(|grant| grant.strong_count() > 0),
        || {
            submitted = true;
            weixin::send(id, request)
        },
    )
    .await
    .map_err(|error| {
        if submitted {
            (DeliveryCode::WeixinUnconfirmed, "等待微信响应超时。".into())
        } else {
            error
        }
    })?;
    use weixin::SendOutcome::*;
    Err(match outcome {
        Revoked => (DeliveryCode::WeixinRevoked, weixin::REVOKED.into()),
        Candidate => (
            DeliveryCode::WeixinCandidate,
            "请在微信确认是否收到。".into(),
        ),
        Rejected(code) => (
            DeliveryCode::WeixinRejected,
            format!("微信拒绝发送（错误码 {code}），未自动重试。"),
        ),
        Unknown(detail) => (DeliveryCode::WeixinUnconfirmed, detail),
    })
}
