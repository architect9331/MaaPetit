//! Assets HTTP endpoints.
use super::*;

/// Serve validated bytes only, never a document in the UI origin.
fn media(result: std::io::Result<maapetit_assets::Asset>) -> axum::response::Response {
    match result {
        Ok(asset) => (
            [
                (header::CONTENT_TYPE, asset.mime),
                (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
                (
                    header::CONTENT_SECURITY_POLICY,
                    "default-src 'none'; sandbox",
                ),
            ],
            asset.bytes,
        )
            .into_response(),
        Err(_) => StatusCode::NOT_FOUND.into_response(),
    }
}

pub(super) async fn get_background_image(State(state): State<WebState>) -> impl IntoResponse {
    let snapshot = state.app_config.snapshot();
    media(maapetit_assets::background(
        state.app_config.data(),
        snapshot.value["settings"]["backgroundImage"]
            .as_str()
            .unwrap_or_default(),
    ))
}

#[derive(serde::Deserialize)]
pub(super) struct AssetQuery {
    path: String,
}
pub(super) async fn project_asset(
    State(state): State<WebState>,
    Query(query): Query<AssetQuery>,
) -> impl IntoResponse {
    media(maapetit_assets::project(
        state.app_config.base(),
        &query.path,
    ))
}
