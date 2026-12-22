//! One local request per connection. Only the desktop process opens the board.
//! Never forward OS errors, paths, or request data to stderr.
use crate::Engine;
use anyhow::{ensure, Result};
use serde_json::{json, Value};
use std::{
    io::{self, BufRead, Read, Write},
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    sync::Semaphore,
    time::timeout,
};

const REQUEST: usize = 64 * 1024;
const RESPONSE: usize = 8 * 1024 * 1024;
const IO_TIMEOUT: Duration = Duration::from_secs(5);

#[cfg(unix)]
mod local {
    use super::*;
    use std::{
        fs,
        os::unix::{
            ffi::OsStrExt,
            fs::{symlink, FileTypeExt, PermissionsExt},
        },
    };
    use tokio::net::{UnixListener, UnixStream};

    // sockaddr_un has a small path limit. A temporary private alias lets the
    // kernel resolve long application paths without moving the actual socket.
    fn address(dir: &Path) -> Result<(PathBuf, Option<tempfile::TempDir>)> {
        let path = dir.join("mcp.sock");
        if path.as_os_str().as_bytes().len() < 104 {
            return Ok((path, None));
        }
        let tmp = tempfile::Builder::new()
            .permissions(fs::Permissions::from_mode(0o700))
            .tempdir_in("/tmp")?;
        symlink(dir, tmp.path().join("d"))?;
        Ok((tmp.path().join("d/mcp.sock"), Some(tmp)))
    }

    pub struct Listener(UnixListener);
    impl Listener {
        pub fn bind(dir: &Path) -> Result<Self> {
            // The caller already holds the board's exclusive writer lock.
            let (path, _alias) = address(dir)?;
            if let Ok(metadata) = path.symlink_metadata() {
                ensure!(metadata.file_type().is_socket());
                fs::remove_file(&path)?;
            }
            let listener = UnixListener::bind(&path)?;
            fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
            Ok(Self(listener))
        }
        pub async fn accept(&mut self) -> Result<UnixStream> {
            Ok(self.0.accept().await?.0)
        }
    }

    pub async fn connect(dir: &Path) -> Result<UnixStream> {
        let (path, _alias) = address(dir)?;
        Ok(UnixStream::connect(path).await?)
    }
}

#[cfg(windows)]
mod local {
    use super::*;
    use tokio::net::windows::named_pipe::{
        ClientOptions, NamedPipeClient, NamedPipeServer, ServerOptions,
    };
    use uuid::Uuid;

    fn name(id: Uuid) -> String {
        format!(r"\\.\pipe\jab-{id}")
    }
    pub struct Listener {
        server: NamedPipeServer,
        path: String,
        nonce: Uuid,
        confirmation: Uuid,
    }
    impl Listener {
        pub fn bind(dir: &Path) -> Result<Self> {
            let id = Uuid::new_v4();
            let path = name(id);
            let server = ServerOptions::new()
                .reject_remote_clients(true)
                .first_pipe_instance(true)
                .create(&path)?;
            // Pipe names can be enumerated. Authenticate clients with a second
            // random value stored under the board directory's per-user ACL.
            let nonce = Uuid::new_v4();
            // The client must also recognize a stale name reused after quit.
            let confirmation = Uuid::new_v4();
            let mut file = tempfile::NamedTempFile::new_in(dir)?;
            file.write_all(id.as_bytes())?;
            file.write_all(nonce.as_bytes())?;
            file.write_all(confirmation.as_bytes())?;
            file.persist(dir.join("mcp.pipe"))?;
            Ok(Self {
                server,
                path,
                nonce,
                confirmation,
            })
        }
        pub async fn accept(&mut self) -> Result<NamedPipeServer> {
            loop {
                self.server.connect().await?;
                let next = ServerOptions::new()
                    .reject_remote_clients(true)
                    .create(&self.path)?;
                let mut stream = std::mem::replace(&mut self.server, next);
                let mut nonce = [0; 16];
                if matches!(
                    timeout(IO_TIMEOUT, stream.read_exact(&mut nonce)).await,
                    Ok(Ok(_))
                ) && nonce == *self.nonce.as_bytes()
                    && matches!(
                        timeout(IO_TIMEOUT, stream.write_all(self.confirmation.as_bytes())).await,
                        Ok(Ok(()))
                    )
                {
                    return Ok(stream);
                }
            }
        }
    }
    pub async fn connect(dir: &Path) -> Result<NamedPipeClient> {
        let mut file = std::fs::File::open(dir.join("mcp.pipe"))?;
        let mut id = [0; 16];
        let mut nonce = [0; 16];
        file.read_exact(&mut id)?;
        file.read_exact(&mut nonce)?;
        let mut confirmation = [0; 16];
        file.read_exact(&mut confirmation)?;
        let path = name(Uuid::from_bytes(id));
        let mut stream = loop {
            match ClientOptions::new().open(&path) {
                Ok(stream) => break stream,
                Err(e) if e.raw_os_error() == Some(231) => {
                    tokio::time::sleep(Duration::from_millis(25)).await
                }
                Err(e) => return Err(e.into()),
            }
        };
        stream.write_all(&nonce).await?;
        let mut received = [0; 16];
        stream.read_exact(&mut received).await?;
        ensure!(received == confirmation);
        Ok(stream)
    }
}

