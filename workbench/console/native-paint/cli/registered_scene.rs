//! Project addressing and archive I/O. A running desktop owns its mutations;
//! offline operations use the exact same restore and model-registration paths.
use super::{access, local_workbench::Workbench, location, project_history, workspace, Access};
use serde_json::{json, Value};
use std::{
    error::Error,
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};
type Result<T> = std::result::Result<T, Box<dyn Error>>;

fn pipe_bytes(mut cmd: Command, input: &Value) -> Result<Vec<u8>> {
    let mut child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| super::worker_start(cmd.get_program(), e))?;
    let mut stdin = child.stdin.take().unwrap();
    let payload = serde_json::to_vec(input)?;
    let write = std::thread::spawn(move || stdin.write_all(&payload));
    let out = child.wait_with_output()?;
    let written = write.join().map_err(|_| "命令输入失败")?;
    if !out.status.success() {
        return Err(super::worker_failed(cmd.get_program(), &out).into());
    }
    written?;
    Ok(out.stdout)
}

pub(super) fn piped(cmd: Command, input: &Value) -> Result<Value> {
    Ok(serde_json::from_slice(&pipe_bytes(cmd, input)?)?)
}

fn tools_directory() -> Result<PathBuf> {
    let exe = std::env::current_exe()?;
    let dir = exe.parent().ok_or("找不到原生工具目录")?;
    // Windows installs the public CLI under bin and the worker with the console.
    #[cfg(windows)]
    if dir.file_name().is_some_and(|name| name == "bin") {
        let bundled = dir.join("../resources/workspace/workbench/console");
        if bundled.join("arachne-paint-tools.exe").is_file() {
            return Ok(bundled.canonicalize()?);
        }
    }
    Ok(dir.to_owned())
}

fn offline_command(data: &Path) -> Result<Command> {
    console_command(data, "cli-project-offline.mjs")
}

pub(super) fn console_command(data: &Path, script: &'static str) -> Result<Command> {
    let ws = workspace()?;
    let resources = ws.parent().ok_or("找不到工作台目录")?;
    let bundled = if cfg!(windows) {
        resources.with_file_name("Arachne.exe")
    } else {
        resources.join("runtime/node/bin/node")
    };
    let node = if bundled.is_file() {
        bundled
    } else {
        std::env::var_os("ARACHNE_NODE")
            .map(PathBuf::from)
            .unwrap_or_else(|| "node".into())
    };
    let tool_dir = tools_directory()?;
    // Keep an explicitly relative runtime path relative to the caller, even
    // though the worker below starts inside the console directory.
    let node = if cfg!(windows) && node.is_relative() && node.components().count() > 1 {
        std::path::absolute(node)?
    } else {
        node
    };
    let mut cmd = Command::new(node);
    if cfg!(windows) {
        // Node's entry-point resolver can reject Windows verbatim paths.
        cmd.env("ELECTRON_RUN_AS_NODE", "1")
            .current_dir(ws.join("workbench/console"))
            .arg(script);
    } else {
        cmd.arg(ws.join("workbench/console").join(script));
    }
    // The offline registrar and native preview must use the same path spelling
    // to locate the project's surface cache and validate its manifest.
    cmd.env("ARACHNE_DATA_DIR", data)
        .env("ARACHNE_ALLOW_EXTERNAL_DATA", "1")
        .env(
            "ARACHNE_PAINT_KERNEL",
            tool_dir.join(if cfg!(windows) {
                "arachne_paint.dll"
            } else if cfg!(target_os = "macos") {
                "libarachne_paint.dylib"
            } else {
                "libarachne_paint.so"
            }),
        );
    Ok(cmd)
}
pub(super) fn offline(data: &Path, input: &Value) -> Result<Value> {
    piped(offline_command(data)?, input)
}

fn offline_edit(data: &Path, id: &str, input: &Value) -> Result<Value> {
    let mut result = offline(data, input)?;
    // Mesh history is a bare list, including [] after undo. Preserve its
    // wire format instead of indexing an array with an object key.
    if let Some(receipt) = result.as_object_mut() {
        receipt.insert("follow".into(), super::offline_status(id));
    }
    Ok(result)
}

pub fn mesh_edit(project: Option<&str>, configured: Option<PathBuf>, input: Value) -> Result<Value> {
    let fields = input.as_object().ok_or("网格操作请求必须是 JSON 对象")?;
    let (data, id) = location(project, configured, false)?;
    let data = data.canonicalize()?;
    match access(&data)? {
        Access::Desktop(lock) => Workbench::from_url(&lock.url)?.post(
            &format!("/api/projects/{id}/paint/mesh-edit"), fields.clone()),
        Access::Offline(_guard) => offline_edit(&data, &id, &json!({"id":id,"meshEdit":input})),
    }
}

