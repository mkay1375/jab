use anyhow::{ensure, Result};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::Value;
use std::io::{Read, Write};

pub const VERSION: u32 = 2;
const LIMIT: usize = 16 * 1024 * 1024;

#[derive(Serialize, Deserialize)]
pub struct Hello {
    pub version: u32,
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "operation", content = "payload", deny_unknown_fields)]
pub enum Operation {
    Candidates,
    SelectRoot,
    IndexedHistory,
    Preview,
    Scan {
        harness: String,
        config: Value,
        page: Option<String>,
        changes: Value,
    },
    Discover {
        since: i64,
    },
    Conversation {
        thread: String,
        cursor: Option<String>,
    },
    Projects,
    Directory {
        path: String,
    },
    Pull {
        task: Value,
    },
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub version: u32,
    pub id: u64,
    pub profile: String,
    pub home: Option<String>,
    pub operation: Operation,
}

#[derive(Serialize, Deserialize)]
pub enum Failure {
    Unavailable(String),
    PermissionDenied,
    Transient,
}

#[derive(Serialize, Deserialize)]
pub struct Response {
    pub version: u32,
    pub id: u64,
    pub result: Result<Value, Failure>,
}

pub fn read<T: DeserializeOwned>(mut source: impl Read) -> Result<T> {
    let mut header = [0; 4];
    source.read_exact(&mut header)?;
    let length = u32::from_le_bytes(header) as usize;
    ensure!(length > 0 && length <= LIMIT, "Invalid WSL frame size.");
    let mut data = vec![0; length];
    source.read_exact(&mut data)?;
    Ok(serde_json::from_slice(&data)?)
}

pub fn write(mut dest: impl Write, value: &impl Serialize) -> Result<()> {
    let data = serde_json::to_vec(value)?;
    ensure!(data.len() <= LIMIT, "WSL response too large.");
    dest.write_all(&(data.len() as u32).to_le_bytes())?;
    dest.write_all(&data)?;
    dest.flush()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_bad_lengths_json_and_unsupported_operations() {
        for bytes in [
            u32::MAX.to_le_bytes().to_vec(),
            vec![1, 0, 0, 0, b'{'],
            vec![0; 4],
        ] {
            assert!(read::<Request>(&bytes[..]).is_err());
        }
        assert!(serde_json::from_str::<Operation>(r#"{"operation":"Exec"}"#).is_err());
    }
}
