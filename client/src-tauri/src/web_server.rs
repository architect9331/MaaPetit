//! Web 服务器
//!
//! 基于 axum 提供 HTTP API，供浏览器客户端（本机/局域网/公网）访问。
//! 与 Tauri invoke IPC 并列，实现同一套后端状态的双通道访问。

use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU16, Ordering};
use std::sync::{Arc, OnceLock};

use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        Query, Request, State,
    },
    http::{header, HeaderMap, HeaderName, Method, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
#[cfg(not(debug_assertions))]
use rust_embed::RustEmbed;
use tower_http::cors::{AllowOrigin, CorsLayer};

use crate::commands::{
    app_config::AppConfigState,
    maa_agent::{resolve_child_exec_path, start_tasks_impl, stop_agent_impl},
    maa_core::{
        connect_controller_impl, destroy_instance_impl, find_adb_devices_impl,
        find_gamescope_instances_impl, find_win32_windows_impl, find_wlroots_sockets_impl,
        get_cached_image_bytes_impl, load_resource_impl, override_pipeline_impl, post_click_impl,
        post_screencap_impl, run_task_impl, stop_task_impl,
    },
    types::{AgentConfig, ControllerConfig, ControllerInfo, MaaState, TaskConfig},
    utils::{
        emit_callback_event, emit_config_changed, emit_state_changed, get_exe_directory,
        normalize_path,
    },
};
use crate::ws_broadcast::WsBroadcast;

/// Web 服务器默认监听端口
pub const DEFAULT_PORT: u16 = 12701;
/// 端口搜索范围上限
const MAX_PORT_ATTEMPTS: u16 = 10;
/// 允许作为背景图读取的图片扩展名（小写）
const ALLOWED_IMAGE_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "webp", "gif", "bmp"];

/// 全局存储 Web 服务器是否已启用（由配置控制）
static WEB_SERVER_ENABLED: AtomicBool = AtomicBool::new(true);

/// 全局存储 Web 服务器实际监听端口（供前端查询）
static ACTUAL_PORT: AtomicU16 = AtomicU16::new(0);

/// 本次进程会话的 256-bit 随机鉴权 Token（64 位小写十六进制）
static WEB_SERVER_TOKEN: OnceLock<String> = OnceLock::new();

fn generate_session_token() -> String {
    let mut bytes = [0u8; 32];
    if let Err(err) = getrandom::fill(&mut bytes) {
        log::error!(
            "Failed to generate CSPRNG web server token via getrandom ({}), using fallback entropy",
            err
        );
        use sha2::{Digest, Sha256};
        let mut hasher = Sha256::new();
        hasher.update(std::process::id().to_le_bytes());
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        hasher.update(nanos.to_le_bytes());
        let stack_addr = (&bytes as *const [u8; 32]) as usize;
        hasher.update(stack_addr.to_le_bytes());
        let digest = hasher.finalize();
        bytes.copy_from_slice(&digest[..32]);
    }
    let mut hex = String::with_capacity(64);
    for byte in bytes {
        use std::fmt::Write as _;
        let _ = write!(hex, "{byte:02x}");
    }
    hex
}

/// 获取本次进程会话的 Web 服务器鉴权 Token（首次调用时生成并缓存）
pub fn get_web_server_token() -> &'static str {
    WEB_SERVER_TOKEN
        .get_or_init(generate_session_token)
        .as_str()
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn extract_request_token(headers: &HeaderMap, query: Option<&str>) -> Option<String> {
    if let Some(val) = headers
        .get("x-mxu-token")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return Some(val.to_string());
    }

    if let Some(auth) = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
    {
        let trimmed = auth.trim();
        if trimmed.len() > 7 && trimmed[..7].eq_ignore_ascii_case("bearer ") {
            let token = trimmed[7..].trim();
            if !token.is_empty() {
                return Some(token.to_string());
            }
        }
    }

    if let Some(q) = query {
        for pair in q.split('&') {
            if let Some((k, v)) = pair.split_once('=') {
                if k == "token" && !v.is_empty() {
                    let decoded = urlencoding::decode(v)
                        .map(|s| s.into_owned())
                        .unwrap_or_else(|_| v.to_string());
                    let trimmed = decoded.trim();
                    if !trimmed.is_empty() {
                        return Some(trimmed.to_string());
                    }
                }
            }
        }
    }

    None
}

fn is_authorized_request(headers: &HeaderMap, query: Option<&str>, expected_token: &str) -> bool {
    extract_request_token(headers, query)
        .is_some_and(|provided| constant_time_eq(provided.as_bytes(), expected_token.as_bytes()))
}

async fn require_auth_middleware(req: Request, next: Next) -> Response {
    if req.method() == Method::OPTIONS {
        return next.run(req).await;
    }
    if !is_authorized_request(req.headers(), req.uri().query(), get_web_server_token()) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({ "error": "Unauthorized" })),
        )
            .into_response();
    }
    next.run(req).await
}

fn is_private_or_loopback_ip(host: &str) -> bool {
    let bare = host.trim_start_matches('[').trim_end_matches(']');
    let Ok(ip) = bare.parse::<std::net::IpAddr>() else {
        return false;
    };
    match ip {
        std::net::IpAddr::V4(v4) => v4.is_loopback() || v4.is_private() || v4.is_link_local(),
        std::net::IpAddr::V6(v6) => {
            let seg0 = v6.segments()[0];
            v6.is_loopback() || (seg0 & 0xfe00) == 0xfc00 || (seg0 & 0xffc0) == 0xfe80
        }
    }
}

fn is_allowed_origin_impl(
    origin: &str,
    request_host: Option<&str>,
    actual_port: u16,
    allow_lan_access: bool,
    lan_ip: Option<&str>,
    dev_port: Option<u16>,
) -> bool {
    let trimmed = origin.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("null") {
        return false;
    }

    if trimmed.eq_ignore_ascii_case("tauri://localhost")
        || trimmed.eq_ignore_ascii_case("http://tauri.localhost")
        || trimmed.eq_ignore_ascii_case("https://tauri.localhost")
    {
        return true;
    }

    let Ok(uri) = trimmed.parse::<axum::http::Uri>() else {
        return false;
    };
    // 浏览器 Origin 头不应携带显式路径、末尾斜杠或 query
    if trimmed.ends_with('/') || uri.query().is_some() || !matches!(uri.path(), "" | "/") {
        return false;
    }
    let Some(scheme) = uri.scheme_str() else {
        return false;
    };
    let Some(authority) = uri.authority() else {
        return false;
    };
    if authority.as_str().contains('@') {
        return false;
    }

    let host = authority.host();
    let Some(port) = authority.port_u16() else {
        return false;
    };

    let is_loopback_host = host.eq_ignore_ascii_case("127.0.0.1")
        || host.eq_ignore_ascii_case("localhost")
        || host == "[::1]";
    if scheme.eq_ignore_ascii_case("http") && is_loopback_host {
        if port == actual_port {
            return true;
        }
        if dev_port.is_some_and(|dp| port == dp) {
            return true;
        }
        return false;
    }

    if allow_lan_access
        && (scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https"))
        && port == actual_port
    {
        if lan_ip.is_some_and(|ip| host.eq_ignore_ascii_case(ip)) {
            return true;
        }
        if request_host.is_some_and(|h| authority.as_str().eq_ignore_ascii_case(h))
            && is_private_or_loopback_ip(host)
        {
            return true;
        }
    }

    false
}

fn is_allowed_cors_origin(
    origin: &str,
    request_host: Option<&str>,
    actual_port: u16,
    allow_lan_access: bool,
    lan_ip: Option<&str>,
) -> bool {
    #[cfg(debug_assertions)]
    let dev_port = Some(1420);
    #[cfg(not(debug_assertions))]
    let dev_port = None;
    is_allowed_origin_impl(
        origin,
        request_host,
        actual_port,
        allow_lan_access,
        lan_ip,
        dev_port,
    )
}

/// 获取 Web 服务器是否已启用
pub fn is_web_server_enabled() -> bool {
    WEB_SERVER_ENABLED.load(Ordering::Relaxed)
}

/// 设置 Web 服务器启用状态
pub fn set_web_server_enabled(value: bool) {
    WEB_SERVER_ENABLED.store(value, Ordering::Relaxed);
}

/// 获取 Web 服务器实际监听端口（0 表示尚未启动或启动失败）
pub fn get_actual_port() -> u16 {
    ACTUAL_PORT.load(Ordering::Relaxed)
}

/// 探测本机局域网 IP（UDP 连接不发送数据，仅通过路由表推导本地地址）
static LOCAL_LAN_IP: OnceLock<Option<String>> = OnceLock::new();

fn detect_local_ip() -> Option<String> {
    let socket = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("223.5.5.5:80").ok()?;
    let addr = socket.local_addr().ok()?;
    Some(addr.ip().to_string())
}

pub fn get_local_ip() -> Option<&'static str> {
    LOCAL_LAN_IP.get_or_init(detect_local_ip).as_deref()
}

