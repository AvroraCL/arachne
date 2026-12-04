//! Edit a self-contained archive without registering copies in the user's workspace.
use super::{registered_scene, scene};
use serde_json::{json, Value};
use std::{
    error::Error,
    fs,
    path::{Path, PathBuf},
};
use uuid::Uuid;

type Result<T> = std::result::Result<T, Box<dyn Error>>;

struct Scratch(PathBuf);
impl Scratch {
    fn new(parent: &Path) -> Result<Self> {
        let path = parent.join(format!(".arachne-rework-{}", Uuid::new_v4()));
        fs::create_dir(&path)?;
        Ok(Self(path))
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn restore(input: &Path, data: &Path) -> Result<String> {
    let doc = registered_scene::open(input, Some(data.to_owned()))?;
    Ok(doc["project"].as_str().ok_or("工程还原缺少 ID")?.to_owned())
}

pub fn list(input: &Path) -> Result<Value> {
    let tmp = Scratch::new(&std::env::temp_dir())?;
    let id = restore(input, &tmp.0)?;
    let mut result =
        registered_scene::edit(Some(&id), Some(tmp.0.clone()), json!({"action":"list"}))?;
    // This temporary working copy is released before the caller receives the list.
    let list = result.as_object_mut().ok_or("无效的部件清单")?;
    list.remove("project");
    list.remove("revision");
    list.insert("archive".into(), json!(input));
    Ok(result)
}

fn model(doc: &Value) -> Result<&Path> {
    Ok(Path::new(
        doc["source"]["reviewSource"]
            .as_str()
            .ok_or("工程缺少 GLB")?,
    ))
}

pub fn translate(
    input: &Path,
    output: &Path,
    names: &[String],
    delta: [f64; 3],
    reference: Option<&str>,
) -> Result<Value> {
    if output.extension().and_then(|x| x.to_str()) != Some("zip") || output.try_exists()? {
        return Err("请使用尚不存在的 .zip 输出文件".into());
    }
    let parent = output
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let tmp = Scratch::new(parent)?;
    let data = tmp.0.join("data");
    let id = restore(input, &data)?;
    let (original, _) = registered_scene::snapshot(Some(&id), Some(data.clone()))?;
    let changed = registered_scene::edit(
        Some(&id),
        Some(data.clone()),
        json!({
            "action":"translate", "names":names, "delta":delta, "reference":reference
        }),
    )?;
    let archive = tmp.0.join("edited.zip");
    scene::save(
        scene::Save {
            src: scene::Input { file: None },
            output: archive.clone(),
            replace: false,
        },
        Some(&id),
        Some(data),
    )?;
    // Use an empty registration store so this read-back has to load the output's model.
    let check = tmp.0.join("readback");
    let copied = restore(&archive, &check)?;
    let (reopened, _) = registered_scene::snapshot(Some(&copied), Some(check))?;
    if original["paint"] != reopened["paint"] {
        return Err("另存的工程涂装回读不一致".into());
    }
    let verification = arachne_paint::part_edit::verify_translation(
        model(&original)?,
        model(&reopened)?,
        names,
        serde_json::from_value(changed["worldDelta"].clone())?,
    )?;
    fs::hard_link(archive, output)?;
    Ok(
        json!({"archive":output, "source":input, "selected":names, "reference":reference, "translation":delta,
              "worldDelta":changed["worldDelta"], "units":"m","verification":verification}),
    )
}
