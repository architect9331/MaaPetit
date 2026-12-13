//! Project HTTP endpoints.
use super::*;

/// GET /api/interface
/// 返回已处理的 interface.json 内容、翻译文件及路径信息
pub(super) async fn get_interface(State(state): State<WebState>) -> impl IntoResponse {
    let project = &state.app_config;
    let pi = project.interface();
    let translations = project.translations();
    let base_path = project.base();
    let data_path = project.data();
    match pi {
        Some(interface) => Json(serde_json::json!({
            "interface": interface,
            "translations": translations,
            "basePath": base_path,
            "dataPath": data_path,
            "webServerPort": state.actual_port,
            "backendOS": std::env::consts::OS,
            "backendArch": std::env::consts::ARCH,
        }))
        .into_response(),
        None => (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(serde_json::json!({ "error": "interface.json 尚未加载" })),
        )
            .into_response(),
    }
}

/// GET /api/config
/// 返回当前 MXU 配置（JSON 原文）
pub(super) async fn get_config(State(state): State<WebState>) -> impl IntoResponse {
    Json(state.app_config.web_config())
}

/// Commit the explicitly editable fields only.
pub(super) async fn put_config(
    State(state): State<WebState>,
    Json(change): Json<maapetit_config::WebChange>,
) -> impl IntoResponse {
    match state.app_config.apply_web(change) {
        Ok(revision) => {
            emit_config_changed(&state.events);
            Json(serde_json::json!({"revision":revision})).into_response()
        }
        Err(_) => StatusCode::CONFLICT.into_response(),
    }
}