/// 编译时嵌入的前端构建产物（../dist 目录）
/// release 构建时由 beforeBuildCommand (`pnpm build`) 生成
#[cfg(not(debug_assertions))]
#[derive(RustEmbed)]
#[folder = "../dist"]
struct FrontendAssets;

/// dev 构建中，Vite dev server 的地址（与 tauri.conf.json devUrl 保持一致）
#[cfg(debug_assertions)]
const VITE_DEV_URL: &str = "http://localhost:1420";

/// dev 模式专用：将前端静态资源请求反向代理到 Vite dev server，
/// 从而获得实时 HMR 而无需重新编译 Rust。
#[cfg(debug_assertions)]
async fn serve_vite_proxy(uri: axum::http::Uri) -> impl IntoResponse {
    let path = uri.path_and_query().map(|pq| pq.as_str()).unwrap_or("/");
    let url = format!("{}{}", VITE_DEV_URL, path);

    match reqwest::get(&url).await {
        Ok(resp) => {
            let status = axum::http::StatusCode::from_u16(resp.status().as_u16())
                .unwrap_or(axum::http::StatusCode::OK);
            let content_type = resp
                .headers()
                .get(reqwest::header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("application/octet-stream")
                .to_string();
            let body = resp.bytes().await.unwrap_or_default().to_vec();
            (status, [(header::CONTENT_TYPE, content_type)], body).into_response()
        }
        Err(_) => {
            // Vite dev server 尚未就绪时返回自动刷新页面
            (
                StatusCode::SERVICE_UNAVAILABLE,
                [(header::CONTENT_TYPE, "text/html; charset=utf-8")],
                b"<html><body><p>Waiting for Vite dev server...</p>\
                  <script>setTimeout(()=>location.reload(),2000)</script></body></html>"
                    .to_vec(),
            )
                .into_response()
        }
    }
}

fn mime_from_extension(ext: &str) -> &'static str {
    match ext {
        "html" | "htm" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" => "application/javascript; charset=utf-8",
        "json" | "jsonc" => "application/json; charset=utf-8",
        "txt" => "text/plain; charset=utf-8",
        "md" => "text/markdown; charset=utf-8",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "ico" => "image/x-icon",
        "bmp" => "image/bmp",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "wasm" => "application/wasm",
        _ => "application/octet-stream",
    }
}

#[cfg(not(debug_assertions))]
fn guess_mime(path: &str) -> &'static str {
    mime_from_extension(path.rsplit('.').next().unwrap_or(""))
}

/// 从内嵌资源提供前端文件，支持 SPA 路由回退（未匹配路径返回 index.html）
#[cfg(not(debug_assertions))]
async fn serve_embedded(uri: axum::http::Uri) -> impl IntoResponse {
    let path = uri.path().trim_start_matches('/');
    let path = if path.is_empty() { "index.html" } else { path };

    if let Some(file) = FrontendAssets::get(path) {
        return (
            StatusCode::OK,
            [(header::CONTENT_TYPE, guess_mime(path))],
            file.data.into_owned(),
        )
            .into_response();
    }

    // SPA fallback: 非文件路径一律返回 index.html，由前端路由接管
    if let Some(file) = FrontendAssets::get("index.html") {
        return (
            StatusCode::OK,
            [(header::CONTENT_TYPE, "text/html; charset=utf-8")],
            file.data.into_owned(),
        )
            .into_response();
    }

    StatusCode::NOT_FOUND.into_response()
}

/// axum 应用共享状态
#[derive(Clone)]
struct WebState {
    app_config: Arc<AppConfigState>,
    maa_state: Arc<MaaState>,
    app_handle: tauri::AppHandle,
    ws_broadcast: Arc<WsBroadcast>,
    actual_port: u16,
    allow_lan_access: bool,
}

/// 启动 Web 服务器（在独立的 tokio 任务中运行，不阻塞 Tauri 启动）
///
/// `allow_lan_access` 为 true 时绑定 0.0.0.0（局域网可访问），否则绑定 127.0.0.1（仅本机）。
pub async fn start_web_server(
    app_config: Arc<AppConfigState>,
    maa_state: Arc<MaaState>,
    app_handle: tauri::AppHandle,
    ws_broadcast: Arc<WsBroadcast>,
    port: u16,
    allow_lan_access: bool,
) {
    // 提前初始化会话 Token，避免首次请求时才生成
    let _ = get_web_server_token();

    let bind_host = if allow_lan_access {
        "0.0.0.0"
    } else {
        "127.0.0.1"
    };

    // 先完成端口绑定再构造严格 CORS / WS Origin 校验器，确保精确绑定到实际监听端口
    // 端口绑定策略：
    // 1. 先对默认端口重试几次（处理开发热重载时旧进程尚未退出的瞬态冲突）
    // 2. 若仍失败，尝试后续端口（port+1, port+2, ...）
    let listener = {
        let mut result = None;

        // Phase 1: 重试默认端口（最多 3 次，间隔 1s）
        for attempt in 0..3 {
            let addr = format!("{}:{}", bind_host, port);
            match tokio::net::TcpListener::bind(&addr).await {
                Ok(l) => {
                    result = Some((l, port));
                    break;
                }
                Err(e) => {
                    log::warn!(
                        "Web server bind attempt {}/3 on port {}: {}, retrying in 1s...",
                        attempt + 1,
                        port,
                        e
                    );
                    tokio::time::sleep(std::time::Duration::from_secs(1)).await;
                }
            }
        }

        // Phase 2: 默认端口不可用，尝试递增端口
        if result.is_none() {
            for offset in 1..MAX_PORT_ATTEMPTS {
                let Some(try_port) = port.checked_add(offset) else {
                    break;
                };
                let addr = format!("{}:{}", bind_host, try_port);
                match tokio::net::TcpListener::bind(&addr).await {
                    Ok(l) => {
                        result = Some((l, try_port));
                        break;
                    }
                    Err(e) => {
                        log::warn!("Web server port {} unavailable: {}", try_port, e);
                    }
                }
            }
        }

        result
    };

    let Some((listener, actual_port)) = listener else {
        log::error!(
            "Web server failed to bind on any port in range {}-{}",
            port,
            port.saturating_add(MAX_PORT_ATTEMPTS - 1)
        );
        return;
    };

    ACTUAL_PORT.store(actual_port, Ordering::Relaxed);
    if actual_port != port {
        log::info!(
            "Web server listening on http://{}:{} (fallback from default port {})",
            bind_host,
            actual_port,
            port
        );
    } else {
        log::info!(
            "Web server listening on http://{}:{}",
            bind_host,
            actual_port
        );
    }

    let state = WebState {
        app_config,
        maa_state,
        app_handle,
        ws_broadcast,
        actual_port,
        allow_lan_access,
    };

    // API 路由（全部受会话 Token 鉴权中间件保护）
    let api_routes = Router::new()
        // 配置 & 接口
        .route("/interface", get(handle_get_interface))
        .route("/account-state", get(handle_get_account_state))
        .route("/fishing-stats", get(handle_get_fishing_stats))
        .route("/fishing-stats/clear", post(handle_clear_fishing_stats))
        .route(
            "/config",
            get(handle_get_config)
                .put(handle_put_config)
                .post(handle_put_config),
        )
        .route("/background-image", get(handle_get_background_image))
        // WebSocket 实时推送
        .route("/ws", get(handle_ws_upgrade))
        // Maa 状态查询
        .route("/maa/state", get(handle_get_maa_state))
        .route("/maa/initialized", get(handle_get_maa_initialized))
        // Maa 设备扫描
        .route("/maa/devices", get(handle_get_adb_devices))
        .route("/maa/windows", get(handle_get_win32_windows))
        .route("/maa/wlroots-sockets", get(handle_get_wlroots_sockets))
        .route(
            "/maa/gamescope-instances",
            get(handle_get_gamescope_instances),
        )
        // Maa 实例管理
        .route(
            "/maa/instances/:id",
            axum::routing::put(handle_create_instance).delete(handle_destroy_instance),
        )
        // Maa 实例操作（通过 instance_id 路径参数）
        .route(
            "/maa/instances/:id/connect",
            axum::routing::post(handle_connect_controller),
        )
        .route(
            "/maa/instances/:id/resource/load",
            axum::routing::post(handle_load_resource),
        )
        .route(
            "/maa/instances/:id/tasks/run",
            axum::routing::post(handle_run_task),
        )
        .route(
            "/maa/instances/:id/tasks/start",
            axum::routing::post(handle_start_tasks),
        )
        .route(
            "/maa/instances/:id/tasks/stop",
            axum::routing::post(handle_stop_task),
        )
        .route(
            "/maa/instances/:id/tasks/:task_id/pipeline",
            axum::routing::post(handle_override_pipeline),
        )
        .route(
            "/maa/instances/:id/agent/stop",
            axum::routing::post(handle_stop_agent),
        )
        .route(
            "/maa/instances/:id/click",
            axum::routing::post(handle_post_click),
        )
        .route("/maa/instances/:id/screenshot", get(handle_get_screenshot))
        .route(
            "/maa/instances/:id/screenshot/subscribe",
            axum::routing::post(handle_screenshot_subscribe),
        )
        .route(
            "/maa/instances/:id/screenshot/unsubscribe",
            axum::routing::post(handle_screenshot_unsubscribe),
        )
        // 运行日志（跨刷新持久化）
        .route("/logs", get(handle_get_all_logs))
        .route(
            "/logs/:id",
            axum::routing::post(handle_push_log).delete(handle_clear_instance_logs),
        )
        // 心跳
        .route("/heartbeat", get(handle_heartbeat))
        // 系统信息
        .route("/system/is-elevated", get(handle_is_elevated))
        .route(
            "/system/restart-as-admin",
            axum::routing::post(handle_restart_as_admin),
        )
        // 本地文件代理（浏览器通过此端点访问 exe 目录下的受限资源文件）
        .route("/local-file", get(handle_serve_local_file))
        .layer(middleware::from_fn(require_auth_middleware))
        .with_state(state);

    // 主路由：API + 静态前端页面
    let mut app: Router = Router::new().nest("/api", api_routes);

    // dev 构建：反向代理到 Vite dev server，实现实时 HMR
    #[cfg(debug_assertions)]
    {
        log::info!(
            "Web server [dev]: proxying frontend to Vite dev server at {}",
            VITE_DEV_URL
        );
        app = app.fallback(serve_vite_proxy);
    }

    // release 构建：优先从 exe 同目录的 dist/ 提供前端页面（方便热更新前端），
    // 否则使用编译时内嵌的前端资源
    #[cfg(not(debug_assertions))]
    {
        let exe_dir = std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|d| d.to_path_buf()));

        let has_external_dist = exe_dir
            .as_ref()
            .map(|dir| dir.join("dist").exists())
            .unwrap_or(false);

        if has_external_dist {
            let dist_dir = exe_dir.unwrap().join("dist");
            log::info!("Web server: serving static files from {:?}", dist_dir);
            app = app.fallback_service(
                tower_http::services::ServeDir::new(&dist_dir)
                    .append_index_html_on_directories(true)
                    .fallback(tower_http::services::ServeFile::new(
                        dist_dir.join("index.html"),
                    )),
            );
        } else {
            log::info!("Web server: serving embedded frontend assets");
            app = app.fallback(serve_embedded);
        }
    }

    // 严格 CORS 白名单：仅允许 Tauri WebView 与本机（及启用局域网访问时的同机 LAN）来源
    let lan_ip = get_local_ip();
    let cors = CorsLayer::new()
        .allow_origin(AllowOrigin::predicate(move |origin, request_parts| {
            let Ok(origin_str) = origin.to_str() else {
                return false;
            };
            let req_host = request_parts
                .headers
                .get(header::HOST)
                .and_then(|v| v.to_str().ok());
            is_allowed_cors_origin(origin_str, req_host, actual_port, allow_lan_access, lan_ip)
        }))
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PUT,
            Method::DELETE,
            Method::OPTIONS,
        ])
        .allow_headers([
            header::CONTENT_TYPE,
            header::AUTHORIZATION,
            HeaderName::from_static("x-mxu-token"),
        ]);

    let app = app.layer(cors);

    if let Err(e) = axum::serve(listener, app).await {
        log::error!("Web server error: {}", e);
    }
}

