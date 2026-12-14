//! Tasks HTTP endpoints.
use super::*;

#[derive(serde::Deserialize)]
pub(super) struct Append {
    run_id: String,
    tasks: Vec<TaskConfig>,
}

pub(super) async fn run_task(
    State(state): State<WebState>,
    axum::extract::Path(instance_id): axum::extract::Path<String>,
    Json(Append { run_id, tasks }): Json<Append>,
) -> impl IntoResponse {
    if tasks
        .iter()
        .any(|task| maapetit_app::check_entry(&state.app_config, &task.entry, false).is_err())
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    let selected: Vec<_> = tasks
        .iter()
        .map(|task| task.selected_task_id.as_deref())
        .collect();
    if state
        .app_config
        .check_task_secrets(&instance_id, &selected)
        .is_err()
        || tasks
            .iter()
            .any(|task| maapetit_config::reject_sealed_payload(&task.pipeline_override).is_err())
    {
        return StatusCode::LOCKED.into_response();
    }
    let mut task_ids = Vec::new();
    let maa = state.maa_state;

    for task in &tasks {
        match maapetit_maa::run_task(
            &maa,
            &instance_id,
            &run_id,
            &task.entry,
            &task.pipeline_override,
            task.selected_task_id.as_deref(),
        ) {
            Ok(id) => task_ids.push(id),
            Err(e) => {
                return (
                    StatusCode::CONFLICT,
                    Json(serde_json::json!({ "error": e })),
                )
                    .into_response();
            }
        }
    }

    emit_state_changed(&state.events, &instance_id, "task-started");

    Json(serde_json::json!({ "taskIds": task_ids })).into_response()
}

/// POST /api/maa/instances/:id/tasks/start 请求体
#[derive(serde::Deserialize)]
pub(super) struct StartTasksRequest {
    run_id: Option<String>,
    tasks: Vec<TaskConfig>,
    #[serde(default)]
    agent_configs: Option<Vec<AgentConfig>>,
    #[serde(default)]
    cwd: Option<String>,
    #[serde(default)]
    tcp_compat_mode: Option<bool>,
    #[serde(default)]
    pi_envs: Option<std::collections::HashMap<String, String>>,
    #[serde(default)]
    reset_state: Option<bool>,
    /// 当前 controller 描述，仅用于遥测埋点
    #[serde(default)]
    controller_info: Option<maapetit_telemetry::ControllerInfo>,
}

/// POST /api/maa/instances/:id/tasks/start
/// 启动任务（支持 Agent），与 Tauri invoke `maa_start_tasks` 使用同一套实现
pub(super) async fn start_tasks(
    State(state): State<WebState>,
    axum::extract::Path(instance_id): axum::extract::Path<String>,
    Json(body): Json<StartTasksRequest>,
) -> impl IntoResponse {
    let plan = maapetit_app::RunPlan::parse(
        &state.app_config,
        TaskStart {
            instance_id,
            tasks: body.tasks,
            agent_configs: body.agent_configs,
            cwd: body.cwd.unwrap_or_default(),
            tcp_compat_mode: body.tcp_compat_mode.unwrap_or(false),
            pi_envs: body.pi_envs,
            reset_state: body.reset_state.unwrap_or(true),
            controller_info: body.controller_info,
        },
    );
    let plan = match plan {
        Ok(plan) => plan,
        Err(error) => {
            return (
                StatusCode::FORBIDDEN,
                Json(serde_json::json!({"error":error})),
            )
                .into_response()
        }
    };
    match plan
        .start_interactive(
            &state.app_config,
            state.events.clone(),
            &state.maa_state,
            body.run_id,
        )
        .await
    {
        Ok(task_ids) => Json(serde_json::json!({ "taskIds": task_ids })).into_response(),
        Err(e) => (
            if e == "MXU_PRE_ACTION_CANCELLED" {
                StatusCode::CONFLICT
            } else {
                StatusCode::INTERNAL_SERVER_ERROR
            },
            Json(serde_json::json!({ "error": e })),
        )
            .into_response(),
    }
}

