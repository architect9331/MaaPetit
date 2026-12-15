//! One-use pairing secrets and revocable browser sessions.
use super::*;
use std::{collections::HashMap, sync::Mutex, time::Duration};
use subtle::ConstantTimeEq;
use tokio::{sync::watch, time::Instant};

/// A session expires even while the WebSocket is busy.
#[derive(Clone)]
pub(super) struct Lease {
    until: Instant,
    revoked: watch::Receiver<()>,
    renewal: watch::Sender<Option<(String, Instant)>>,
}
impl Lease {
    pub fn renew(&self, run: String) {
        self.renewal.send_replace(Some((run, Instant::now())));
    }

    pub async fn preparation_expired(self, run: String) {
        // Background tabs can throttle timers to once a minute.
        const TTL: Duration = Duration::from_secs(90);
        let mut heartbeat = self.renewal.subscribe();
        let mut deadline = Instant::now() + TTL;
        let expired = self.expired();
        tokio::pin!(expired);
        loop {
            tokio::select! {
                ()=&mut expired=>return,
                ()=tokio::time::sleep_until(deadline)=>return,
                update=heartbeat.changed()=>{
                    if update.is_err(){return;}
                    if let Some((id,at))=&*heartbeat.borrow_and_update(){
                        if id==&run && *at<deadline {deadline=*at+TTL;}
                    }
                }
            }
        }
    }

    /// Sender drop revokes all open sockets for this session.
    pub async fn expired(mut self) {
        tokio::select! { _=self.revoked.changed()=>{}, _=tokio::time::sleep_until(self.until)=>{} }
    }
}
/// Only the owning host may issue a new pairing code.
#[derive(Default)]
pub(super) struct Sessions {
    registry: Mutex<Registry>,
    /// Wakes the terminal host to provide the next one-use pairing code.
    pub redeemed: tokio::sync::Notify,
}

#[derive(Default)]
struct Registry {
    pair: Option<(String, Instant)>,
    active: HashMap<String, Active>,
    failures: u8,
    cooldown: Option<Instant>,
    closed: bool,
}

/// Internal revocation key is independent of the bearer credential.
struct Active {
    id: String,
    until: Instant,
    device: String,
    tx: watch::Sender<()>,
    renewal: watch::Sender<Option<(String, Instant)>>,
}

/// Desktop snapshot. The pairing secret is only returned once by pair_web.
#[derive(Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSnapshot {
    pub devices: Vec<SessionInfo>,
    pub pairing_seconds_left: Option<u64>,
}

/// Non-secret device metadata for authenticated administration.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    id: String,
    device: String,
    current: bool,
    seconds_left: u64,
}

/// Randomness comes from the operating system.
fn secret() -> String {
    use rand::RngCore;
    let mut bytes = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    use base64::Engine;
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}
impl Sessions {
    /// Invalidate the previous unused code.
    pub fn issue(&self) -> String {
        let code = secret();
        self.registry
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .pair = Some((code.clone(), Instant::now() + Duration::from_secs(600)));
        code
    }
    /// Close existing sockets and deny further requests during shutdown.
    pub fn close(&self) {
        let mut state = self
            .registry
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        state.closed = true;
        state.pair = None;
        state.active.clear();
    }
    /// Expired sessions are pruned without disclosing bearer keys.
    pub(super) fn list(&self, caller: Option<&str>) -> SessionSnapshot {
        let mut state = self
            .registry
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let now = Instant::now();
        state.active.retain(|_, v| v.until > now);
        let mut visible: Vec<_> = state
            .active
            .iter()
            .map(|(key, v)| SessionInfo {
                id: v.id.clone(),
                device: v.device.clone(),
                current: Some(key.as_str()) == caller,
                seconds_left: (v.until - now).as_secs(),
            })
            .collect();
        visible.sort_by_key(|v| v.seconds_left);
        SessionSnapshot {
            devices: visible,
            pairing_seconds_left: state.pair.as_ref().and_then(|(_, until)| {
                until.checked_duration_since(now).map(|time| time.as_secs())
            }),
        }
    }
    /// Dropping the sender also closes existing WebSocket leases.
    pub(super) fn revoke(&self, id: &str) {
        let mut state = self
            .registry
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        state.active.retain(|_, v| id != "all" && v.id != id);
    }
    fn redeem(&self, code: &str, device: &str) -> Option<String> {
        let mut state = self.registry.lock().ok()?;
        if state
            .cooldown
            .is_some_and(|deadline| deadline > Instant::now())
        {
            return None;
        }
        let (expected, until) = state.pair.as_ref()?;
        let now = Instant::now();
        if state.closed || now >= *until || !bool::from(expected.as_bytes().ct_eq(code.as_bytes()))
        {
            state.failures += 1;
            if state.failures >= 10 {
                state.failures = 0;
                state.cooldown = Some(now + Duration::from_secs(5));
            }
            return None;
        }
        state.failures = 0;
        state.cooldown = None;
        state.pair = None;
        self.redeemed.notify_one();
        state.active.retain(|_, v| v.until > now);
        let session = secret();
        state.active.insert(
            session.clone(),
            Active {
                id: secret(),
                device: device.chars().take(128).collect(),
                until: now + Duration::from_secs(43200),
                tx: watch::channel(()).0,
                renewal: watch::channel(None).0,
            },
        );
        Some(session)
    }
    fn lease(&self, key: &str) -> Option<Lease> {
        let state = self.registry.lock().ok()?;
        let Active {
            until, tx, renewal, ..
        } = state.active.get(key)?;
        (Instant::now() < *until).then(|| Lease {
            until: *until,
            revoked: tx.subscribe(),
            renewal: renewal.clone(),
        })
    }
}