// ============================================================================
// WebSocket 处理
// ============================================================================

/// GET /api/ws
/// WebSocket 升级入口；每个客户端连接后各自获得一个 broadcast Receiver
async fn handle_ws_upgrade(
    ws: WebSocketUpgrade,
    State(state): State<WebState>,
    uri: axum::http::Uri,
    headers: HeaderMap,
) -> impl IntoResponse {
    if !is_authorized_request(&headers, uri.query(), get_web_server_token()) {
        return StatusCode::UNAUTHORIZED.into_response();
    }

    if !is_same_origin_ws_request(
        &headers,
        state.actual_port,
        state.allow_lan_access,
        get_local_ip(),
    ) {
        return StatusCode::FORBIDDEN.into_response();
    }

    ws.on_upgrade(move |socket| handle_ws_connection(socket, state))
        .into_response()
}

fn is_same_origin_ws_request(
    headers: &HeaderMap,
    actual_port: u16,
    allow_lan_access: bool,
    lan_ip: Option<&str>,
) -> bool {
    let Some(origin) = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()) else {
        // 拒绝缺失 Origin 的升级请求，禁止通过省略 Origin 绕过校验
        return false;
    };
    let host = headers.get(header::HOST).and_then(|v| v.to_str().ok());
    is_allowed_cors_origin(origin, host, actual_port, allow_lan_access, lan_ip)
}

/// 每个 WebSocket 连接的处理循环
///
/// - 将 broadcast channel 中的事件序列化为 JSON 文本帧后发送
/// - 每 30 秒发送一次 Ping 保活
/// - 客户端断开或发送 Close 帧后退出
async fn handle_ws_connection(mut socket: WebSocket, state: WebState) {
    let mut rx = state.ws_broadcast.subscribe();
    let mut ping_interval = tokio::time::interval(std::time::Duration::from_secs(30));
    // 跳过第一次立即触发
    ping_interval.tick().await;

    loop {
        tokio::select! {
            // 从 broadcast channel 收到事件后转发给客户端
            result = rx.recv() => {
                match result {
                    Ok(event) => {
                        match serde_json::to_string(&event) {
                            Ok(json) => {
                                if socket.send(Message::Text(json.into())).await.is_err() {
                                    break; // 客户端已断开
                                }
                            }
                            Err(e) => {
                                log::warn!("WS: failed to serialize event: {}", e);
                            }
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(n)) => {
                        // 消费过慢，跳过了 n 条消息
                        log::warn!("WS client lagged, skipped {} events", n);
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => {
                        break; // 广播器已关闭（应用退出）
                    }
                }
            }
            // 发送心跳 Ping
            _ = ping_interval.tick() => {
                if socket.send(Message::Ping(vec![].into())).await.is_err() {
                    break;
                }
            }
            // 接收客户端消息（主要用于检测断开）
            msg = socket.recv() => {
                match msg {
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Ok(Message::Pong(_))) => {} // 忽略 Pong
                    Some(Ok(_)) => {}                // 忽略其他客户端消息
                    Some(Err(_)) => break,
                }
            }
        }
    }
}

// ============================================================================
// API Handlers
// ============================================================================

/// GET /api/interface
/// 返回已处理的 interface.json 内容、翻译文件及路径信息
async fn handle_get_interface(State(state): State<WebState>) -> impl IntoResponse {
    let (pi, translations, base_path, data_path) = match (
        state.app_config.project_interface.lock(),
        state.app_config.translations.lock(),
        state.app_config.base_path.lock(),
        state.app_config.data_path.lock(),
    ) {
        (Ok(pi), Ok(translations), Ok(base_path), Ok(data_path)) => (
            pi.clone(),
            translations.clone(),
            base_path.clone(),
            data_path.clone(),
        ),
        _ => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": "读取 interface 状态失败" })),
            )
                .into_response();
        }
    };

    match pi {
        Some(interface) => Json(serde_json::json!({
            "interface": interface,
            "translations": translations,
            "basePath": base_path,
            "dataPath": data_path,
            "webServerPort": get_actual_port(),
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
async fn handle_get_config(State(state): State<WebState>) -> impl IntoResponse {
    let config = match state.app_config.config.lock() {
        Ok(config) => config.clone(),
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": "读取配置状态失败" })),
            )
                .into_response();
        }
    };
    Json(config).into_response()
}

/// PUT/POST /api/config
/// 更新配置：校验背景图路径 + 写入内存 + 持久化到磁盘 + 广播 ConfigChanged 给所有 WS 客户端
async fn handle_put_config(
    State(state): State<WebState>,
    Json(new_config): Json<serde_json::Value>,
) -> impl IntoResponse {
    let existing_bg = {
        let cfg = state
            .app_config
            .config
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        cfg.get("settings")
            .and_then(|s| s.get("backgroundImage"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
    };

    if let Some(bg_val) = new_config
        .get("settings")
        .and_then(|s| s.get("backgroundImage"))
    {
        if !bg_val.is_null() {
            let Some(bg_str) = bg_val.as_str() else {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({ "error": "无效的背景图路径" })),
                )
                    .into_response();
            };
            if !bg_str.trim().is_empty() {
                let bg_owned = bg_str.to_string();
                let changed = existing_bg.as_deref() != Some(bg_str);
                let check = tokio::task::spawn_blocking(move || {
                    validate_background_image_for_config(&bg_owned, changed)
                })
                .await;
                match check {
                    Ok(Ok(())) => {}
                    Ok(Err((status, msg))) => {
                        return (status, Json(serde_json::json!({ "error": msg }))).into_response();
                    }
                    Err(e) => {
                        return (
                            StatusCode::INTERNAL_SERVER_ERROR,
                            Json(serde_json::json!({ "error": e.to_string() })),
                        )
                            .into_response();
                    }
                }
            }
        }
    }

    let app_config = Arc::clone(&state.app_config);
    let save_res = tokio::task::spawn_blocking(move || app_config.save_config(new_config)).await;
    match save_res {
        Ok(Ok(())) => {
            // 通知所有客户端（WS 浏览器 + Tauri 桌面端）配置已变更
            emit_config_changed(&state.app_handle);
            (StatusCode::OK, Json(serde_json::json!({ "ok": true }))).into_response()
        }
        Ok(Err(e)) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": e })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": e.to_string() })),
        )
            .into_response(),
    }
}

