//! Edit a self-contained archive without registering copies in the user's workspace.
use super::{registered_scene, scene};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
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
    let mut result =
        arachne_paint::restore_archive::list_archive_parts(input, &tmp.0.join("checked"))?;
    result["archive"] = json!(input);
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

pub(super) fn archive_status() -> Value {
    json!({"mode":"archive","published":false,"hint":"已另存工程文件。请在工作台打开这个文件，原窗口不会自动切换。"})
}

pub fn edit_archive(input: &Path, output: &Path, request: Value) -> Result<Value> {
    let names: Vec<String> = serde_json::from_value(request["names"].clone())?;
    if !super::is_project_archive(output) {
        return Err(super::Error::new("usage", "工程输出须使用 .arcd 或 .zip").into());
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
    let (mut original, _) = registered_scene::snapshot(Some(&id), Some(data.clone()))?;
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
    if original["paint"]["surfaceBindings"]
        .get("original")
        .is_some()
    {
        let sha = model_digest(&original)?.to_owned();
        if model_digest(&reopened)? != sha
            && !reopened["source"]["history"]
                .as_array()
                .is_some_and(|items| items.iter().any(|id| id == &sha))
        {
            return Err("工程回读缺少笔触所用的历史模型".into());
        }
        arachne_paint::pin_verified_surfaces(&mut original["paint"], &reopened["paint"], &sha)?;
    }
    rekey_transform_locks(&mut original, &reopened)?;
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
        if request["action"] == "resize" {
            let mut bytes = Vec::new();
            arachne_paint::part_edit::run(
                model(&reopened)?,
                Path::new(""),
                br#"{"action":"design"}"#.as_slice(),
                &mut bytes,
            )?;
            let design: Value = serde_json::from_slice(&bytes)?;
            let part = design["parts"]
                .as_array()
                .and_then(|parts| parts.iter().find(|p| p["id"] == changed["after"]["id"]))
                .ok_or("回读缺少参数部件")?;
            if !arachne_paint::equal_json_values(part, &changed["after"]) {
                return Err("尺寸或变换回读不一致".into());
            }
            json!({"geometry":true,"paint":true})
        } else if request["action"] == "rotate" {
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
    receipt.insert("follow".into(), archive_status());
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

fn model_digest(doc: &Value) -> Result<&str> {
    let src = &doc["source"];
    let path = src["reviewSource"].as_str().ok_or("工程缺少 GLB")?;
    Ok(src["files"][path].as_str().ok_or("无法核对原模型版本")?)
}

// The editor scopes transform locks to the model digest. A GLB edit
// changes this namespace even when the locked node itself was untouched.
// Only re-key existing locks. The complete paint comparison below catches
// missing masks, changed bits, moved node IDs and any unexpected new locks.
fn rekey_transform_locks(original: &mut Value, reopened: &Value) -> Result<()> {
    if original["paint"]["sceneCollections"]["transformLocks"].is_null() {
        return Ok(());
    }
    let old = format!("{}:", model_digest(original)?);
    let new = model_digest(reopened)?;
    let locks = original["paint"]["sceneCollections"]["transformLocks"]
        .as_object_mut()
        .ok_or("变换锁记录无效")?;
    for (key, value) in std::mem::take(locks) {
        let target = match key.strip_prefix(&old) {
            Some(id) => format!("{new}:{id}"),
            None => key,
        };
        if locks.insert(target, value).is_some() {
            return Err("模型版本的变换锁存在冲突".into());
        }
    }
    Ok(())
}

// Keep the witness independent from the editor. Tile histories sign the
// material name as part of the JSON tuple in uv-tile-transfer.mjs.
fn tile_checksum(row: &Value) -> Result<String> {
    let bytes = serde_json::to_vec(
        &[
            "tileMaterial",
            "tile",
            "side",
            "from",
            "at",
            "assets",
            "current",
        ]
        .map(|key| &row[key]),
    )?;
    Ok(arachne_paint::file_hash::digest_hex(Sha256::digest(bytes)))
}

fn append_origins(paint: &mut Value, src: &str, dest: &str, tile: bool) -> Result<()> {
    let Some(rows) = paint.get_mut("uvTransfers").and_then(Value::as_array_mut) else {
        return Ok(());
    };
    let field = if tile { "tileMaterial" } else { "material" };
    for i in 0..rows.len() {
        if rows[i][field] != src {
            continue;
        }
        let mut copy = rows[i].clone();
        copy[field] = json!(dest);
        if tile {
            if rows[i]["checksum"] == tile_checksum(&rows[i])? {
                copy["checksum"] = json!(tile_checksum(&copy)?);
            } else if let Some(row) = copy.as_object_mut() {
                row.remove("checksum");
            }
        }
        rows.push(copy);
    }
    Ok(())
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
        if stack["layers"].as_array().is_some_and(|layers| {
            !primary
                || !layers.is_empty()
                || !stack["materialGraph"].is_null()
                || !stack["baseChannels"].is_null()
        }) {
            let mut copy = json!({"base":stack["base"],"layers":stack["layers"]});
            for layer in copy["layers"].as_array_mut().ok_or("材质层列表无效")? {
                layer
                    .as_object_mut()
                    .ok_or("材质层无效")?
                    .remove("instanceId");
            }
            for key in ["materialGraph", "baseChannels"] {
                if !stack[key].is_null() {
                    copy[key] = stack[key].clone();
                }
            }
            patch(&mut copy["base"]);
            expected["textureSets"][dest] = copy;
            append_origins(&mut expected, src, dest, false)?;
        }
        if let Some(layout) = paint["textureLayout"].get(src) {
            expected["textureLayout"][dest] = layout.clone();
            append_origins(&mut expected, src, dest, true)?;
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
