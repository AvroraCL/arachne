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
    edit_archive(
        input,
        output,
        json!({"action":"translate","names":names,"delta":delta,"reference":reference}),
    )
}

pub fn edit_archive(input: &Path, output: &Path, request: Value) -> Result<Value> {
    let names: Vec<String> = serde_json::from_value(request["names"].clone())?;
    if output.extension().and_then(|x| x.to_str()) != Some("zip") {
        return Err(super::Error::new("usage", "工程输出须使用 .zip").into());
    }
    if output.try_exists()? {
        return Err(super::output_exists(output).into());
    }
    let parent = output
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let tmp = Scratch::new(parent)?;
    let data = tmp.0.join("data");
    let id = restore(input, &data)?;
    let (original, _) = registered_scene::snapshot(Some(&id), Some(data.clone()))?;
    let changed = registered_scene::edit(Some(&id), Some(data.clone()), request.clone())?;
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
    let verification = if request["action"] == "material" {
        let mut witness = arachne_paint::part_edit::verify_material(
            model(&original)?,
            model(&reopened)?,
            &names,
            &request,
        )?;
        verify_fork_paint(&original, &reopened, &changed, &request)?;
        witness["originalPaintAndMasksUnchanged"] = json!(true);
        witness
    } else {
        if original["paint"] != reopened["paint"] {
            return Err("另存的工程涂装回读不一致".into());
        }
        if request["action"] == "rotate" {
            arachne_paint::part_edit::verify_rotation(
                model(&original)?,
                model(&reopened)?,
                &names,
                request["pivot"].as_str().ok_or("缺少支点")?,
                request["axis"].as_str().ok_or("缺少轴")?,
                request["degrees"].as_f64().ok_or("缺少角度")?,
            )?
        } else {
            arachne_paint::part_edit::verify_translation(
                model(&original)?,
                model(&reopened)?,
                &names,
                serde_json::from_value(changed["worldDelta"].clone())?,
            )?
        }
    };
    fs::hard_link(archive, output)?;
    let mut result = changed;
    let receipt = result.as_object_mut().ok_or("无效的修改回执")?;
    receipt.remove("project");
    receipt.insert("archive".into(), json!(output));
    receipt.insert("source".into(), json!(input));
    receipt.insert("verification".into(), verification);
    if request["action"] == "translate" {
        receipt.insert("reference".into(), request["reference"].clone());
        receipt.insert("translation".into(), request["delta"].clone());
        receipt.insert("units".into(), json!("m"));
    }
    Ok(result)
}

fn verify_fork_paint(
    original: &Value,
    reopened: &Value,
    change: &Value,
    request: &Value,
) -> Result<()> {
    let paint = &original["paint"];
    let mut expected = paint.clone();
    for fork in change["derived"].as_array().ok_or("缺少材质派生记录")? {
        let src = fork["source"].as_str().ok_or("缺少源材质名")?;
        let dest = fork["name"].as_str().ok_or("缺少派生材质名")?;
        let primary = original["source"]["material"] == src;
        let stack = if primary {
            paint
        } else {
            &paint["textureSets"][src]
        };
        let patch = |values: &mut Value| {
            for k in ["color", "metallic", "roughness"] {
                if !request[k].is_null() {
                    // The workbench JSON serializer writes normalized channel endpoints as integers.
                    values[k] = match request[k].as_f64() {
                        Some(0.0) => json!(0),
                        Some(1.0) => json!(1),
                        _ => request[k].clone(),
                    };
                }
            }
        };
        if stack["layers"].as_array().is_some_and(|l| !l.is_empty())
            || !stack["materialGraph"].is_null()
        {
            let mut copy = json!({"base":stack["base"],"layers":stack["layers"]});
            if !stack["materialGraph"].is_null() {
                copy["materialGraph"] = stack["materialGraph"].clone();
            }
            patch(&mut copy["base"]);
            expected["textureSets"][dest] = copy;
        }
        let overrides = &paint["sourceMaterials"][src];
        if primary || !overrides.is_null() {
            let mut values = json!({});
            if primary {
                for k in ["color", "metallic", "roughness"] {
                    if !paint["base"][k].is_null() {
                        values[k] = paint["base"][k].clone();
                    }
                }
            }
            if let Some(entries) = overrides.as_object() {
                for (k, v) in entries {
                    values[k] = v.clone();
                }
            }
            patch(&mut values);
            expected["sourceMaterials"][dest] = values;
        }
    }
    if expected != reopened["paint"] {
        return Err("派生槽或原工程涂装与预期不一致".into());
    }
    Ok(())
}