pub fn manage(
    project: Option<&str>,
    configured: Option<PathBuf>,
    name: Option<String>,
    revision: Option<u64>,
) -> Result<Value> {
    // Never infer the target of a destructive operation from the current directory.
    let id = project.filter(|id| arachne_project_transaction::valid_project_id(id))
        .ok_or_else(|| super::Error::new("usage", "请用 --project 指定工程 ID"))?;
    let (data, _) = location(None, configured, true)?;
    let data = data.canonicalize()?;
    let mut request = json!({"action":if name.is_some() {"rename"} else {"recycle"},
        "name":name,"revision":revision});
    match access(&data)? {
        Access::Desktop(lock) => Workbench::from_url(&lock.url)?.post(
            &format!("/api/projects/{id}/manage"), request.as_object().unwrap().clone(),
        ),
        Access::Offline(_guard) => {
            request["id"] = json!(id);
            request["updated"] = json!(super::timestamp()?);
            Ok(project_history::call(&data.join("projects").join(id), "manage-project", request)?)
        }
    }
}

pub fn checkpoint(
    project: Option<&str>,
    configured: Option<PathBuf>,
    revision: u64,
) -> Result<Value> {
    let (data, id) = location(project, configured, false)?;
    let data = data.canonicalize()?;
    match access(&data)? {
        Access::Desktop(lock) => Workbench::from_url(&lock.url)?.post(
            &format!("/api/projects/{id}/paint/save-checkpoint"),
            json!({"revision":revision}).as_object().unwrap().clone(),
        ),
        Access::Offline(_guard) => Ok(project_history::checkpoint(&data, &id, revision)?),
    }
}

pub fn history(project: Option<&str>, configured: Option<PathBuf>) -> Result<Value> {
    let (data, id) = location(project, configured, false)?;
    let data = data.canonicalize()?;
    match access(&data)? {
        Access::Desktop(lock) => {
            Workbench::from_url(&lock.url)?.request(&format!("/api/projects/{id}/paint/history"), None)
        }
        Access::Offline(_guard) => Ok(project_history::list(&data, &id)?),
    }
}

pub(super) fn desktop_revision(service: &Workbench, id: &str) -> Result<u64> {
    service.request(&format!("/api/projects/{id}?fields=revision"), None)?["revision"]
        .as_u64().ok_or_else(|| "缺少工程修订".into())
}

pub fn travel(
    project: Option<&str>,
    configured: Option<PathBuf>,
    direction: &str,
    if_revision: Option<u64>,
    steps: u64,
) -> Result<Value> {
    let (data, id) = location(project, configured, false)?;
    let data = data.canonicalize()?;
    let result = match access(&data)? {
        Access::Desktop(lock) => {
            let service = Workbench::from_url(&lock.url)?;
            let revision = match if_revision {
                Some(value) => value,
                None => desktop_revision(&service, &id)?,
            };
            let body = json!({"revision":revision,"steps":steps,"requestId":uuid::Uuid::new_v4().to_string()});
            let response = service.post(
                &format!("/api/projects/{id}/paint/{direction}?receipt=1"),
                body.as_object().unwrap().clone(),
            )?;
            json!({"previousRevision":revision,"revision":response["revision"]})
        }
        Access::Offline(_guard) => project_history::travel(&data, &id, if_revision, direction, steps)?,
    };
    Ok(json!({
        "project": id,
        "action": direction,
        "previousRevision": result["previousRevision"],
        "revision": result["revision"],
        "steps": steps
    }))
}

pub fn desktop_workbench(
    project: Option<&str>,
    configured: Option<PathBuf>,
) -> Result<(Workbench, String, PathBuf)> {
    let (data, id) = location(project, configured, false)?;
    let missing_service = || super::Error::new("service", format!(
        "此操作需要运行中的工作台。请用 arachne project list 核对 --data-dir 和 --project，确认工作台使用同一数据目录（{}）。",
        data.display()
    ));
    if !data.try_exists()? {
        return Err(missing_service().into());
    }
    let data = data.canonicalize()?;
    match access(&data)? {
        Access::Desktop(lock) => Ok((Workbench::from_url(&lock.url)?, id, data)),
        Access::Offline(_) => Err(missing_service().into()),
    }
}