async fn read_frame(stream: &mut (impl AsyncRead + Unpin), max: usize) -> Result<Vec<u8>> {
    let n = stream.read_u32().await? as usize;
    ensure!(n <= max);
    let mut bytes = vec![0; n];
    stream.read_exact(&mut bytes).await?;
    Ok(bytes)
}
async fn write_frame(stream: &mut (impl AsyncWrite + Unpin), bytes: &[u8]) -> Result<()> {
    stream.write_u32(bytes.len().try_into()?).await?;
    stream.write_all(bytes).await?;
    Ok(())
}

async fn serve(
    mut listener: local::Listener,
    dispatch: impl Fn(Value) -> Option<Value> + Send + Sync + 'static,
) -> Result<()> {
    let dispatch = Arc::new(dispatch);
    let slots = Arc::new(Semaphore::new(4));
    loop {
        let slot = slots.clone().acquire_owned().await?;
        let mut stream = listener.accept().await?;
        let dispatch = dispatch.clone();
        tokio::spawn(async move {
            let bytes = timeout(IO_TIMEOUT, read_frame(&mut stream, REQUEST)).await??;
            let request = serde_json::from_slice(&bytes)?;
            let response = tokio::task::spawn_blocking(move || dispatch(request)).await?;
            let reply = response
                .map(|v| serde_json::to_vec(&v))
                .transpose()?
                .unwrap_or_default();
            ensure!(reply.len() <= RESPONSE);
            timeout(IO_TIMEOUT, async {
                write_frame(&mut stream, &reply).await?;
                // Avoid closing a named pipe before the peer consumes its data.
                stream.read_u8().await?;
                Ok::<_, anyhow::Error>(())
            })
            .await??;
            drop(slot);
            Ok::<_, anyhow::Error>(())
        });
    }
}
pub fn start(dir: PathBuf, engine: Arc<Engine>) {
    tauri::async_runtime::spawn(async move {
        let Ok(listener) = local::Listener::bind(&dir) else {
            eprintln!("JAB MCP transport unavailable.");
            return;
        };
        if serve(listener, move |request| super::handle(&engine, request))
            .await
            .is_err()
        {
            eprintln!("JAB MCP transport unavailable.");
        }
    });
}

async fn exchange(dir: &Path, line: &[u8]) -> Result<Option<Value>> {
    let mut stream = local::connect(dir).await?;
    write_frame(&mut stream, line).await?;
    let reply = read_frame(&mut stream, RESPONSE).await?;
    stream.write_u8(1).await?;
    if reply.is_empty() {
        return Ok(None);
    }
    Ok(Some(serde_json::from_slice(&reply)?))
}

fn error(id: Value, code: i32, message: &str) -> Value {
    json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}})
}

pub fn stdio(dir: PathBuf) -> Result<()> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    let mut input = io::stdin().lock();
    let mut output = io::stdout().lock();
    loop {
        let mut line = Vec::new();
        if input
            .by_ref()
            .take(REQUEST as u64 + 1)
            .read_until(b'\n', &mut line)?
            == 0
        {
            return Ok(());
        }
        ensure!(line.len() <= REQUEST);
        let reply = match serde_json::from_slice::<Value>(&line) {
            Err(_) => Some(error(Value::Null, -32700, "Invalid JSON.")),
            Ok(request) => match runtime
                .block_on(async { timeout(Duration::from_secs(50), exchange(&dir, &line)).await })
            {
                Ok(Ok(reply)) => reply,
                _ if request.get("id").is_none() && request.get("method").is_some() => None,
                _ => Some(error(
                    request["id"].clone(),
                    -32000,
                    "JAB unavailable. Open JAB and retry.",
                )),
            },
        };
        if let Some(reply) = reply {
            serde_json::to_writer(&mut output, &reply)?;
            output.write_all(b"\n")?;
            output.flush()?;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn private_bridge_handles_requests_notifications_and_disconnects() -> Result<()> {
        let board = tempfile::tempdir()?;
        let dir = board.path().join("long-board-directory".repeat(6));
        std::fs::create_dir(&dir)?;
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()?
            .block_on(async {
                assert!(exchange(&dir, b"{}").await.is_err());
                let listener = local::Listener::bind(&dir)?;
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    assert_eq!(
                        dir.join("mcp.sock").metadata()?.permissions().mode() & 0o777,
                        0o600
                    );
                }
                let server = tokio::spawn(serve(listener, |request| request.get("id").cloned()));
                timeout(IO_TIMEOUT, async {
                    assert_eq!(
                        exchange(&dir, br#"{"id":"demo"}"#).await?,
                        Some(json!("demo"))
                    );
                    assert_eq!(
                        exchange(&dir, br#"{"method":"notifications/initialized"}"#).await?,
                        None
                    );
                    let mut stream = local::connect(&dir).await?;
                    stream.write_u32(REQUEST as u32 + 1).await?;
                    assert!(read_frame(&mut stream, RESPONSE).await.is_err());
                    assert_eq!(exchange(&dir, br#"{"id":42}"#).await?, Some(json!(42)));
                    Ok::<_, anyhow::Error>(())
                })
                .await??;
                server.abort();
                Ok(())
            })
    }

    #[cfg(unix)]
    #[test]
    fn only_replaces_stale_socket() -> Result<()> {
        let board = tempfile::tempdir()?;
        let dir = board.path();
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()?
            .block_on(async {
                drop(local::Listener::bind(dir)?);
                drop(local::Listener::bind(dir)?);
                let path = dir.join("mcp.sock");
                std::fs::remove_file(&path)?;
                std::fs::write(&path, "keep")?;
                assert!(local::Listener::bind(dir).is_err());
                assert_eq!(std::fs::read_to_string(path)?, "keep");
                Ok(())
            })
    }
}
