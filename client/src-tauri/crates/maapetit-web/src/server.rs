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
/// The only non-loopback variant owns an initialized TLS configuration.
enum Transport {
    Local,
    Lan(RustlsConfig),
}

impl Transport {
    async fn resolve(
        settings: WebSettings,
        cert: Option<std::ffi::OsString>,
        key: Option<std::ffi::OsString>,
    ) -> io::Result<Self> {
        if !settings.enabled || settings.port == 0 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "disabled listener or zero port",
            ));
        }
        if !settings.allow_lan {
            return Ok(Self::Local);
        }
        let (Some(cert), Some(key)) = (cert, key) else {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "LAN requires MAAPETIT_TLS_CERT and MAAPETIT_TLS_KEY",
            ));
        };
        let _ = rustls::crypto::ring::default_provider().install_default();
        Ok(Self::Lan(RustlsConfig::from_pem_file(cert, key).await?))
    }
    fn address(&self) -> Ipv4Addr {
        match self {
            Self::Local => Ipv4Addr::LOCALHOST,
            Self::Lan(_) => Ipv4Addr::UNSPECIFIED,
        }
    }
}

/// A bound listener with a fully configured application.
pub struct WebServer {
    restart: Arc<tokio::sync::Notify>,
    transport: Transport,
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
        let transport = Transport::resolve(
            settings,
            std::env::var_os("MAAPETIT_TLS_CERT"),
            std::env::var_os("MAAPETIT_TLS_KEY"),
        )
        .await?;
        let ip = transport.address();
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
        let restart = Arc::new(tokio::sync::Notify::new());
        let router = router(WebState {
            restart: restart.clone(),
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
            restart,
            transport,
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
            if let Transport::Lan(tls) = self.transport {
                axum_server::from_tcp_rustls(self.listener.into_std()?, tls)
                    .serve(self.router.into_make_service())
                    .await
            } else {
                axum::serve(self.listener, self.router).await
            }
        });
        ServerHandle {
            restart: self.restart,
            address,
            task,
            sessions: self.sessions,
        }
    }
}

/// Owns the serving task. Dropping the handle stops accepting requests.
pub struct ServerHandle {
    restart: Arc<tokio::sync::Notify>,
    sessions: Arc<session::Sessions>,
    /// Actual bound address, including fallback.
    address: SocketAddr,
    /// Serving task retained until joined.
    task: JoinHandle<io::Result<()>>,
}
impl ServerHandle {
    /// A successful host-controlled installation requests an orderly relaunch.
    pub fn restart_requested(&self) -> impl std::future::Future<Output = ()> + Send + 'static {
        let restart = self.restart.clone();
        async move { restart.notified().await }
    }
    /// List connected clients without their authentication credentials.
    pub fn sessions(&self) -> Vec<super::SessionInfo> {
        self.sessions.list(None)
    }
    /// Disconnect a device by its public identifier.
    pub fn revoke(&self, id: &str) {
        self.sessions.revoke(id)
    }
    /// Show only through local IPC or the controlling terminal.
    pub fn pair(&self) -> String {
        self.sessions.issue()
    }
    /// Rotate after redemption or expiry without blocking the serving task.
    pub async fn serve_terminal(&mut self, mut display: impl FnMut(String)) -> io::Result<()> {
        loop {
            display(self.pair());
            tokio::select! {
                result=&mut self.task=>return result.map_err(io::Error::other)?,
                ()=self.sessions.redeemed.notified()=>{},
                ()=tokio::time::sleep(std::time::Duration::from_secs(600))=>{},
            }
        }
    }
    /// Only report an active listener.
    pub fn listener(&self) -> Option<(u16, bool)> {
        (!self.task.is_finished())
            .then_some((self.address.port(), self.address.ip().is_unspecified()))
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

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn lan_requires_both_tls_inputs_before_binding() {
        let settings = WebSettings {
            enabled: true,
            port: DEFAULT_PORT,
            allow_lan: true,
        };
        assert!(Transport::resolve(settings, None, None).await.is_err());
        assert!(Transport::resolve(settings, Some("cert".into()), None)
            .await
            .is_err());
        assert!(Transport::resolve(settings, None, Some("key".into()))
            .await
            .is_err());
    }
    #[tokio::test]
    async fn lifecycle_shutdown_releases_listener_immediately() {
        let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, 0));
        let listener = bind_non_inheritable_listener(addr).unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = WebServer {
            restart: Arc::default(),
            listener,
            router: Router::new(),
            address: addr,
            transport: Transport::Local,
            sessions: Arc::default(),
        }
        .spawn();
        assert!(bind_non_inheritable_listener(addr).is_err());
        handle.stop().await.unwrap();
        bind_non_inheritable_listener(addr).unwrap();
    }
}