/// Reserve a manual run before the first prerequisite.
pub(super) async fn begin_manual(
    axum::Extension(lease): axum::Extension<session::Lease>,
    State(state): State<WebState>,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> impl IntoResponse {
    maapetit_app::begin_manual_until(
        &state.app_config,
        state.events.clone(),
        &state.maa_state,
        id,
        move |run| lease.preparation_expired(run),
    )
    .await
    .map(Json)
    .map_err(|error| {
        (
            StatusCode::CONFLICT,
            Json(serde_json::json!({"error":error})),
        )
    })
}

/// Identity observed by the client when the stop was initiated.
#[derive(serde::Deserialize)]
pub(super) struct StopRequest {
    run_id: String,
    #[serde(default)]
    reason: maapetit_maa::StopReason,
}

pub(super) async fn renew(
    axum::Extension(lease): axum::Extension<session::Lease>,
    State(state): State<WebState>,
    axum::extract::Path(id): axum::extract::Path<String>,
    Json(body): Json<StopRequest>,
) -> StatusCode {
    if state
        .maa_state
        .preparation_signal(&id, &body.run_id)
        .is_err()
    {
        return StatusCode::CONFLICT;
    }
    lease.renew(body.run_id);
    StatusCode::NO_CONTENT
}

/// The host owns retries and cleanup after acknowledging this request.
pub(super) async fn stop_task(
    State(state): State<WebState>,
    axum::extract::Path(id): axum::extract::Path<String>,
    Json(body): Json<StopRequest>,
) -> impl IntoResponse {
    let outcome = maapetit_maa::request_stop(&state.maa_state, &id, &body.run_id, body.reason)
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    if outcome == maapetit_maa::StopOutcome::Requested {
        emit_state_changed(&state.events, &id, "stopping");
    }
    Ok::<_, StatusCode>(Json(outcome))
}

/// POST /api/maa/instances/:id/tasks/:task_id/pipeline 请求体
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct OverridePipelineRequest {
    pipeline_override: String,
}

/// POST /api/maa/instances/:id/tasks/:task_id/pipeline
/// 覆盖已提交任务的 Pipeline 配置，与 Tauri invoke `maa_override_pipeline` 使用同一套实现
pub(super) async fn override_pipeline(
    State(state): State<WebState>,
    axum::extract::Path((instance_id, task_id)): axum::extract::Path<(String, i64)>,
    Json(body): Json<OverridePipelineRequest>,
) -> impl IntoResponse {
    match maapetit_maa::override_pipeline(
        &state.maa_state,
        &instance_id,
        task_id,
        &body.pipeline_override,
    ) {
        Ok(success) => Json(serde_json::json!({ "success": success })).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": e })),
        )
            .into_response(),
    }
}

/// POST /api/maa/instances/:id/click
///
/// Body: `{ "x": 100, "y": 200 }`
#[derive(serde::Deserialize)]
pub(super) struct PostClickRequest {
    x: i32,
    y: i32,
}

pub(super) async fn post_click(
    State(state): State<WebState>,
    axum::extract::Path(instance_id): axum::extract::Path<String>,
    body: Result<Json<PostClickRequest>, axum::extract::rejection::JsonRejection>,
) -> impl IntoResponse {
    let body = match body {
        Ok(Json(b)) => b,
        Err(err) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": err.body_text() })),
            )
                .into_response();
        }
    };

    match maapetit_maa::post_click(&state.maa_state, &instance_id, body.x, body.y) {
        Ok(id) => (StatusCode::OK, Json(serde_json::json!({ "clickId": id }))).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": e })),
        )
            .into_response(),
    }
}

/// Remote clients select registered actions, never executable paths or arguments.
#[derive(serde::Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(super) enum Preparation {
    StartGame { timeout: u16, run: String },
    Action { id: String, run: String },
}

/// Use the same host-owned preparation entrypoints as scheduled work.
pub(super) async fn prepare(
    State(state): State<WebState>,
    axum::extract::Path(instance): axum::extract::Path<String>,
    Json(request): Json<Preparation>,
) -> impl IntoResponse {
    let result = match request {
        Preparation::StartGame { timeout, run } => {
            maapetit_app::prepare::start_game(
                &state.app_config,
                &state.maa_state,
                &instance,
                &run,
                timeout,
            )
            .await
        }
        Preparation::Action { id, run } => {
            maapetit_app::prepare::action(&state.app_config, &state.maa_state, &instance, &run, &id)
                .await
        }
    };
    result
        .map(Json)
        .map_err(|_| StatusCode::UNPROCESSABLE_ENTITY)
}
