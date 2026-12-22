//! Serve manifest-backed item images without starting the optional web server.
use maapetit_aggregator::AggregatorState;
use std::sync::Arc;
use tauri::{http, Manager, UriSchemeContext, UriSchemeResponder, Wry};

pub fn serve(
    context: UriSchemeContext<'_, Wry>,
    request: http::Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let state = context
        .app_handle()
        .try_state::<Arc<AggregatorState>>()
        .map(|s| s.inner().clone());
    tauri::async_runtime::spawn(async move {
        let response = match state {
            Some(state) if request.method() == http::Method::GET => {
                image(&state, request.uri()).await
            }
            _ => None,
        };
        responder.respond(response.unwrap_or_else(|| {
            let mut response = http::Response::new(Vec::new());
            *response.status_mut() = http::StatusCode::NOT_FOUND;
            response
        }));
    });
}

async fn image(state: &Arc<AggregatorState>, uri: &http::Uri) -> Option<http::Response<Vec<u8>>> {
    let url = tauri::Url::parse(&uri.to_string()).ok()?;
    let (_, name) = url.query_pairs().find(|(key, _)| key == "name")?;
    let icon = state.get_icon(&name).await.ok()?;
    http::Response::builder()
        .header(http::header::CONTENT_TYPE, icon.mime_type)
        .header(
            http::header::CACHE_CONTROL,
            "public, max-age=31536000, immutable",
        )
        .header(http::header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .body(icon.bytes.clone())
        .ok()
}