// Keep the offline lock from revision lookup through the worker's final read.
// Online operations use the same workbench connection for both requests.
enum PaintService {
    Desktop(Workbench),
    Offline { data: PathBuf, _guard: fs::File },
}

pub struct PaintSession {
    pub id: String,
    pub revision: u64,
    service: PaintService,
}

impl PaintSession {
    pub fn open(project: Option<&str>, configured: Option<PathBuf>, expected: Option<u64>) -> Result<Self> {
        let (data, id) = location(project, configured, false)?;
        let data = data.canonicalize()?;
        let service = match access(&data)? {
            Access::Desktop(lock) => PaintService::Desktop(Workbench::from_url(&lock.url)?),
            Access::Offline(_guard) => PaintService::Offline { data, _guard },
        };
        let revision = match (&service, expected) {
            (PaintService::Desktop(_), Some(value)) => value,
            (PaintService::Desktop(client), None) => desktop_revision(client, &id)?,
            (PaintService::Offline { data, .. }, _) => {
                let actual = project_history::revision(data, &id)?;
                if expected.is_some_and(|value| value != actual) {
                    return Err(project_history::conflict(actual).into());
                }
                actual
            }
        };
        Ok(Self { id, service, revision })
    }

    pub fn submit(&self, operation: &str, mut body: serde_json::Map<String, Value>) -> Result<Value> {
        body.insert("revision".into(), self.revision.into());
        match &self.service {
            PaintService::Desktop(client) => client.post(
                &format!("/api/projects/{}/paint/{operation}?receipt=1", self.id),
                body,
            ),
            PaintService::Offline { data, .. } => {
                let mut request = json!({"id":self.id});
                request[operation] = Value::Object(body);
                offline(data, &request)
            }
        }
    }

    pub fn upload_png(&self, file: fs::File, mut options: serde_json::Map<String, Value>) -> Result<Value> {
        match &self.service {
            PaintService::Desktop(client) => {
                options.insert("revision".into(), self.revision.into());
                client.upload_png(&self.id, file, &Value::Object(options))
            }
            PaintService::Offline { data, .. } => {
                super::media_cli::import_offline(self, data, file, options)
            }
        }
    }

    pub fn fill(&self, slot: &str, patch: Value) -> Result<Value> {
        self.ensure_capacity(Some(slot), 1)?;
        if let PaintService::Offline { data, .. } = &self.service {
            let source = offline_snapshot(data, &self.id)?;
            if let Some((document, layer)) = arachne_paint::append_registered_fill(
                &source, slot, &patch, self.revision,
            ).map_err(|error| super::Error::new("worker_failed", error.to_string()))? {
                let revision = project_history::commit_draft(
                    data, &self.id, self.revision, &document, json!([{"op":"textureSet"}]),
                )?;
                return Ok(json!({"revision":revision,"createdLayers":[layer]}));
            }
        }
        let edit = json!({"op":"add","kind":"fill","patch":patch});
        let mut body = serde_json::Map::new();
        body.insert(
            "operations".into(),
            json!([{"op":"textureSet","name":slot,"edit":edit}]),
        );
        self.submit("commands", body)
    }

    pub(super) fn document(&self) -> Result<Value> {
        let doc: Value = match &self.service {
            PaintService::Desktop(client) => client.request(&format!("/api/projects/{}",self.id), None)?,
            PaintService::Offline { data, .. } => serde_json::from_str(offline_snapshot(data,&self.id)?.get())?,
        };
        if doc["revision"] != self.revision {
            return Err(project_history::conflict(doc["revision"].as_u64().ok_or("工程修订无效")?).into());
        }
        Ok(doc)
    }

    pub fn proof_sheet(
        &self,
        draft: Option<(&str, &[Value])>,
        compare: bool,
    ) -> Result<arachne_paint::ProofViews> {
        let doc = self.document()?;
        let mut sheet = arachne_paint::ProofViews::open_for_proof(&doc, compare)?;
        let mut slots = preview_slots(doc, self.revision)?;
        if let Some((slot, operations)) = draft {
            let body = json!({"revision":self.revision,"operations":operations,"textureSet":slot});
            let frame = match &self.service {
                PaintService::Desktop(client) => client.post_preview(&self.id, &body)?,
                PaintService::Offline { data, .. } => pipe_bytes(
                    offline_command(data)?,
                    &json!({"id":self.id,"drawPreview":body}),
                )?,
            };
            sheet.texture(slot, &frame)?;
            slots.retain(|name| name != slot);
        }
        if !slots.is_empty() {
            self.previews(&slots, 512, |slot, frame| sheet.texture(slot, frame))?;
        }
        Ok(sheet)
    }

