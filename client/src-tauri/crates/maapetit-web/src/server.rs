//! Host-owned listener and shutdown.
use super::*;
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
    pub(super) listener: TcpListener,
    pub(super) router: Router,
    pub(super) address: SocketAddr,
}

impl WebServer {
    /// A successful return guarantees the port was acquired.
    pub fn bind(
        settings: WebSettings,
        fallback: bool,
        app_config: Arc<AppConfigState>,
        maa_state: Arc<MaaState>,
        events: Arc<EventBus>,
        aggregator: Arc<AggregatorState>,
    ) -> io::Result<Self> {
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
        let router = router(WebState {
            app_config,
            maa_state,
            events,
            aggregator,
            actual_port: address.port(),
            allow_lan_access: settings.allow_lan,
        });
        log::info!("Web server listening on {address}");
        Ok(Self {
            listener,
            router,
            address,
        })
    }

    /// Start the server on the current runtime.
    pub fn spawn(self) -> ServerHandle {
        let address = self.address;
        let task = tokio::spawn(async move { axum::serve(self.listener, self.router).await });
        ServerHandle { address, task }
    }
}

/// Owns the serving task. Dropping the handle stops accepting requests.
pub struct ServerHandle {
    /// Actual bound address, including fallback.
    address: SocketAddr,
    /// Serving task retained until joined.
    task: JoinHandle<io::Result<()>>,
}
impl ServerHandle {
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
        self.task.abort();
    }
}
