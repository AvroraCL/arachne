//! Generate, verify, and publish the native demo project template.

use crate::demo_glb::write_demo_glb;
use crate::glb_description::describe_portable_demo;
use crate::glb_registration::register_demo_glb;
use crate::glb_surface_cache::{read_json, write_json, StageDir};
use serde_json::{json, Value};
use std::{fs, io, path::Path};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
pub(crate) const DEMO_ID: &str = "d79dcdd3-fd07-4482-842e-1aba21cf2332";

fn build(parent: &Path, directory: &Path, updated: &str) -> Result<()> {
    let stage = StageDir::create(parent, ".demo-staging-")?;
    let input = stage.0.join("demo.glb");
    let registration = stage.0.join("registration");
    fs::create_dir(&registration)?;
    write_demo_glb(&input)?;
    register_demo_glb(&input, &registration)?;
    let (source, base) = describe_portable_demo(&registration)?;
    let base: Value = serde_json::from_str(base.get())?;
    write_json(
        &registration.join("project.json"),
        json!({
            "id": DEMO_ID, "schemaVersion": 1, "workflowType": "pbr_paint",
            "name": "示例模型 · PBR 涂装", "revision": 0, "updated": updated,
            "canvas": {"width": 4096, "height": 4096}, "source": source,
            "layers": [], "assets": {}, "fonts": {}, "guides": {},
            "basecoat": {"color": base["color"]}, "paint": {"base": base, "layers": [], "assets": {}}
        }),
    )?;
    if let Err(error) = fs::rename(registration, directory) {
        // Another release build may have just published the same template.
        if !directory.join("project.json").is_file() {
            return Err(error.into());
        }
    }
    Ok(())
}

pub(crate) fn read_native_demo(parent: &Path, updated: &str) -> Result<Value> {
    let directory = parent.join(".demo-native");
    let file = directory.join("project.json");
    let document: Value = match read_json(&file) {
        Ok(document) => document,
        Err(error)
            if error
                .downcast_ref::<io::Error>()
                .is_some_and(|error| error.kind() == io::ErrorKind::NotFound) =>
        {
            build(parent, &directory, updated)?;
            read_json(&file)?
        }
        Err(error) => return Err(error),
    };
    let (source, _) = describe_portable_demo(&directory)?;
    if document["id"] != DEMO_ID || document["revision"] != 0 || document["source"] != source {
        return Err("原生示例模型或登记文件发生变化，请使用干净副本重新生成".into());
    }
    Ok(document)
}

pub fn native_demo_template(parent: &Path, updated: &str, output: impl io::Write) -> Result<()> {
    serde_json::to_writer(output, &read_native_demo(parent, updated)?)?;
    Ok(())
}