/// GET /api/maa/state
/// 返回所有 Maa 实例状态快照（与 maa_get_all_states invoke 命令返回格式相同）
async fn handle_get_maa_state(State(state): State<WebState>) -> impl IntoResponse {
    match crate::commands::state::get_all_states_impl(&state.maa_state) {
        Ok(states) => Json(states).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": e })),
        )
            .into_response(),
    }
}

/// GET /api/maa/initialized
/// 返回 Maa 库初始化状态及版本号
async fn handle_get_maa_initialized(State(state): State<WebState>) -> impl IntoResponse {
    let version = match crate::commands::maa_library::initialized_version(&state.maa_state) {
        Ok(version) => version,
        Err(error) => {
            log::error!(
                "Failed to read MaaFramework initialization state: {}",
                error
            );
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": "读取 Maa 初始化状态失败" })),
            )
                .into_response();
        }
    };
    let initialized = version.is_some();

    Json(serde_json::json!({
        "initialized": initialized,
        "version": version,
    }))
    .into_response()
}

// ============================================================================
// Phase 2: Maa 操作端点
// ============================================================================

/// GET /api/maa/devices
/// 扫描并返回 ADB 设备列表（会更新 MaaState 缓存）
async fn handle_get_adb_devices(State(state): State<WebState>) -> impl IntoResponse {
    match find_adb_devices_impl(state.maa_state).await {
        Ok(devices) => Json(serde_json::to_value(&devices).unwrap_or_default()).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": e })),
        )
            .into_response(),
    }
}

/// GET /api/maa/windows
/// 扫描并返回 Win32 窗口列表（可选 class_regex / window_regex 过滤参数）
async fn handle_get_win32_windows(
    State(state): State<WebState>,
    axum::extract::Query(params): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> impl IntoResponse {
    let class_regex = params.get("class_regex").cloned();
    let window_regex = params.get("window_regex").cloned();

    match find_win32_windows_impl(state.maa_state, class_regex, window_regex).await {
        Ok(windows) => Json(serde_json::to_value(&windows).unwrap_or_default()).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": e })),
        )
            .into_response(),
    }
}

/// GET /api/maa/wlroots-sockets
/// 扫描并返回 WlRoots socket 列表（会更新 MaaState 缓存）
async fn handle_get_wlroots_sockets(State(state): State<WebState>) -> impl IntoResponse {
    match find_wlroots_sockets_impl(state.maa_state).await {
        Ok(sockets) => Json(serde_json::to_value(&sockets).unwrap_or_default()).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": e })),
        )
            .into_response(),
    }
}

/// GET /api/maa/gamescope-instances
/// 扫描并返回 gamescope 实例列表（会更新 MaaState 缓存）
async fn handle_get_gamescope_instances(State(state): State<WebState>) -> impl IntoResponse {
    match find_gamescope_instances_impl(state.maa_state).await {
        Ok(instances) => Json(serde_json::to_value(&instances).unwrap_or_default()).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": e })),
        )
            .into_response(),
    }
}

/// PUT /api/maa/instances/:id
/// 创建实例（幂等）
async fn handle_create_instance(
    State(state): State<WebState>,
    axum::extract::Path(instance_id): axum::extract::Path<String>,
) -> impl IntoResponse {
    ensure_instance_exists(&state.maa_state, &instance_id);
    Json(serde_json::json!({ "ok": true })).into_response()
}

/// DELETE /api/maa/instances/:id
/// 销毁实例（移入 spawn_blocking，避免同步清理 agent 子进程阻塞 runtime）
async fn handle_destroy_instance(
    State(state): State<WebState>,
    axum::extract::Path(instance_id): axum::extract::Path<String>,
) -> impl IntoResponse {
    let maa = Arc::clone(&state.maa_state);
    match tokio::task::spawn_blocking(move || destroy_instance_impl(&maa, &instance_id)).await {
        Ok(Ok(())) => Json(serde_json::json!({ "ok": true })).into_response(),
        Ok(Err(e)) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": e })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": e.to_string() })),
        )
            .into_response(),
    }
}

/// 确保指定实例存在，不存在则自动创建
fn ensure_instance_exists(maa_state: &Arc<MaaState>, instance_id: &str) {
    if let Ok(mut instances) = maa_state.instances.lock() {
        instances
            .entry(instance_id.to_string())
            .or_insert_with(crate::commands::types::InstanceRuntime::default);
    }
}

/// POST /api/maa/instances/:id/connect
/// 连接控制器；自动创建不存在的实例
async fn handle_connect_controller(
    State(state): State<WebState>,
    axum::extract::Path(instance_id): axum::extract::Path<String>,
    Json(config): Json<ControllerConfig>,
) -> impl IntoResponse {
    ensure_instance_exists(&state.maa_state, &instance_id);

    let app_handle = state.app_handle.clone();
    let on_event = Arc::new(move |msg: &str, detail: &str| {
        emit_callback_event(&app_handle, msg, detail);
    });

    match connect_controller_impl(state.maa_state, instance_id.clone(), config, on_event).await {
        Ok(conn_id) => {
            emit_state_changed(&state.app_handle, &instance_id, "connected");
            Json(serde_json::json!({ "connId": conn_id })).into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": e })),
        )
            .into_response(),
    }
}

/// POST /api/maa/instances/:id/resource/load
/// 加载资源（异步，通过 WebSocket 回调通知完成状态）
/// Body: `{ "paths": ["/path/to/resource"] }`
async fn handle_load_resource(
    State(state): State<WebState>,
    axum::extract::Path(instance_id): axum::extract::Path<String>,
    Json(body): Json<serde_json::Value>,
) -> impl IntoResponse {
    ensure_instance_exists(&state.maa_state, &instance_id);

    let paths: Vec<String> = match body.get("paths").and_then(|v| v.as_array()) {
        Some(arr) => arr
            .iter()
            .filter_map(|v| v.as_str().map(String::from))
            .collect(),
        None => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": "missing 'paths' array" })),
            )
                .into_response();
        }
    };

    let app_handle = state.app_handle.clone();
    let on_event: Arc<dyn Fn(&str, &str) + Send + Sync + 'static> =
        Arc::new(move |msg: &str, detail: &str| {
            emit_callback_event(&app_handle, msg, detail);
        });

    let maa = Arc::clone(&state.maa_state);
    let inst_id = instance_id.clone();
    let app_for_load = state.app_handle.clone();
    match tokio::task::spawn_blocking(move || {
        load_resource_impl(&maa, &inst_id, &paths, on_event, Some(&app_for_load))
    })
    .await
    {
        Ok(Ok(res_ids)) => {
            emit_state_changed(&state.app_handle, &instance_id, "resource-loading");
            Json(serde_json::json!({ "resIds": res_ids })).into_response()
        }
        Ok(Err(e)) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": e })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": e.to_string() })),
        )
            .into_response(),
    }
}

