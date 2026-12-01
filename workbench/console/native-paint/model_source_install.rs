//! Publish verified source registrations before a project refers to their files.

use crate::file_hash::digest_hex;
use crate::glb_description::project_document;
use crate::glb_registration::register_demo_glb;
use crate::primitive_glb::write_primitive_glb;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{self, BufReader, Write};
use std::path::{Path, PathBuf};
use uuid::Uuid;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

pub(crate) struct Target {
    pub(crate) id: String,
    pub(crate) folder: PathBuf,
}

impl Target {
    fn new(data: &Path, id: String) -> Self {
        let folder = data.join("model-sources").join(&id);
        Self { id, folder }
    }

    pub(crate) fn unique(data: &Path) -> Self {
        Self::new(data, Uuid::new_v4().to_string())
    }

    pub(crate) fn document(&self, staging: &Path) -> Result<Value> {
        project_document(&self.folder, staging, &self.id)
    }

    fn install(&self, staging: &Path) -> io::Result<()> {
        let parent = self.folder.parent().expect("model-sources parent");
        fs::create_dir_all(parent)?;
        fs::rename(staging, &self.folder)
    }

    pub(crate) fn publish(
        &self,
        staging: &Path,
        value: &impl Serialize,
        mut output: impl Write,
    ) -> Result<()> {
        let bytes = serde_json::to_vec(&Installed {
            folder: &self.folder,
            value,
        })?;
        self.install(staging)?;
        if let Err(error) = output.write_all(&bytes).and_then(|()| output.flush()) {
            let _ = fs::remove_dir_all(&self.folder);
            return Err(error.into());
        }
        Ok(())
    }
}

#[derive(Serialize)]
struct Installed<'a, T> {
    folder: &'a Path,
    value: &'a T,
}

pub fn install_glb_registration(data: &Path, staging: &Path, output: impl Write) -> Result<()> {
    install_checked_glb_registration(data, staging, |_| Ok(()), output)
}

pub fn install_checked_glb_registration(
    data: &Path,
    staging: &Path,
    check: impl FnOnce(&Value) -> Result<()>,
    output: impl Write,
) -> Result<()> {
    let target = Target::unique(data);
    let document = target.document(staging)?;
    check(&document)?;
    target.publish(staging, &document, output)
}

#[derive(Deserialize)]
struct PrimitiveMetadata {
    input_sha256: String,
    source_sha256: String,
}

fn cached_primitive(target: &Target, digest: &str) -> Result<Option<Value>> {
    let file = match File::open(target.folder.join("metadata.json")) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    let metadata: PrimitiveMetadata = serde_json::from_reader(BufReader::new(file))?;
    let document = target.document(&target.folder)?;
    let source = &document["source"];
    let source_digest = source["reviewSource"]
        .as_str()
        .and_then(|path| source["files"].get(path));
    if metadata.input_sha256 != digest
        || source_digest.and_then(Value::as_str) != Some(&metadata.source_sha256)
    {
        return Err("模型模板的登记文件已改变".into());
    }
    Ok(Some(document))
}

struct PrimitiveScratch(PathBuf);

impl Drop for PrimitiveScratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub fn register_primitive(
    data: &Path,
    kind: &str,
    name: &str,
    mut output: impl Write,
) -> Result<()> {
    let mut glb = Vec::new();
    write_primitive_glb(kind, name, &mut glb)?;
    let digest = digest_hex(Sha256::digest(&glb));
    let target = Target::new(data, format!("builtin-{kind}-{digest}"));
    let document = if let Some(document) = cached_primitive(&target, &digest)? {
        document
    } else {
        let folder = data.join(format!(".primitive-registration-{}", Uuid::new_v4()));
        fs::create_dir(&folder)?;
        let scratch = PrimitiveScratch(folder);
        let input = scratch.0.join("model.glb");
        let staging = scratch.0.join("registration");
        fs::write(&input, glb)?;
        fs::create_dir(&staging)?;
        register_demo_glb(&input, &staging)?;
        let document = target.document(&staging)?;
        match target.install(&staging) {
            Ok(()) => document,
            Err(error) => cached_primitive(&target, &digest)?.ok_or(error)?,
        }
    };
    serde_json::to_writer(&mut output, &document)?;
    output.flush()?;
    Ok(())
}
