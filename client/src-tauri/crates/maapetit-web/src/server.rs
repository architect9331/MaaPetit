//! Host-owned listener and shutdown.
use super::*;
use axum_server::tls_rustls::RustlsConfig;
use std::io;
use tokio::{net::TcpListener, task::JoinHandle};

/// Listen preferences before resolving host-specific policy.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WebSettings {
    /// Desktop opt-in or daemon default.
    pub enabled: bool,
    /// Preferred nonzero port.
    pub port: u16,
    /// Requested network scope.
    pub allow_lan: bool,
}
impl WebSettings {
    /// Parse preferences shared by both hosts.
    pub fn desktop(config: &serde_json::Value) -> Self {
        let settings = &config["settings"];
        Self {
            enabled: settings["webServerEnabled"].as_bool().unwrap_or(false),
            port: settings["webServerPort"]
                .as_u64()
                .and_then(|v| u16::try_from(v).ok())
                .filter(|&v| v != 0)
                .unwrap_or(DEFAULT_PORT),
            allow_lan: settings["allowLanAccess"].as_bool().unwrap_or(false),
        }
    }
}
/// A bound listener with a fully configured application.
pub struct WebServer {
    pub(super) tls: Option<RustlsConfig>,
    pub(super) sessions: Arc<session::Sessions>,
    pub(super) listener: TcpListener,
    pub(super) router: Router,
    pub(super) address: SocketAddr,
}

impl WebServer {
    /// A successful return guarantees the port was acquired.
    pub async fn bind(
        settings: WebSettings,
        fallback: bool,
        app_config: Arc<AppConfigState>,
        maa_state: Arc<MaaState>,
        events: Arc<EventBus>,
        aggregator: Arc<AggregatorState>,
    ) -> io::Result<Self> {
        let tls = if settings.allow_lan {
            let file = |name| {
                std::env::var_os(name).ok_or_else(|| {
                    io::Error::new(io::ErrorKind::InvalidInput, format!("LAN requires {name}"))
                })
            };
            let _ = rustls::crypto::ring::default_provider().install_default();
            Some(
                RustlsConfig::from_pem_file(file("MAAPETIT_TLS_CERT")?, file("MAAPETIT_TLS_KEY")?)
                    .await?,
            )
        } else {
            None
        };
        let ip = if settings.allow_lan {
            Ipv4Addr::UNSPECIFIED
        } else {
            Ipv4Addr::LOCALHOST
        };
        let mut port = settings.port;
        let end = if fallback {
            port.saturating_add(MAX_PORT_ATTEMPTS - 1)
        } else {
            port
        };
        let listener = loop {
            match bind_non_inheritable_listener(SocketAddr::from((ip, port))) {
                Ok(listener) => break listener,
                Err(e) if e.kind() == io::ErrorKind::AddrInUse && port < end => port += 1,
                Err(e) => return Err(io::Error::new(e.kind(), format!("bind {ip}:{port}: {e}"))),
            }
        };
        let address = listener.local_addr()?;
        let sessions = Arc::new(session::Sessions::default());
        let router = router(WebState {
            sessions: sessions.clone(),
            app_config,
            maa_state,
            events,
            aggregator,
            actual_port: address.port(),
            allow_lan_access: settings.allow_lan,
        });
        log::info!("Web server listening on {address}");
        Ok(Self {
            tls,
            sessions,
            listener,
            router,
            address,
        })
    }

    /// Start the server on the current runtime.
    pub fn spawn(self) -> ServerHandle {
        let address = self.address;
        let task = tokio::spawn(async move {
            if let Some(tls) = self.tls {
                axum_server::from_tcp_rustls(self.listener.into_std()?, tls)
                    .serve(self.router.into_make_service())
                    .await
            } else {
                axum::serve(self.listener, self.router).await
            }
        });
        ServerHandle {
            address,
            task,
            sessions: self.sessions,
        }
    }
}

/// Owns the serving task. Dropping the handle stops accepting requests.
pub struct ServerHandle {
    sessions: Arc<session::Sessions>,
    /// Actual bound address, including fallback.
    address: SocketAddr,
    /// Serving task retained until joined.
    task: JoinHandle<io::Result<()>>,
}
impl ServerHandle {
    /// Show only through local IPC or the controlling terminal.
    pub fn pair(&self) -> String {
        self.sessions.issue()
    }
    /// Only report an active listener.
    pub fn listener(&self) -> Option<(u16, bool)> {
        (!self.task.is_finished())
            .then_some((self.address.port(), self.address.ip().is_unspecified()))
    }
    /// Observe unexpected termination.
    pub async fn wait(&mut self) -> io::Result<()> {
        (&mut self.task).await.map_err(io::Error::other)?
    }
    /// Release the socket before the host restarts.
    pub async fn stop(mut self) -> io::Result<()> {
        self.sessions.close();
        self.task.abort();
        match (&mut self.task).await {
            Err(err) if err.is_cancelled() => Ok(()),
            Err(err) => Err(io::Error::other(err)),
            Ok(result) => result,
        }
    }
}
impl Drop for ServerHandle {
    fn drop(&mut self) {
        self.sessions.close();
        self.task.abort();
    }
}
