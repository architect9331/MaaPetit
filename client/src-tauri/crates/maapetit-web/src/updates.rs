//! The browser chooses a release, never the executable, URL, commands or paths.
use super::*;

/// Only publish the available version and whether installation is supported.
pub(super) async fn check(State(state): State<WebState>) -> impl IntoResponse {
    maapetit_update::portable::check(&state.app_config)
        .await
        .map(|offer| Json(offer.map(|v| v.describe())))
        .map_err(|_| StatusCode::BAD_GATEWAY)
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Selection {
    version: String,
}

/// Hold the same exclusion used by desktop installation and task submission.
/// The installation survives a browser disconnect.
pub(super) async fn install(
    State(state): State<WebState>,
    Json(selection): Json<Selection>,
) -> StatusCode {
    tokio::spawn(async move {
        if !matches!(
            maapetit_maa::try_begin_update_install(&state.maa_state),
            Ok(true)
        ) {
            return StatusCode::CONFLICT;
        }
        if let Err(error) =
            maapetit_update::portable::install(&state.app_config, &selection.version).await
        {
            log::error!("Portable update failed: {error}");
            let _ = maapetit_maa::end_update_install(&state.maa_state);
            return StatusCode::BAD_GATEWAY;
        }
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(750)).await;
            state.restart.notify_one();
        });
        StatusCode::ACCEPTED
    })
    .await
    .unwrap_or(StatusCode::INTERNAL_SERVER_ERROR)
}