/// POST /api/maa/instances/:id/tasks/run
/// 运行一批任务（不启动 agent，适用于已连接的实例）
/// Body: `[{"entry": "TaskName", "pipelineOverride": "{}", "selected_task_id": "..." }]`
async fn handle_run_task(
    State(state): State<WebState>,
    axum::extract::Path(instance_id): axum::extract::Path<String>,
    Json(tasks): Json<Vec<TaskConfig>>,
) -> impl IntoResponse {
    let mut task_ids = Vec::new();
    let maa = state.maa_state;

    for task in &tasks {
        match run_task_impl(
            &state.app_handle,
            &maa,
            &instance_id,
            &task.entry,
            &task.pipeline_override,
            task.selected_task_id.as_deref(),
        ) {
            Ok(id) => task_ids.push(id),
            Err(e) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(serde_json::json!({ "error": e })),
                )
                    .into_response();
            }
        }
    }

    emit_state_changed(&state.app_handle, &instance_id, "task-started");

    Json(serde_json::json!({ "taskIds": task_ids })).into_response()
}

/// POST /api/maa/instances/:id/tasks/start 请求体
#[derive(serde::Deserialize)]
struct StartTasksRequest {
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
    controller_info: Option<ControllerInfo>,
}

/// 从服务端 `project_interface` 提取允许启动的 Agent 配置白名单。
fn allowed_agents_from_interface(interface: Option<&serde_json::Value>) -> Vec<AgentConfig> {
    let Some(agent_val) = interface.and_then(|pi| pi.get("agent")) else {
        return Vec::new();
    };
    match agent_val {
        serde_json::Value::Object(_) => serde_json::from_value::<AgentConfig>(agent_val.clone())
            .map(|cfg| vec![cfg])
            .unwrap_or_default(),
        serde_json::Value::Array(items) => items
            .iter()
            .filter_map(|item| serde_json::from_value::<AgentConfig>(item.clone()).ok())
            .collect(),
        _ => Vec::new(),
    }
}

fn paths_refer_to_same_location(lhs: &str, rhs: &str) -> bool {
    let lhs_path = normalize_path(lhs);
    let rhs_path = normalize_path(rhs);
    if lhs_path == rhs_path {
        return true;
    }
    if let (Ok(c1), Ok(c2)) = (std::fs::canonicalize(&lhs_path), std::fs::canonicalize(&rhs_path)) {
        return c1 == c2;
    }
    #[cfg(windows)]
    {
        lhs_path
            .to_string_lossy()
            .eq_ignore_ascii_case(&rhs_path.to_string_lossy())
    }
    #[cfg(not(windows))]
    {
        false
    }
}

fn agent_config_matches(requested: &AgentConfig, allowed: &AgentConfig, server_cwd: &str) -> bool {
    let req_exec = requested.child_exec.trim();
    let allow_exec = allowed.child_exec.trim();
    if req_exec.is_empty() || allow_exec.is_empty() {
        return false;
    }
    let exec_matches = req_exec == allow_exec || {
        let req_resolved = resolve_child_exec_path(req_exec, server_cwd);
        let allow_resolved = resolve_child_exec_path(allow_exec, server_cwd);
        paths_refer_to_same_location(
            &req_resolved.to_string_lossy(),
            &allow_resolved.to_string_lossy(),
        )
    };
    if !exec_matches {
        return false;
    }
    let req_args = requested.child_args.as_deref().unwrap_or(&[]);
    let allow_args = allowed.child_args.as_deref().unwrap_or(&[]);
    req_args == allow_args && requested.identifier == allowed.identifier
}

type ValidatedTaskStart = (String, Option<Vec<AgentConfig>>);

/// 严格校验 HTTP 请求传入的 `cwd` 与 `agent_configs`，仅允许服务端 `AppConfigState` 中声明的值。
fn resolve_allowed_http_task_start(
    app_config: &AppConfigState,
    requested_cwd: Option<&str>,
    requested_agents: Option<&[AgentConfig]>,
) -> Result<ValidatedTaskStart, (StatusCode, String)> {
    let server_base_path = {
        let base = app_config
            .base_path
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        if base.trim().is_empty() {
            get_exe_directory()
                .map(|p| p.to_string_lossy().to_string())
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?
        } else {
            base
        }
    };

    if let Some(req_cwd) = requested_cwd.map(str::trim).filter(|s| !s.is_empty()) {
        if req_cwd != "." && !paths_refer_to_same_location(req_cwd, &server_base_path) {
            return Err((
                StatusCode::FORBIDDEN,
                "拒绝使用非服务端允许的工作目录".to_string(),
            ));
        }
    }

    let resolved_agents = match requested_agents {
        None | Some([]) => None,
        Some(req_list) => {
            let interface = app_config
                .project_interface
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .clone();
            let allowed_agents = allowed_agents_from_interface(interface.as_ref());
            if allowed_agents.is_empty() {
                return Err((
                    StatusCode::FORBIDDEN,
                    "当前配置未声明允许启动的 Agent".to_string(),
                ));
            }

            let mut matched = Vec::with_capacity(req_list.len());
            for req in req_list {
                let Some(found) = allowed_agents
                    .iter()
                    .find(|allowed| agent_config_matches(req, allowed, &server_base_path))
                else {
                    return Err((
                        StatusCode::FORBIDDEN,
                        format!("拒绝启动未在服务端白名单中的 Agent: {}", req.child_exec),
                    ));
                };
                // 始终使用服务端配置条目，禁止透传客户端篡改的命令或参数
                matched.push(found.clone());
            }
            Some(matched)
        }
    };

    Ok((server_base_path, resolved_agents))
}

/// POST /api/maa/instances/:id/tasks/start
/// 启动任务（支持 Agent），仅允许执行服务端 `AppConfigState` 中声明的 Agent 与工作目录
async fn handle_start_tasks(
    State(state): State<WebState>,
    axum::extract::Path(instance_id): axum::extract::Path<String>,
    Json(body): Json<StartTasksRequest>,
) -> impl IntoResponse {
    let (cwd, validated_agent_configs) = match resolve_allowed_http_task_start(
        &state.app_config,
        body.cwd.as_deref(),
        body.agent_configs.as_deref(),
    ) {
        Ok(res) => res,
        Err((status, msg)) => {
            return (status, Json(serde_json::json!({ "error": msg }))).into_response();
        }
    };

    ensure_instance_exists(&state.maa_state, &instance_id);

    match start_tasks_impl(
        state.app_handle,
        &state.maa_state,
        instance_id,
        body.tasks,
        validated_agent_configs,
        cwd,
        body.tcp_compat_mode.unwrap_or(false),
        body.pi_envs,
        body.reset_state.unwrap_or(true),
        body.controller_info,
    )
    .await
    {
        Ok(task_ids) => Json(serde_json::json!({ "taskIds": task_ids })).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": e })),
        )
            .into_response(),
    }
}

/// POST /api/maa/instances/:id/tasks/stop
/// 停止当前实例的任务
async fn handle_stop_task(
    State(state): State<WebState>,
    axum::extract::Path(instance_id): axum::extract::Path<String>,
) -> impl IntoResponse {
    match stop_task_impl(&state.maa_state, &instance_id) {
        Ok(()) => {
            emit_state_changed(&state.app_handle, &instance_id, "task-stopped");
            Json(serde_json::json!({ "ok": true })).into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": e })),
        )
            .into_response(),
    }
}

/// POST /api/maa/instances/:id/tasks/:task_id/pipeline 请求体
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct OverridePipelineRequest {
    pipeline_override: String,
}