/// Non-browser clients can present the same revocable session as a bearer credential.
fn credential(headers: &HeaderMap) -> Option<&str> {
    if let Some(value) = headers.get(header::AUTHORIZATION) {
        return value.to_str().ok()?.strip_prefix("Bearer ");
    }
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(';'))
        .find_map(|s| s.trim().strip_prefix("maapetit_session="))
}
/// Reject requests before any business extractor runs.
pub(super) async fn require(
    State(state): State<WebState>,
    mut request: Request,
    next: Next,
) -> axum::response::Response {
    let key = credential(request.headers());
    let Some(lease) = key.and_then(|key| state.sessions.lease(key)) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    request.extensions_mut().insert(lease);
    let mut response = next.run(request).await;
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}
/// Pairing is deliberately separate from protected business routes.
pub(super) async fn login(
    State(state): State<WebState>,
    headers: HeaderMap,
    Json(code): Json<String>,
) -> axum::response::Response {
    let Some(key) = state.sessions.redeem(
        &code,
        headers
            .get(header::USER_AGENT)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("API"),
    ) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    let cookie = format!(
        "maapetit_session={key}; HttpOnly; SameSite=Strict; Path=/api; Max-Age=43200"
    );
    (StatusCode::NO_CONTENT, [(header::SET_COOKIE, cookie)]).into_response()
}
/// List active browsers, including the caller.
pub(super) async fn list(State(state): State<WebState>, headers: HeaderMap) -> impl IntoResponse {
    Json(state.sessions.list(credential(&headers)).devices)
}

#[derive(serde::Deserialize)]
pub(super) struct Revocation {
    id: String,
}

/// Remove one device or all sessions without issuing a new credential.
pub(super) async fn revoke(
    State(state): State<WebState>,
    Json(target): Json<Revocation>,
) -> StatusCode {
    state.sessions.revoke(&target.id);
    StatusCode::NO_CONTENT
}

