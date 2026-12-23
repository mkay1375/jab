use super::*;
use std::{
    os::unix::{
        fs::{FileTypeExt, MetadataExt},
        net::UnixStream,
    },
    time::{Duration, Instant},
};
use tungstenite::{Message, WebSocket};

const TIMEOUT: Duration = Duration::from_secs(8);

pub struct Rpc {
    socket: WebSocket<UnixStream>,
    id: u64,
}

// Local database discovery never starts a process. Use only the socket
// explicitly selected for this profile, and only for project and history reads.
pub fn rpc(p: &Value) -> Result<Rpc> {
    home(p)?;
    let path = p["socket"]
        .as_str()
        .filter(|s| absolute(s))
        .map(Path::new)
        .context("Select an absolute Codex socket path.")?;
    let meta = fs::metadata(path).with_context(|| {
        format!(
            "Start the shared Codex App Server. Missing socket at {}.",
            path.display()
        )
    })?;
    // SAFETY: geteuid takes no arguments and has no preconditions.
    ensure!(
        meta.file_type().is_socket() && meta.uid() == unsafe { libc::geteuid() },
        "Expected a Unix socket owned by this user."
    );
    let stream = UnixStream::connect(path)
        .context("Could not connect to the selected shared Codex App Server.")?;
    stream.set_read_timeout(Some(TIMEOUT))?;
    stream.set_write_timeout(Some(TIMEOUT))?;
    let (socket, _) = tungstenite::client("ws://localhost/rpc", stream)
        .map_err(|e| anyhow::anyhow!("App Server WebSocket handshake failed: {e}"))?;
    let mut rpc = Rpc { socket, id: 0 };
    rpc.call("initialize",json!({"clientInfo":{"name":"jab","version":env!("CARGO_PKG_VERSION")},"capabilities":{"experimentalApi":true}}))?;
    rpc.send(json!({"method":"initialized"}))?;
    Ok(rpc)
}

impl Rpc {
    fn send(&mut self, packet: Value) -> Result<()> {
        self.socket.send(Message::text(packet.to_string()))?;
        Ok(())
    }

    pub fn call(&mut self, method: &str, params: Value) -> Result<Value> {
        ensure!(
            matches!(
                method,
                "initialize"
                    | "project/list"
                    | "thread/list"
                    | "thread/read"
                    | "thread/turns/list"
                    | "thread/attachment/list"
            ),
            "Only Codex project and history reads are supported."
        );
        self.id += 1;
        self.send(json!({"id":self.id,"method":method,"params":params}))?;
        let deadline = Instant::now() + TIMEOUT;
        loop {
            let timeout = deadline.saturating_duration_since(Instant::now());
            ensure!(!timeout.is_zero(), "Codex request timed out.");
            self.socket.get_mut().set_read_timeout(Some(timeout))?;
            let msg: Value = match self.socket.read()? {
                Message::Text(s) => serde_json::from_str(&s)?,
                Message::Binary(s) => serde_json::from_slice(&s)?,
                Message::Close(_) => bail!("Codex disconnected."),
                _ => continue,
            };
            if msg.get("method").is_some() {
                if let Some(id) = msg.get("id") {
                    self.send(json!({"id":id,"error":{"code":-32601,"message":"Interactive requests must be handled in Codex."}}))?;
                }
                continue;
            }
            if msg["id"] != self.id {
                continue;
            }
            if !msg["error"].is_null() {
                bail!(
                    "{}",
                    msg["error"]["message"]
                        .as_str()
                        .unwrap_or("Codex rejected the request.")
                );
            }
            return msg
                .get("result")
                .cloned()
                .context("Missing Codex response.");
        }
    }
}