/// POST /api/maa/instances/:id/tasks/:task_id/pipeline
/// 覆盖已提交任务的 Pipeline 配置，与 Tauri invoke `maa_override_pipeline` 使用同一套实现
async fn handle_override_pipeline(
    State(state): State<WebState>,
    axum::extract::Path((instance_id, task_id)): axum::extract::Path<(String, i64)>,
    Json(body): Json<OverridePipelineRequest>,
) -> impl IntoResponse {
    match override_pipeline_impl(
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

/// POST /api/maa/instances/:id/agent/stop
/// 停止 Agent 并断开连接，与 Tauri invoke `maa_stop_agent` 使用同一套实现
async fn handle_stop_agent(
    State(state): State<WebState>,
    axum::extract::Path(instance_id): axum::extract::Path<String>,
) -> impl IntoResponse {
    let maa = Arc::clone(&state.maa_state);
    match tokio::task::spawn_blocking(move || stop_agent_impl(&maa, &instance_id)).await {
        Ok(Ok(())) => Json(serde_json::json!({ "ok": true })).into_response(),
        Ok(Err(e)) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": e })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": e.to_string() })),
        )
            .into_response(),
    }
}

/// POST /api/maa/instances/:id/click
///
/// Body: `{ "x": 100, "y": 200 }`
#[derive(serde::Deserialize)]
struct PostClickRequest {
    x: i32,
    y: i32,
}

async fn handle_post_click(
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

    match post_click_impl(&state.maa_state, &instance_id, body.x, body.y) {
        Ok(id) => (StatusCode::OK, Json(serde_json::json!({ "clickId": id }))).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": e })),
        )
            .into_response(),
    }
}

/// GET /api/maa/instances/:id/screenshot
///
/// 返回该实例的最新缓存截图（原始 PNG 二进制，不经过 Base64 往返编码）。
///
/// 若后端截图循环已运行（订阅者存在），缓存通常立即可用。
/// 若缓存为空（从未截图），则回退到一次性触发 post_screencap 并等待（最多 10 秒），
/// 保持对未订阅场景的兼容性。
async fn handle_get_screenshot(
    State(state): State<WebState>,
    axum::extract::Path(instance_id): axum::extract::Path<String>,
) -> impl IntoResponse {
    // 优先返回缓存，无缓存时触发一次兜底截图并等待（最多 10 秒）
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    let mut fallback_triggered = false;

    loop {
        let maa = Arc::clone(&state.maa_state);
        let id_clone = instance_id.clone();
        if let Ok(Ok(bytes)) =
            tokio::task::spawn_blocking(move || get_cached_image_bytes_impl(&maa, &id_clone)).await
        {
            if !bytes.is_empty() {
                return (StatusCode::OK, [(header::CONTENT_TYPE, "image/png")], bytes)
                    .into_response();
            }
        }

        if std::time::Instant::now() > deadline {
            return (
                StatusCode::GATEWAY_TIMEOUT,
                Json(serde_json::json!({ "error": "截图超时" })),
            )
                .into_response();
        }

        // 缓存为空时兜底触发一次截图（兼容无订阅者场景）
        if !fallback_triggered {
            fallback_triggered = true;
            let maa = Arc::clone(&state.maa_state);
            let id_clone = instance_id.clone();
            let _ =
                tokio::task::spawn_blocking(move || post_screencap_impl(&maa, &id_clone)).await;
        }

        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    }
}

/// POST /api/maa/instances/:id/screenshot/subscribe
/// Body: `{ "subscriber_id": "...", "interval_ms": 200 }`
///
/// 注册截图订阅者。后端统一截图循环将按所有订阅者中最快的间隔驱动截图，
/// 确保同一实例的 post_screencap 全局只有一份在运行。
async fn handle_screenshot_subscribe(
    State(state): State<WebState>,
    axum::extract::Path(instance_id): axum::extract::Path<String>,
    Json(body): Json<serde_json::Value>,
) -> impl IntoResponse {
    let subscriber_id = match body.get("subscriber_id").and_then(|v| v.as_str()) {
        Some(id) => id.to_string(),
        None => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": "missing subscriber_id" })),
            )
                .into_response();
        }
    };
    let interval_ms = body
        .get("interval_ms")
        .and_then(|v| v.as_u64())
        .unwrap_or(1000);

    let handle = tokio::runtime::Handle::current();
    state.maa_state.screenshot_service.subscribe(
        state.maa_state.clone(),
        instance_id,
        subscriber_id,
        interval_ms,
        handle,
    );
    Json(serde_json::json!({ "ok": true })).into_response()
}

/// POST /api/maa/instances/:id/screenshot/unsubscribe
/// Body: `{ "subscriber_id": "..." }`
///
/// 取消截图订阅。若该实例无剩余订阅者，截图循环将自动停止。
async fn handle_screenshot_unsubscribe(
    State(state): State<WebState>,
    axum::extract::Path(instance_id): axum::extract::Path<String>,
    Json(body): Json<serde_json::Value>,
) -> impl IntoResponse {
    let subscriber_id = match body.get("subscriber_id").and_then(|v| v.as_str()) {
        Some(id) => id.to_string(),
        None => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": "missing subscriber_id" })),
            )
                .into_response();
        }
    };
    state
        .maa_state
        .screenshot_service
        .unsubscribe(&instance_id, &subscriber_id);
    Json(serde_json::json!({ "ok": true })).into_response()
}

fn is_allowed_image_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .is_some_and(|ext| ALLOWED_IMAGE_EXTENSIONS.contains(&ext.as_str()))
}

fn validate_background_image_path(path_str: &str) -> Result<PathBuf, (StatusCode, String)> {
    if path_str.is_empty() || path_str.contains('\0') {
        return Err((StatusCode::BAD_REQUEST, "无效的背景图路径".to_string()));
    }
    let raw_path = Path::new(path_str);
    if raw_path
        .components()
        .any(|c| matches!(c, Component::ParentDir))
    {
        return Err((StatusCode::FORBIDDEN, "背景图路径不允许包含 ..".to_string()));
    }
    if !is_allowed_image_extension(raw_path) {
        return Err((
            StatusCode::FORBIDDEN,
            "背景图仅支持 png/jpg/jpeg/webp/gif/bmp 格式".to_string(),
        ));
    }

    let canonical = std::fs::canonicalize(raw_path).map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            (StatusCode::NOT_FOUND, "背景图文件不存在".to_string())
        } else {
            (StatusCode::BAD_REQUEST, format!("背景图路径无效: {}", e))
        }
    })?;

    if !canonical.is_file() || !is_allowed_image_extension(&canonical) {
        return Err((
            StatusCode::FORBIDDEN,
            "背景图目标必须是受支持格式的图片文件".to_string(),
        ));
    }

    Ok(canonical)
}

fn validate_background_image_for_config(
    path_str: &str,
    changed: bool,
) -> Result<(), (StatusCode, String)> {
    if path_str.contains('\0') {
        return Err((StatusCode::BAD_REQUEST, "背景图路径包含非法字符".to_string()));
    }
    let raw_path = Path::new(path_str);
    if raw_path
        .components()
        .any(|c| matches!(c, Component::ParentDir))
    {
        return Err((
            StatusCode::BAD_REQUEST,
            "背景图路径不允许包含路径穿越片段".to_string(),
        ));
    }
    if !is_allowed_image_extension(raw_path) {
        return Err((
            StatusCode::BAD_REQUEST,
            "背景图仅支持 png/jpg/jpeg/webp/gif/bmp 格式".to_string(),
        ));
    }

    match validate_background_image_path(path_str) {
        Ok(_) => Ok(()),
        // 若配置未改动且原图文件已被外部移走，不阻断其他无关配置的保存
        Err((StatusCode::NOT_FOUND, _)) if !changed => Ok(()),
        Err((_, msg)) => Err((StatusCode::BAD_REQUEST, msg)),
    }
}

