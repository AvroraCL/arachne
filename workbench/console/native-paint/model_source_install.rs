//! Publish verified source registrations before a project refers to their files.

use crate::file_hash::digest_hex;
use crate::glb_description::project_document;
use crate::glb_registration::{register, register_demo_glb, Config};
use crate::glb_surface_cache::{copy_directory, StageDir};
use crate::primitive_glb::write_editor_primitive_glb;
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

    fn install(&self, staging: &Path) -> Result<()> {
        let parent = self.folder.parent().expect("model-sources parent");
        fs::create_dir_all(parent)?;
        match fs::rename(staging, &self.folder) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == io::ErrorKind::CrossesDevices => {
                self.install_from_other_volume(staging, parent)
            }
            Err(error) => Err(error.into()),
        }
    }

    // The scratch directory can be on another volume. Preserve atomic publication
    // by preparing the entire registration alongside its final destination.
    fn install_from_other_volume(&self, staging: &Path, parent: &Path) -> Result<()> {
        if !fs::symlink_metadata(staging)?.is_dir()
            || parent.canonicalize()?.starts_with(staging.canonicalize()?)
        {
            return Err("模型临时目录无效".into());
        }
        let local = StageDir::create(parent, ".registration-")?;
        copy_directory(staging, &local.0)?;
        fs::rename(&local.0, &self.folder)?;
        // Scratch ownership stays with the caller if immediate cleanup fails.
        let _ = fs::remove_dir_all(staging);
        Ok(())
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
    // Keep an unused primary material for the first mesh. No placeholder
    // geometry or synthetic delete step should appear in the user's project.
    let empty = kind == "empty";
    if empty {
        let scene = serde_json::json!({
            "asset": {"version":"2.0","extras":{"arachneEmptyScene":true}},
            "scene":0, "scenes":[{"nodes":[]}], "nodes":[], "meshes":[],
            "materials":[{"name":"表面材质"}],
            "accessors":[], "bufferViews":[], "buffers":[{"byteLength":4}]
        });
        crate::glb_writer::write_glb_stream(&mut glb, &serde_json::to_vec(&scene)?, &[0; 4])?;
    } else {
        write_editor_primitive_glb(kind, name, &mut glb)?;
    }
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
        if empty {
            let mut config = Config::default();
            config.input = input;
            config.out = staging.clone();
            config.authored_topology = true;
            config.target_material = Some("表面材质".into());
            register(config)?;
        } else {
            register_demo_glb(&input, &staging)?;
        }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn refused_link_leaves_no_partial_registration() -> Result<()> {
        let root = StageDir::create(&std::env::temp_dir(), "registration-link-test-")?;
        let source = StageDir::create(&root.0, "scratch-")?;
        let target = Target::unique(&root.0);
        let parent = target.folder.parent().unwrap();
        fs::create_dir(parent)?;
        fs::write(source.0.join("model.glb"), b"model")?;
        std::os::unix::fs::symlink(&root.0, source.0.join("subtree"))?;
        assert!(target.install_from_other_volume(&source.0, parent).is_err());
        assert_eq!(fs::read_dir(parent)?.count(), 0);
        assert!(source.0.join("model.glb").is_file());
        Ok(())
    }

    #[test]
    fn cross_volume_install_publishes_the_whole_registration_or_nothing() -> Result<()> {
        let root = StageDir::create(&std::env::temp_dir(), "arachne-model-install-")?;
        let target = Target::unique(&root.0);
        let parent = target.folder.parent().unwrap();
        let staging = root.0.join("staging");
        fs::create_dir_all(staging.join("guides"))?;
        fs::write(staging.join("guides/view.png"), b"preview")?;
        fs::write(staging.join("model.glb"), b"model")?;
        fs::create_dir_all(&target.folder)?;
        fs::write(target.folder.join("model.glb"), b"existing")?;
        assert!(target.install_from_other_volume(&staging, parent).is_err());
        assert_eq!(fs::read(target.folder.join("model.glb"))?, b"existing");
        assert_eq!(fs::read(staging.join("model.glb"))?, b"model");
        assert_eq!(fs::read_dir(parent)?.count(), 1);

        let fresh = Target::unique(&root.0);
        fresh.install_from_other_volume(&staging, parent)?;
        assert_eq!(fs::read(fresh.folder.join("model.glb"))?, b"model");
        assert_eq!(fs::read(fresh.folder.join("guides/view.png"))?, b"preview");
        assert!(!staging.exists());
        assert_eq!(fs::read_dir(parent)?.count(), 2);
        Ok(())
    }
}
