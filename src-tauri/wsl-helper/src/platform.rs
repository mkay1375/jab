use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Value};
use std::{collections::HashSet, fs, path::Path};

#[path = "../../src/platform/executable.rs"]
mod executable;
pub use executable::executable;
#[path = "../../src/platform/transport.rs"]
mod transport;
pub use transport::rpc;
#[path = "../../src/platform/projects.rs"]
mod projects;
pub use projects::projects;

fn absolute(path: &str) -> bool {
    Path::new(path).is_absolute() && !path.contains('\0')
}
fn home(p: &Value) -> Result<&str> {
    p["home"]
        .as_str()
        .filter(|path| absolute(path))
        .context("Invalid Linux home.")
}
fn project_link(_: &Value, _: &str) -> Value {
    Value::Null
}