/// Revoke the current browser session, including upgraded connections.
pub(super) async fn logout(State(state): State<WebState>, headers: HeaderMap) -> impl IntoResponse {
    if let (Some(key), Ok(mut registry)) = (credential(&headers), state.sessions.registry.lock()) {
        registry.active.remove(key);
    }
    (
        StatusCode::NO_CONTENT,
        [(
            header::SET_COOKIE,
            "maapetit_session=; HttpOnly; SameSite=Strict; Path=/api; Max-Age=0",
        )],
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use tower::ServiceExt;

    #[tokio::test(start_paused = true)]
    async fn only_the_original_session_and_run_extend_preparation() {
        let sessions = Sessions::default();
        let connect = || {
            let key = sessions.redeem(&sessions.issue(), "test").unwrap();
            sessions.lease(&key).unwrap()
        };
        let owner = connect();
        let other = connect();
        let start = Instant::now();
        let timeout = owner.clone().preparation_expired("run".into());
        let heartbeat = async {
            tokio::time::sleep(Duration::from_secs(60)).await;
            owner.renew("run".into());
            tokio::time::sleep(Duration::from_secs(60)).await;
            owner.renew("previous".into());
            other.renew("run".into());
        };
        tokio::join!(timeout, heartbeat);
        assert_eq!(start.elapsed().as_secs(), 150);
    }

    #[tokio::test]
    async fn lan_http_pairing_accepts_default_port_and_issues_a_browser_cookie() {
        let sessions = Arc::new(Sessions::default());
        let mut state = state(sessions.clone());
        state.allow_lan_access = true;
        state.actual_port = 80;
        let request = axum::http::Request::post("/api/session/pair")
            .header("host", "192.168.1.50")
            .header("origin", "http://192.168.1.50")
            .header("content-type", "application/json")
            .body(Body::from(serde_json::to_string(&sessions.issue()).unwrap()))
            .unwrap();
        let response = router(state).oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::NO_CONTENT);
        let cookie = response.headers()["set-cookie"].to_str().unwrap();
        assert!(cookie.contains("HttpOnly; SameSite=Strict; Path=/api"));
        assert!(!cookie.contains("Secure"));
    }

    #[tokio::test]
    async fn http2_reaches_session_authentication() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let sessions = Arc::new(Sessions::default());
        let key = sessions.redeem(&sessions.issue(), "browser").unwrap();
        let mut state = state(sessions);
        state.actual_port = addr.port();
        state.allow_lan_access = true;
        let server = tokio::spawn(async move { axum::serve(listener, router(state)).await });
        let client = reqwest::Client::builder()
            .no_proxy()
            .http2_prior_knowledge()
            .timeout(std::time::Duration::from_secs(5))
            .build()
            .unwrap();
        let url = format!("http://{addr}/api/heartbeat");
        let response = client.get(&url).send().await.unwrap();
        assert_eq!(response.version(), reqwest::Version::HTTP_2);
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        let response = client
            .get(url)
            .header("cookie", format!("maapetit_session={key}"))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        server.abort();
    }

    fn state(sessions: Arc<Sessions>) -> WebState {
        WebState {
            restart: Arc::default(),
            sessions,
            actual_port: 12701,
            allow_lan_access: false,
            app_config: Arc::new(AppConfigState::open(
                std::path::Path::new("missing"),
                std::path::Path::new("missing"),
            )),
            maa_state: Arc::default(),
            events: Arc::new(EventBus::new(16)),
            aggregator: Arc::new(AggregatorState::new(None).unwrap()),
        }
    }

    #[tokio::test]
    async fn http2_uses_authority_and_all_cookie_fields() {
        let sessions = Arc::new(Sessions::default());
        let key = sessions.redeem(&sessions.issue(), "browser").unwrap();
        let mut state = state(sessions);
        state.allow_lan_access = true;
        let api = router(state);
        let request = |host: Option<&str>| {
            let mut builder = axum::http::Request::builder()
                .version(axum::http::Version::HTTP_2)
                .uri("https://127.0.0.1:12701/api/heartbeat")
                .header("origin", "https://127.0.0.1:12701")
                .header("cookie", "other=1")
                .header("cookie", format!("maapetit_session={key}"));
            if let Some(host) = host {
                builder = builder.header("host", host);
            }
            builder.body(Body::empty()).unwrap()
        };
        let response = api.clone().oneshot(request(None)).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response.headers()["access-control-allow-origin"],
            "https://127.0.0.1:12701"
        );
        let response = api.oneshot(request(Some("localhost:12701"))).await.unwrap();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn pairing_is_single_use_and_revocation_ends_leases() {
        let sessions = Arc::new(Sessions::default());
        let api = router(state(sessions.clone()));
        for &(method, path) in ENDPOINTS.iter().chain(maa::ENDPOINTS) {
            let route = path
                .replace(":id", "test")
                .replace(":task_id", "42")
                .replace(":hold_id", "42");
            let request = axum::http::Request::builder()
                .method(method.to_ascii_uppercase().as_str())
                .uri(format!("/api{route}"))
                .header("host", "127.0.0.1:12701")
                .body(Body::empty())
                .unwrap();
            assert_eq!(
                api.clone().oneshot(request).await.unwrap().status(),
                StatusCode::UNAUTHORIZED,
                "{route}"
            );
        }
        let code = sessions.issue();
        assert!(sessions.list(None).pairing_seconds_left.is_some());
        let key = sessions.redeem(&code, "browser").unwrap();
        assert!(sessions.list(None).pairing_seconds_left.is_none());
        assert!(sessions.redeem(&code, "browser").is_none());
        let lease = sessions.lease(&key).unwrap();
        for path in [
            "/api/local-file?path=interface.json",
            "/api/restart-as-admin",
        ] {
            let request = axum::http::Request::builder()
                .uri(path)
                .header("host", "127.0.0.1:12701")
                .header("cookie", format!("maapetit_session={key}"))
                .body(Body::empty())
                .unwrap();
            assert_eq!(
                api.clone().oneshot(request).await.unwrap().status(),
                StatusCode::NOT_FOUND
            );
        }
        let request = axum::http::Request::builder()
            .method("DELETE")
            .uri("/api/session")
            .header("host", "127.0.0.1:12701")
            .header("cookie", format!("maapetit_session={key}"))
            .body(Body::empty())
            .unwrap();
        assert_eq!(
            api.oneshot(request).await.unwrap().status(),
            StatusCode::NO_CONTENT
        );
        tokio::time::timeout(Duration::from_secs(1), lease.expired())
            .await
            .unwrap();
        assert!(sessions.lease(&key).is_none());
    }

    #[tokio::test]
    async fn revoke_one_device_without_disclosing_keys_or_disconnecting_neighbors() {
        let sessions = Sessions::default();
        let first = sessions.redeem(&sessions.issue(), "one").unwrap();
        let second = sessions.redeem(&sessions.issue(), "two").unwrap();
        let visible = sessions.list(Some(&first)).devices;
        assert!(!serde_json::to_string(&visible).unwrap().contains(&first));
        let lease = sessions.lease(&first).unwrap();
        sessions.revoke(&visible.iter().find(|v| v.current).unwrap().id);
        tokio::time::timeout(Duration::from_secs(1), lease.expired())
            .await
            .unwrap();
        assert!(sessions.lease(&first).is_none());
        assert!(sessions.lease(&second).is_some());
        sessions.revoke("all");
        assert!(sessions.list(None).devices.is_empty());
    }
}