/// 严格校验 `/api/local-file` 请求路径：canonicalize 并限制在 exe_dir 的安全资源白名单内。
fn resolve_http_local_file_path(
    exe_dir: &Path,
    requested: &str,
) -> Result<PathBuf, (StatusCode, String)> {
    if requested.is_empty() || requested.contains('\0') {
        return Err((StatusCode::BAD_REQUEST, "缺少或非法的 path 参数".to_string()));
    }

    let req_path = Path::new(requested);
    for comp in req_path.components() {
        match comp {
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err((StatusCode::FORBIDDEN, "禁止访问目录外的路径".to_string()));
            }
            Component::CurDir | Component::Normal(_) => {}
        }
    }

    let canon_exe = std::fs::canonicalize(exe_dir).map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("无法解析程序目录: {}", e),
        )
    })?;

    let canon_target = std::fs::canonicalize(canon_exe.join(req_path)).map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            (StatusCode::NOT_FOUND, "文件不存在".to_string())
        } else {
            (StatusCode::BAD_REQUEST, format!("无法解析文件路径: {}", e))
        }
    })?;

    if !canon_target.starts_with(&canon_exe) {
        return Err((StatusCode::FORBIDDEN, "路径越界，拒绝访问".to_string()));
    }
    if !canon_target.is_file() {
        return Err((StatusCode::FORBIDDEN, "仅允许读取普通文件".to_string()));
    }

    let rel = canon_target
        .strip_prefix(&canon_exe)
        .map_err(|_| (StatusCode::FORBIDDEN, "路径越界，拒绝访问".to_string()))?;

    let components: Vec<String> = rel
        .components()
        .filter_map(|c| match c {
            Component::Normal(os) => Some(os.to_string_lossy().to_ascii_lowercase()),
            _ => None,
        })
        .collect();

    let Some(first) = components.first() else {
        return Err((StatusCode::FORBIDDEN, "拒绝访问根目录".to_string()));
    };

    // 显式拒绝敏感运行时目录
    if matches!(
        first.as_str(),
        "config" | "cache" | "debug" | "logs" | "debug_exports"
    ) {
        return Err((StatusCode::FORBIDDEN, "禁止访问受保护目录".to_string()));
    }

    let allowed = if components.len() == 1 {
        first == "interface.json"
            || first.starts_with("readme")
            || first.starts_with("changelog")
    } else {
        matches!(first.as_str(), "resource" | "assets" | "docs")
    };

    if !allowed {
        return Err((StatusCode::FORBIDDEN, "文件路径不在允许的资源白名单中".to_string()));
    }

    Ok(canon_target)
}

