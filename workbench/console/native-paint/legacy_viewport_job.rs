//! Prepare and clean the working directory for a single legacy viewport job.

use crate::{
    glb_surface_cache::write_json, legacy_topology::publish_topology,
    legacy_viewport::publish_viewport,
};
use serde::Deserialize;
use serde_json::json;
use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Request {
    Viewport {
        source: PathBuf,
        source_sha256: String,
        material: String,
        destination: PathBuf,
    },
    Topology {
        source: PathBuf,
        source_sha256: String,
        baseline: PathBuf,
        model_sha256: String,
        out: PathBuf,
    },
}

pub struct LegacyViewportJob {
    scratch: PathBuf,
    config: PathBuf,
    topology: bool,
}

impl LegacyViewportJob {
    pub fn prepare(request: &str) -> Result<Self> {
        let request: Request = serde_json::from_str(request)?;
        let (parent, prefix) = match &request {
            Request::Viewport { destination, .. } => (destination.as_path(), "viewport"),
            Request::Topology { out, .. } => (out.parent().ok_or("原拓扑路径无效")?, "topology"),
        };
        // Staging beside the destination permits publishing by rename.
        let nonce = SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos();
        let scratch = parent.join(format!(".legacy-{prefix}-{}-{nonce}", std::process::id()));
        fs::create_dir(&scratch)?;
        let job = Self {
            config: scratch.join("input.json"),
            scratch,
            topology: matches!(&request, Request::Topology { .. }),
        };
        let settings = match request {
            Request::Viewport {
                source,
                source_sha256,
                material,
                destination,
            } => json!({
                "source": source, "sourceSha256": source_sha256, "material": material,
                "out": job.scratch, "destination": destination
            }),
            Request::Topology {
                source,
                source_sha256,
                baseline,
                model_sha256,
                out,
            } => json!({
                "source": source, "sourceSha256": source_sha256, "baseline": baseline,
                "modelSha256": model_sha256, "annotated": job.scratch.join("annotated.glb"), "out": out
            }),
        };
        write_json(&job.config, settings)?;
        Ok(job)
    }

    pub fn config(&self) -> &Path {
        &self.config
    }

    pub fn finish(&self, before_publish: impl FnOnce() -> io::Result<()>) -> Result<()> {
        if self.topology {
            publish_topology(&self.config, before_publish)
        } else {
            publish_viewport(&self.config, before_publish)
        }
    }
}

impl Drop for LegacyViewportJob {
    fn drop(&mut self) {
        if let Err(error) = fs::remove_dir_all(&self.scratch) {
            if error.kind() != io::ErrorKind::NotFound {
                let _ = writeln!(io::stderr().lock(), "无法清理旧视口临时文件：{error}");
            }
        }
    }
}