    pub fn ensure_capacity(&self, slot: Option<&str>, needed: usize) -> Result<()> {
        let doc = self.document()?;
        let slot = slot.or_else(|| doc["source"]["material"].as_str()).ok_or("缺少主材质名称")?;
        let stack = if doc["source"]["material"] == slot {
            &doc["paint"]
        } else {
            &doc["paint"]["textureSets"][slot]
        };
        let count = stack["layers"].as_array().map_or(0, Vec::len);
        let available = arachne_paint::material_layer_budget().saturating_sub(count);
        if needed > available {
            return Err(super::Error::new("usage", format!(
                "槽 {slot} 已有 {count} 层，还可添加 {available} 层，本批需要 {needed} 层"
            )).into());
        }
        Ok(())
    }

    // Consume a frame before requesting the next. The desktop checks this
    // revision on every read, and offline access holds one project lock.
    pub fn previews(
        &self, slots: &[String], side: u32, mut emit: impl FnMut(&str, &[u8]) -> Result<()>,
    ) -> Result<()> {
        self.previews_sized(slots, |_| Ok(side), |slot, _, frame| emit(slot, frame))
    }

    pub fn previews_sized(
        &self,
        slots: &[String],
        side_for: impl Fn(&str) -> Result<u32>,
        mut emit: impl FnMut(&str, u32, &[u8]) -> Result<()>,
    ) -> Result<()> {
        let body = |slot: &str, side: u32| json!({
            "revision":self.revision,"textureSet":slot,"format":"pbr8","resolution":side,
            "tileBase":!slots.is_empty()
        });
        match &self.service {
            PaintService::Desktop(client) => {
                let all;
                let selected = if slots.is_empty() {
                    let doc = client.request(&format!("/api/projects/{}?fields=previewSlots",self.id), None)?;
                    all = preview_slots(doc, self.revision)?;
                    &all
                } else { slots };
                for slot in selected {
                    let side = side_for(slot)?;
                    emit(slot, side, &client.post_preview(&self.id, &body(slot, side))?)?;
                }
            }
            PaintService::Offline { data, .. } => {
                let tools = tools_directory()?.join(format!(
                    "arachne-paint-tools{}", std::env::consts::EXE_SUFFIX
                ));
                let raw = offline_snapshot(data, &self.id)?;
                let mut native = arachne_paint::OfflinePreviews::open(
                    &raw, data, &tools, self.revision,
                )?;
                let all;
                let selected = if slots.is_empty() {
                    all = if let Some(batch) = &native {
                        let (primary, names) = batch.slots();
                        ordered_slots(primary, names)
                    } else {
                        preview_slots(serde_json::from_str(raw.get())?, self.revision)?
                    };
                    &all
                } else { slots };
                drop(raw);
                for slot in selected {
                    let side = side_for(slot)?;
                    if let Some(batch) = native.as_mut() {
                        if let Some(frame) = batch.frame(slot, side)? {
                            emit(slot, side, &frame)?;
                            continue;
                        }
                    }
                    let request = json!({"id":self.id,"preview":body(slot, side)});
                    emit(slot, side, &pipe_bytes(offline_command(data)?, &request)?)?;
                }
            }
        }
        Ok(())
    }
}

fn ordered_slots<'a>(primary: &str, names: impl Iterator<Item = &'a str>) -> Vec<String> {
    let mut slots = vec![primary.to_owned()];
    slots.extend(names.filter(|&name| name != primary).map(str::to_owned));
    slots[1..].sort_unstable();
    slots.dedup();
    slots
}

pub(super) fn all_texture_sets(doc: &Value) -> Result<Vec<String>> {
    let primary = doc["source"]["material"].as_str().ok_or("找不到主材质槽")?;
    let names = doc["paint"]["textureSets"].as_object().into_iter()
        .flat_map(|sets| sets.keys().map(String::as_str));
    Ok(ordered_slots(primary, names))
}

fn preview_slots(doc: Value, revision: u64) -> Result<Vec<String>> {
    if doc["revision"] != revision {
        return Err("工程修订已变化".into());
    }
    // Older workbenches ignore the fields query and return the entire project.
    if doc["source"]["material"].is_string() {
        return all_texture_sets(&doc);
    }
    let primary = doc["material"].as_str().ok_or("找不到主材质槽")?;
    let names: Vec<&str> = serde::Deserialize::deserialize(&doc["textureSets"])?;
    Ok(ordered_slots(primary, names.into_iter()))
}