/// GET /api/background-image
/// 读取配置中的背景图路径并返回图片二进制数据（canonicalize + 仅允许图片扩展名）
async fn handle_get_background_image(State(state): State<WebState>) -> impl IntoResponse {
    let image_path = {
        let config = state
            .app_config
            .config
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        config
            .get("settings")
            .and_then(|s| s.get("backgroundImage"))
            .and_then(|p| p.as_str())
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
    };

    let Some(path) = image_path else {
        return (StatusCode::NOT_FOUND, "未设置背景图片").into_response();
    };

    match tokio::task::spawn_blocking(move || -> Result<(&'static str, Vec<u8>), (StatusCode, String)> {
        let canonical = validate_background_image_path(&path)?;
        let data = std::fs::read(&canonical)
            .map_err(|e| (StatusCode::NOT_FOUND, format!("背景图读取失败: {}", e)))?;
        let ext = canonical
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        Ok((mime_from_extension(&ext), data))
    })
    .await
    {
        Ok(Ok((content_type, data))) => {
            (StatusCode::OK, [(header::CONTENT_TYPE, content_type)], data).into_response()
        }
        Ok(Err((status, msg))) => (status, msg).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

/// GET /api/local-file?path=relative/path
/// 代理 exe 目录下白名单内的本地资源文件（resource/、assets/、docs/、interface.json、README*、CHANGELOG*）。
async fn handle_serve_local_file(
    axum::extract::Query(params): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> impl IntoResponse {
    let file_path = match params.get("path") {
        Some(p) if !p.is_empty() => p.clone(),
        _ => return (StatusCode::BAD_REQUEST, "缺少 path 参数").into_response(),
    };

    let exe_dir = match get_exe_directory() {
        Ok(dir) => dir,
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e).into_response(),
    };

    match tokio::task::spawn_blocking(move || -> Result<(&'static str, Vec<u8>), (StatusCode, String)> {
        let resolved = resolve_http_local_file_path(&exe_dir, &file_path)?;
        let data = std::fs::read(&resolved)
            .map_err(|_| (StatusCode::NOT_FOUND, "文件不存在".to_string()))?;
        let ext = resolved
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        Ok((mime_from_extension(&ext), data))
    })
    .await
    {
        Ok(Ok((content_type, data))) => {
            (StatusCode::OK, [(header::CONTENT_TYPE, content_type)], data).into_response()
        }
        Ok(Err((status, msg))) => (status, msg).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

/// GET /api/logs — 获取所有实例的运行日志
async fn handle_get_all_logs(State(state): State<WebState>) -> impl IntoResponse {
    match state.maa_state.log_buffer.lock() {
        Ok(buffer) => Json(buffer.get_all().clone()).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

/// POST /api/logs/:id — 推送一条运行日志
async fn handle_push_log(
    State(state): State<WebState>,
    axum::extract::Path(instance_id): axum::extract::Path<String>,
    Json(entry): Json<crate::commands::types::LogEntryDto>,
) -> impl IntoResponse {
    match state.maa_state.log_buffer.lock() {
        Ok(mut buffer) => {
            buffer.push(&instance_id, entry);
            StatusCode::NO_CONTENT.into_response()
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

/// DELETE /api/logs/:id — 清空指定实例的运行日志
async fn handle_clear_instance_logs(
    State(state): State<WebState>,
    axum::extract::Path(instance_id): axum::extract::Path<String>,
) -> impl IntoResponse {
    match state.maa_state.log_buffer.lock() {
        Ok(mut buffer) => {
            buffer.clear_instance(&instance_id);
            StatusCode::NO_CONTENT.into_response()
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

/// GET /api/heartbeat
/// 轻量心跳端点，供 Web 客户端检测后端是否存活
async fn handle_heartbeat() -> impl IntoResponse {
    Json(serde_json::json!({ "ok": true })).into_response()
}

/// GET /api/system/is-elevated
/// 返回当前进程是否以管理员权限运行
async fn handle_is_elevated() -> impl IntoResponse {
    Json(serde_json::json!({
        "elevated": crate::commands::system::is_elevated(),
    }))
    .into_response()
}

/// POST /api/system/restart-as-admin
/// 以管理员权限重启应用
async fn handle_restart_as_admin(State(state): State<WebState>) -> impl IntoResponse {
    match crate::commands::system::restart_as_admin(state.app_handle) {
        Ok(()) => Json(serde_json::json!({ "ok": true })).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": e })),
        )
            .into_response(),
    }
}

async fn handle_get_account_state() -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    crate::commands::account_state::get_account_state()
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))
}

#[derive(serde::Deserialize)]
struct FishingStatsQuery {
    #[serde(rename = "accountKey")]
    account_key: Option<String>,
}

async fn handle_get_fishing_stats(
    Query(query): Query<FishingStatsQuery>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    crate::commands::fishing_stats::get_fishing_stats(query.account_key)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))
}

async fn handle_clear_fishing_stats(
    State(state): State<WebState>,
    Query(query): Query<FishingStatsQuery>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    crate::commands::fishing_stats::clear_fishing_stats(state.app_handle, query.account_key)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;
    use std::fs;

    fn make_temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "maapetit_web_server_{}_{}",
            label,
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn session_token_is_256bit_hex_and_stable() {
        let t1 = get_web_server_token();
        let t2 = get_web_server_token();
        assert_eq!(t1, t2);
        assert_eq!(t1.len(), 64);
        assert!(t1.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')));
    }

    #[test]
    fn auth_token_validation_accepts_header_bearer_query_and_rejects_invalid() {
        let expected = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

        // X-MXU-Token
        let mut headers = HeaderMap::new();
        headers.insert("x-mxu-token", HeaderValue::from_static(expected));
        assert!(is_authorized_request(&headers, None, expected));

        // Authorization: Bearer
        let mut bearer_headers = HeaderMap::new();
        bearer_headers.insert(
            header::AUTHORIZATION,
            HeaderValue::from_str(&format!("Bearer {expected}")).unwrap(),
        );
        assert!(is_authorized_request(&bearer_headers, None, expected));

        // Query param ?token=...
        let empty = HeaderMap::new();
        assert!(is_authorized_request(
            &empty,
            Some(&format!("path=resource/icon.png&token={expected}")),
            expected
        ));

        // Missing or wrong token must fail
        assert!(!is_authorized_request(&empty, None, expected));
        assert!(!is_authorized_request(&empty, Some("token=wrong"), expected));

        let mut wrong_headers = HeaderMap::new();
        wrong_headers.insert("x-mxu-token", HeaderValue::from_static("deadbeef"));
        assert!(!is_authorized_request(&wrong_headers, None, expected));
    }

    #[test]
    fn cors_and_ws_origin_allowlist_enforces_strict_origins() {
        let port = 12701;
        let lan_ip = Some("192.168.1.50");

        // Tauri desktop origins always allowed
        assert!(is_allowed_origin_impl(
            "tauri://localhost",
            Some("127.0.0.1:12701"),
            port,
            false,
            lan_ip,
            None
        ));
        assert!(is_allowed_origin_impl(
            "http://tauri.localhost",
            Some("127.0.0.1:12701"),
            port,
            false,
            lan_ip,
            None
        ));
        assert!(is_allowed_origin_impl(
            "https://tauri.localhost",
            Some("127.0.0.1:12701"),
            port,
            false,
            lan_ip,
            None
        ));

        // Localhost / 127.0.0.1 on exact bound port allowed
        assert!(is_allowed_origin_impl(
            "http://127.0.0.1:12701",
            Some("127.0.0.1:12701"),
            port,
            false,
            lan_ip,
            None
        ));
        assert!(is_allowed_origin_impl(
            "http://localhost:12701",
            Some("localhost:12701"),
            port,
            false,
            lan_ip,
            None
        ));

        // Wrong port or arbitrary internet origins rejected
        assert!(!is_allowed_origin_impl(
            "http://127.0.0.1:9999",
            Some("127.0.0.1:12701"),
            port,
            false,
            lan_ip,
            None
        ));
        assert!(!is_allowed_origin_impl(
            "https://evil.example.com",
            Some("127.0.0.1:12701"),
            port,
            true,
            lan_ip,
            None
        ));
        assert!(!is_allowed_origin_impl(
            "http://evil.example.com:12701",
            Some("evil.example.com:12701"),
            port,
            true,
            lan_ip,
            None
        ));
        assert!(!is_allowed_origin_impl(
            "null",
            Some("127.0.0.1:12701"),
            port,
            true,
            lan_ip,
            None
        ));
        // Origins with paths, trailing slashes, or queries must be rejected
        assert!(!is_allowed_origin_impl(
            "http://127.0.0.1:12701/",
            Some("127.0.0.1:12701"),
            port,
            false,
            lan_ip,
            None
        ));
        assert!(!is_allowed_origin_impl(
            "http://127.0.0.1:12701/evil",
            Some("127.0.0.1:12701"),
            port,
            false,
            lan_ip,
            None
        ));
        assert!(!is_allowed_origin_impl(
            "http://127.0.0.1:12701?a=1",
            Some("127.0.0.1:12701"),
            port,
            false,
            lan_ip,
            None
        ));

        // LAN IP allowed ONLY when allow_lan_access is true
        assert!(!is_allowed_origin_impl(
            "http://192.168.1.50:12701",
            Some("192.168.1.50:12701"),
            port,
            false,
            lan_ip,
            None
        ));
        assert!(is_allowed_origin_impl(
            "http://192.168.1.50:12701",
            Some("192.168.1.50:12701"),
            port,
            true,
            lan_ip,
            None
        ));

        // WS origin check must never bypass on missing Origin and must allow tauri://localhost
        let no_origin = HeaderMap::new();
        assert!(!is_same_origin_ws_request(&no_origin, port, false, lan_ip));

        let mut tauri_ws = HeaderMap::new();
        tauri_ws.insert(header::ORIGIN, HeaderValue::from_static("tauri://localhost"));
        tauri_ws.insert(header::HOST, HeaderValue::from_static("127.0.0.1:12701"));
        assert!(is_same_origin_ws_request(&tauri_ws, port, false, lan_ip));

        let mut evil_ws = HeaderMap::new();
        evil_ws.insert(header::ORIGIN, HeaderValue::from_static("https://evil.com"));
        evil_ws.insert(header::HOST, HeaderValue::from_static("127.0.0.1:12701"));
        assert!(!is_same_origin_ws_request(&evil_ws, port, true, lan_ip));
    }

    #[test]
    fn local_file_guard_enforces_allowlist_and_blocks_sensitive_dirs() {
        let root = make_temp_dir("local_file");
        fs::create_dir_all(root.join("resource")).unwrap();
        fs::create_dir_all(root.join("assets")).unwrap();
        fs::create_dir_all(root.join("docs")).unwrap();
        fs::create_dir_all(root.join("config")).unwrap();
        fs::create_dir_all(root.join("cache")).unwrap();
        fs::create_dir_all(root.join("debug")).unwrap();
        fs::create_dir_all(root.join("logs")).unwrap();

        fs::write(root.join("resource/icon.png"), b"png").unwrap();
        fs::write(root.join("assets/logo.svg"), b"svg").unwrap();
        fs::write(root.join("docs/manual.md"), b"doc").unwrap();
        fs::write(root.join("interface.json"), b"{}").unwrap();
        fs::write(root.join("README.md"), b"readme").unwrap();
        fs::write(root.join("CHANGELOG.md"), b"changes").unwrap();
        fs::write(root.join("config/mxu.json"), b"secret").unwrap();
        fs::write(root.join("cache/token.txt"), b"secret").unwrap();
        fs::write(root.join("debug/mxu.log"), b"log").unwrap();
        fs::write(root.join("logs/run.log"), b"log").unwrap();
        fs::write(root.join("unrelated.txt"), b"nope").unwrap();

        assert!(resolve_http_local_file_path(&root, "resource/icon.png").is_ok());
        assert!(resolve_http_local_file_path(&root, "assets/logo.svg").is_ok());
        assert!(resolve_http_local_file_path(&root, "docs/manual.md").is_ok());
        assert!(resolve_http_local_file_path(&root, "interface.json").is_ok());
        assert!(resolve_http_local_file_path(&root, "README.md").is_ok());
        assert!(resolve_http_local_file_path(&root, "CHANGELOG.md").is_ok());

        for denied in [
            "config/mxu.json",
            "cache/token.txt",
            "debug/mxu.log",
            "logs/run.log",
            "unrelated.txt",
            "../outside.txt",
            "resource/../config/mxu.json",
            "resource",
        ] {
            let err = resolve_http_local_file_path(&root, denied).unwrap_err();
            assert_eq!(err.0, StatusCode::FORBIDDEN, "expected 403 for {denied}");
        }

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn http_task_start_rejects_unlisted_agents_and_custom_cwd() {
        let root = make_temp_dir("task_start");
        let app_config = AppConfigState::default();
        *app_config.base_path.lock().unwrap() = root.to_string_lossy().to_string();
        *app_config.project_interface.lock().unwrap() = Some(serde_json::json!({
            "agent": {
                "child_exec": "./python/python.exe",
                "child_args": ["-u", "./agent/main.py"]
            }
        }));

        let allowed = AgentConfig {
            child_exec: "./python/python.exe".to_string(),
            child_args: Some(vec!["-u".to_string(), "./agent/main.py".to_string()]),
            identifier: None,
            timeout: None,
        };
        let (cwd, resolved) =
            resolve_allowed_http_task_start(&app_config, None, Some(&[allowed])).unwrap();
        assert_eq!(cwd, root.to_string_lossy());
        assert_eq!(resolved.unwrap().len(), 1);

        // Arbitrary command must be rejected with 403
        let malicious = AgentConfig {
            child_exec: "cmd.exe".to_string(),
            child_args: Some(vec!["/c".to_string(), "calc.exe".to_string()]),
            identifier: None,
            timeout: None,
        };
        let err = resolve_allowed_http_task_start(&app_config, None, Some(&[malicious]))
            .unwrap_err();
        assert_eq!(err.0, StatusCode::FORBIDDEN);

        // Tampered args on allowed binary must be rejected with 403
        let tampered_args = AgentConfig {
            child_exec: "./python/python.exe".to_string(),
            child_args: Some(vec!["-c".to_string(), "import os".to_string()]),
            identifier: None,
            timeout: None,
        };
        let err = resolve_allowed_http_task_start(&app_config, None, Some(&[tampered_args]))
            .unwrap_err();
        assert_eq!(err.0, StatusCode::FORBIDDEN);

        // Custom cwd outside base_path must be rejected with 403
        let err =
            resolve_allowed_http_task_start(&app_config, Some("C:\\Windows\\System32"), None)
                .unwrap_err();
        assert_eq!(err.0, StatusCode::FORBIDDEN);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn background_image_validation_restricts_extensions_and_traversal() {
        let root = make_temp_dir("bg_image");
        let img = root.join("wall.png");
        let txt = root.join("secret.txt");
        fs::write(&img, b"fake-png").unwrap();
        fs::write(&txt, b"secret").unwrap();

        assert!(validate_background_image_path(&img.to_string_lossy()).is_ok());
        assert_eq!(
            validate_background_image_path(&txt.to_string_lossy())
                .unwrap_err()
                .0,
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            validate_background_image_path("../wall.png")
                .unwrap_err()
                .0,
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            validate_background_image_for_config(&txt.to_string_lossy(), true)
                .unwrap_err()
                .0,
            StatusCode::BAD_REQUEST
        );

        let _ = fs::remove_dir_all(&root);
    }
}
