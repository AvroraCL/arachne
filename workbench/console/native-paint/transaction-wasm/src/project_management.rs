//! Native project management under the same store lock as editing and recovery.
use crate::transaction::{self as files, Failure, DRAFT, PROJECT};
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::{json, value::RawValue, Value};
use std::{fs, io::Read, path::Path};

fn link(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return true;
        } // junction or other reparse point
    }
    meta.is_symlink()
}

// Logical file sizes only. Never walk into a linked model source or shared cache.
pub(crate) fn folder_bytes(root: &Path) -> Option<u64> {
    let mut stack = vec![root.to_owned()];
    let mut bytes = 0u64;
    while let Some(dir) = stack.pop() {
        let meta = fs::symlink_metadata(&dir).ok()?;
        if !meta.is_dir() || link(&meta) {
            return None;
        }
        for entry in fs::read_dir(dir).ok()? {
            let entry = entry.ok()?;
            let meta = entry.metadata().ok()?;
            if link(&meta) {
                continue;
            }
            if meta.is_dir() {
                stack.push(entry.path());
            } else if meta.is_file() {
                bytes = bytes.checked_add(meta.len())?;
            }
        }
    }
    Some(bytes)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    id: String,
    action: String,
    revision: Option<u64>,
    name: Option<String>,
    updated: String,
}

fn reply(value: Value) -> Result<Vec<u8>, Failure> {
    serde_json::to_vec(&value).map_err(|_| Failure::Invalid)
}

fn recycle(path: &Path) -> Result<(), trash::Error> {
    #[cfg(target_os = "macos")]
    {
        use trash::macos::{DeleteMethod, TrashContextExtMacos};
        let mut context = trash::TrashContext::new();
        context.set_delete_method(DeleteMethod::NsFileManager);
        context.delete(path)
    }
    #[cfg(not(target_os = "macos"))]
    trash::delete(path)
}

pub(crate) fn manage(args: &[u8]) -> Result<Vec<u8>, Failure> {
    let req: Request = serde_json::from_slice(args).map_err(|_| Failure::Invalid)?;
    let root = files::storage_root();
    let projects = root.parent().ok_or(Failure::Invalid)?;
    if !files::valid_project_id(&req.id)
        || root.file_name().and_then(|s| s.to_str()) != Some(&req.id)
        || projects.file_name().and_then(|s| s.to_str()) != Some("projects")
        || !fs::symlink_metadata(projects).is_ok_and(|m| m.is_dir() && !link(&m))
    {
        return reply(json!({"error":"id"}));
    }
    let Ok(meta) = fs::symlink_metadata(&root) else {
        return reply(json!({"error":"missing"}));
    };
    if !meta.is_dir() || link(&meta) {
        return reply(json!({"error":"id"}));
    }
    for path in [PROJECT, DRAFT] {
        if fs::symlink_metadata(root.join(path)).is_ok_and(|m| !m.is_file() || link(&m)) {
            return reply(json!({"error":"document"}));
        }
    }
    files::recover("")?;
    let Some(mut file) = files::open_working_project("")? else {
        return reply(json!({"error":"missing"}));
    };
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).map_err(|_| Failure::Host)?;
    drop(file);
    let mut doc: IndexMap<String, &RawValue> =
        serde_json::from_slice(&bytes).map_err(|_| Failure::Invalid)?;
    let field = |key: &str| doc.get(key).map(|raw| raw.get()).unwrap_or("null");
    let string = |key| serde_json::from_str::<String>(field(key)).ok();
    if string("id").as_deref() != Some(&req.id)
        || string("workflowType").as_deref() != Some("pbr_paint")
        || !field("source").starts_with('{')
    {
        return reply(json!({"error":"document"}));
    }
    let name = string("name").ok_or(Failure::Invalid)?;
    let revision = files::parse_project_revision(field("revision")).ok_or(Failure::Invalid)?;
    if req.revision.is_some_and(|r| r != revision) {
        return reply(json!({"conflict":revision}));
    }
    let mut result = json!({"id":req.id,"name":name,"revision":revision,"action":req.action});
    match req.action.as_str() {
        "rename" => {
            let next = req.name.as_deref().unwrap_or("").trim();
            if next.is_empty()
                || next.encode_utf16().count() > 100
                || next.chars().any(char::is_control)
            {
                return reply(json!({"error":"name"}));
            }
            if name == next && field("untitled") != "true" {
                return reply(result);
            }
            if revision >= 9_007_199_254_740_991 {
                return Err(Failure::Invalid);
            }
            // Keep an unsaved draft unsaved. Do not reserialize any authored values.
            let target = if files::path_exists(DRAFT) {
                DRAFT
            } else {
                PROJECT
            };
            let encoded =
                |v: Value| serde_json::value::to_raw_value(&v).map_err(|_| Failure::Invalid);
            let (title, rev, time) = (
                encoded(json!(next))?,
                encoded(json!(revision + 1))?,
                encoded(json!(req.updated))?,
            );
            doc.insert("name".into(), &title);
            // A catalog rename does not add a step to the scene undo stack.
            doc.insert("nameRevision".into(), &rev);
            doc.insert("revision".into(), &rev);
            doc.insert("updated".into(), &time);
            doc.shift_remove("untitled");
            let saved = serde_json::to_vec(&doc).map_err(|_| Failure::Invalid)?;
            files::write_replacement(target, &saved, true)?;
            result["name"] = json!(next);
            result["revision"] = json!(revision + 1);
        }
        "recycle" => {
            result["sizeBytes"] = json!(folder_bytes(&root));
            if let Err(error) = recycle(&root) {
                return reply(json!({"error":"trash","message":error.to_string()}));
            }
            result["recycled"] = json!(true);
        }
        "inspect" => {}
        _ => return Err(Failure::Invalid),
    }
    reply(result)
}