#[test]
fn preview_index_matches_full_snapshot_and_rejects_stale_revisions() {
    let summary = json!({"revision":7,"material":"金属","textureSets":["蓝","金属","Alloy"]});
    let full = json!({"revision":7,"source":{"material":"金属"},
        "paint":{"textureSets":{"金属":{},"蓝":{},"Alloy":{}}}});
    for doc in [summary, full] {
        assert!(preview_slots(doc.clone(), 6).is_err());
        assert_eq!(preview_slots(doc, 7).unwrap(), ["金属", "Alloy", "蓝"]);
    }
}

pub fn open(archive: &Path, configured: Option<PathBuf>) -> Result<Value> {
    let input = archive.canonicalize()?;
    let (data, _) = location(None, configured, true)?;
    fs::create_dir_all(data.join("projects"))?;
    let data = data.canonicalize()?;
    let owner = access(&data)?;
    let doc = match &owner {
        Access::Desktop(lock) => Workbench::from_url(&lock.url)?.upload_zip(&input)?,
        Access::Offline(_) => offline(&data, &json!({"archive":input}))?,
    };
    Ok(opened(&doc, &owner))
}

pub(super) fn opened(doc: &Value, owner: &Access) -> Value {
    let mut follow = json!({"mode":"registered","published":false,"project":doc["id"],
        "hint":"副本已登记。请在同一数据目录的工作台中按工程 ID 打开，原窗口不会自动切换。"});
    if let Access::Desktop(lock) = owner {
        follow["service"] = json!(lock.url);
    }
    json!({"opened":true,"project":doc["id"],"name":doc["name"],"revision":doc["revision"],"follow":follow})
}
pub fn edit(project: Option<&str>, configured: Option<PathBuf>, request: Value) -> Result<Value> {
    let (data, id) = location(project, configured, false)?;
    let data = data.canonicalize()?;
    match access(&data)? {
        Access::Desktop(lock) => Workbench::from_url(&lock.url)?.post(
            &format!("/api/projects/{id}/part-edit"),
            request.as_object().unwrap().clone(),
        ),
        Access::Offline(_guard) if request["action"] == "list" => list_parts(&data, &id),
        Access::Offline(_guard) => offline_edit(&data, &id, &json!({"id":id,"edit":request})),
    }
}

pub(super) fn offline_snapshot(data: &Path, id: &str) -> Result<Box<serde_json::value::RawValue>> {
    offline_fields(data, id, &[])
}

fn offline_fields(data: &Path, id: &str, keys: &[&str]) -> Result<Box<serde_json::value::RawValue>> {
    let layout = super::offline_layout(&workspace()?)?;
    arachne_project_transaction::open_registered_fields(
        &data.join("projects"), id, &serde_json::value::to_raw_value(&layout)?, keys,
    )?
    .ok_or_else(|| super::Error::new("not_found", "工程不存在").into())
}

fn list_parts(data: &Path, id: &str) -> Result<Value> {
    #[derive(serde::Deserialize)]
    struct Project {
        revision: u64,
        source: Value,
    }
    let fields = offline_fields(data, id, &["revision", "source"])?;
    let project: Project = serde_json::from_str(fields.get())?;
    let path = project.source["reviewSource"]
        .as_str()
        .filter(|path| !path.is_empty() && project.source["format"] == "glb")
        .ok_or("请选择已登记的 GLB 工程")?;
    let mut result = arachne_paint::part_edit::list(Path::new(path))?;
    result["project"] = id.into();
    result["revision"] = project.revision.into();
    Ok(result)
}

pub fn snapshot(project: Option<&str>, configured: Option<PathBuf>) -> Result<(Value, PathBuf)> {
    let (doc, data, _) = raw_snapshot(project, configured)?;
    Ok((serde_json::from_slice(&doc)?, data))
}

pub(super) fn raw_snapshot(
    project: Option<&str>,
    configured: Option<PathBuf>,
) -> Result<(Vec<u8>, PathBuf, String)> {
    let (data, id) = location(project, configured, false)?;
    let data = data.canonicalize()?;
    let doc = match access(&data)? {
        Access::Desktop(lock) => {
            let raw: Box<str> = Workbench::from_url(&lock.url)?.project_json(&id)?.into();
            String::from(raw).into_bytes()
        }
        Access::Offline(_guard) => {
            let layout = super::offline_layout(&workspace()?)?;
            arachne_project_transaction::registered_snapshot_bytes(
                &data.join("projects"), &id, &serde_json::value::to_raw_value(&layout)?,
            )?.ok_or_else(|| super::Error::new("not_found", "工程不存在"))?
        }
    };
    Ok((doc, data, id))
}
