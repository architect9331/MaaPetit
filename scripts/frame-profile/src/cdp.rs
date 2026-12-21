//! Stream Chromium's original Perfetto packets, plus a sampled V8 profile.
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{
    fs::File,
    io::{BufWriter, Write},
    net::TcpStream,
    path::Path,
    process::Command,
};
use tungstenite::{Message, WebSocket, connect, stream::MaybeTlsStream};

#[derive(Deserialize)]
struct Target {
    #[serde(rename = "webSocketDebuggerUrl")]
    url: Option<String>,
    #[serde(default, rename = "type")]
    kind: String,
}
#[derive(Deserialize)]
struct Reply {
    id: Option<u64>,
    result: Option<Value>,
    error: Option<Value>,
    method: Option<String>,
    params: Option<Value>,
}

/// A dedicated connection to the profiled WebView.
pub struct Page(WebSocket<MaybeTlsStream<TcpStream>>);
impl Page {
    pub fn open(port: u16) -> Result<Self> {
        let output = Command::new("curl.exe")
            .args([
                "-fsS",
                "--noproxy",
                "*",
                &format!("http://127.0.0.1:{port}/json/list"),
            ])
            .output()?;
        let targets: Vec<Target> = serde_json::from_slice(&output.stdout)?;
        let url = targets
            .into_iter()
            .find(|t| t.kind == "page")
            .and_then(|t| t.url)
            .context("no WebView page")?;
        ensure!(
            url.starts_with(&format!("ws://127.0.0.1:{port}/")),
            "expected local CDP target"
        );
        Ok(Self(connect(url)?.0))
    }
    fn read(&mut self) -> Result<Reply> {
        loop {
            if let Message::Text(s) = self.0.read()? {
                return Ok(serde_json::from_str(&s)?);
            }
        }
    }
    /// One request at a time. Ignore unrelated CDP notifications.
    fn call(&mut self, method: &str, params: Value) -> Result<Value> {
        self.0.send(Message::text(
            json!({"id":1,"method":method,"params":params}).to_string(),
        ))?;
        loop {
            let r = self.read()?;
            if r.id == Some(1) {
                ensure!(r.error.is_none(), "{method}: {:?}", r.error);
                return r.result.context("missing result");
            }
        }
    }
    pub fn eval<T: DeserializeOwned>(&mut self, expr: &str) -> Result<T> {
        let result = self.call(
            "Runtime.evaluate",
            json!({"expression":expr,"returnByValue":true,"awaitPromise":true}),
        )?;
        ensure!(
            result.get("exceptionDetails").is_none(),
            "JS failed: {result}"
        );
        Ok(serde_json::from_value(result["result"]["value"].clone())?)
    }
    pub fn start(&mut self, timing_only: bool, stall_ms: Option<u8>) -> Result<()> {
        if !timing_only {
            self.call("Profiler.enable", json!({}))?;
            self.call("Profiler.setSamplingInterval", json!({"interval":500}))?;
            self.call("Profiler.start", json!({}))?;
        }
        let categories = if timing_only {
            "-*,cc,viz,graphics.pipeline,benchmark,blink.user_timing,devtools.timeline,disabled-by-default-devtools.timeline.frame"
        } else {
            "devtools.timeline,disabled-by-default-devtools.timeline,disabled-by-default-devtools.timeline.frame,blink.user_timing,cc,viz,benchmark,graphics.pipeline,gpu,skia,disabled-by-default-gpu.service,disabled-by-default-skia"
        };
        self.call("Tracing.start", json!({
            "categories": categories,
            "transferMode":"ReturnAsStream","streamFormat":"proto","bufferUsageReportingInterval":500
        }))?;
        // Delay one resize callback, leaving all subsequent frames free to recover.
        self.eval::<()>(&format!(
            r#"(() => {{
            let remaining = 32;
            window.__mpMeasureWidth = () => {{
                performance.mark('Viewport ' + innerWidth);
                if (--remaining === 0 && {0} > 0) {{
                    performance.mark('Stall start');
                    const end = performance.now() + {0};
                    while (performance.now() < end) {{}}
                    performance.mark('Stall end');
                }}
            }};
            addEventListener('resize', window.__mpMeasureWidth);
        }})()"#,
            stall_ms.unwrap_or_default()
        ))?;
        Ok(())
    }
    pub fn stop(&mut self, dir: &Path, timing_only: bool) -> Result<()> {
        self.eval::<()>("removeEventListener('resize',window.__mpMeasureWidth);delete window.__mpMeasureWidth;void 0")?;
        if !timing_only {
            let js = self.call("Profiler.stop", json!({}))?;
            serde_json::to_writer(
                BufWriter::new(File::create(dir.join("js.cpuprofile"))?),
                &js["profile"],
            )?;
        }
        self.call("Tracing.end", json!({}))?;
        let done = loop {
            let msg = self.read()?;
            if msg.method.as_deref() == Some("Tracing.tracingComplete") {
                break msg.params.context("missing trace metadata")?;
            }
        };
        ensure!(
            done["dataLossOccurred"] != true,
            "Chromium trace overflowed"
        );
        let stream = done["stream"].as_str().context("missing trace stream")?;
        let mut output = BufWriter::new(File::create(dir.join("webview.pftrace"))?);
        loop {
            let chunk = self.call("IO.read", json!({"handle":stream,"size":1048576}))?;
            ensure!(chunk["base64Encoded"] == true, "expected binary trace");
            output.write_all(&STANDARD.decode(chunk["data"].as_str().context("no data")?)?)?;
            if chunk["eof"] == true {
                break;
            }
        }
        output.flush()?;
        self.call("IO.close", json!({"handle":stream}))?;
        Ok(())
    }
}
