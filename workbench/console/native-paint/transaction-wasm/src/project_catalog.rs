//! Read validated project files and extract their directory listing.

use crate::output;
use crate::transaction::{recover, valid_project_id, Failure, HostReader};
use crate::workspace_paths::Layout;
use indexmap::IndexMap;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::value::RawValue;
use std::{
    io::{BufReader, Read},
    slice::from_raw_parts,
};

#[link(wasm_import_module = "files")]
extern "C" {
    fn project_birthtime(path: *const u8, length: usize, output: &mut f64) -> i32;
    fn clear_missing_error() -> i32;
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Head {
    id: String,
    name: String,
    source: Box<RawValue>,
    #[serde(default, deserialize_with = "present")]
    workflow_type: Option<Box<RawValue>>,
    #[serde(default, deserialize_with = "present")]
    revision: Option<Box<RawValue>>,
    #[serde(default, deserialize_with = "present")]
    updated: Option<Box<RawValue>>,
}

fn present<'de, D: Deserializer<'de>>(input: D) -> Result<Option<Box<RawValue>>, D::Error> {
    Box::<RawValue>::deserialize(input).map(Some)
}

impl Head {
    fn matches(&self, id: &str) -> bool {
        self.id == id && self.source.get().starts_with('{')
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Directory {
    entries: Vec<String>,
    include_source: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Listed {
    id: String,
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    workflow_type: Option<Box<RawValue>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    revision: Option<Box<RawValue>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    updated: Option<Box<RawValue>>,
    created: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    source: Option<Box<RawValue>>,
}

fn list_projects(request: &[u8]) -> Result<Vec<u8>, Failure> {
    let Directory {
        entries,
        include_source,
    } = serde_json::from_slice(request).map_err(|_| Failure::Invalid)?;
    let mut projects = Vec::new();
    for id in entries {
        if !valid_project_id(&id) {
            continue;
        }
        let directory = format!("{id}/");
        match recover(&directory) {
            Ok(_) => {}
            Err(Failure::Invalid) => continue,
            Err(Failure::Host) if unsafe { clear_missing_error() } != 0 => continue,
            Err(error) => return Err(error),
        }
        let mut created = 0.;
        match unsafe { project_birthtime(id.as_ptr(), id.len(), &mut created) } {
            0 => {}
            1 => continue,
            _ => return Err(Failure::Host),
        }
        let Some(reader) = HostReader::open(&format!("{id}/project.json"))? else {
            continue;
        };
        let head: Head = match serde_json::from_reader(BufReader::new(reader)) {
            Ok(head) => head,
            Err(error) if error.is_io() => return Err(Failure::Host),
            Err(_) => continue,
        };
        if !head.matches(&id) {
            continue;
        }
        projects.push(Listed {
            id,
            name: head.name,
            workflow_type: head.workflow_type,
            revision: head.revision,
            updated: head.updated,
            created,
            source: include_source.then_some(head.source),
        });
    }
    projects.sort_by(|a, b| {
        a.created
            .partial_cmp(&b.created)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    serde_json::to_vec(&projects).map_err(|_| Failure::Invalid)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
enum Opened<'a> {
    Document(IndexMap<String, &'a RawValue>),
    Error(&'static str),
}

impl Opened<'_> {
    fn encode(&self) -> Result<Vec<u8>, Failure> {
        serde_json::to_vec(self).map_err(|_| Failure::Invalid)
    }
}

fn open_project(request: &[u8]) -> Result<Vec<u8>, Failure> {
    let (id, layout): (String, Layout) =
        serde_json::from_slice(request).map_err(|_| Failure::Invalid)?;
    if !valid_project_id(&id) {
        return Opened::Error("id").encode();
    }
    match recover(&format!("{id}/")) {
        Ok(_) => {}
        Err(Failure::Invalid) => return Opened::Error("pending").encode(),
        Err(error) => return Err(error),
    }
    let Some(mut file) = HostReader::open(&format!("{id}/project.json"))? else {
        return Opened::Error("missing").encode();
    };
    // Borrow the rest of the project as raw JSON while remapping its source.
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).map_err(|_| Failure::Host)?;
    let mut document: IndexMap<String, &RawValue> = match serde_json::from_slice(&bytes) {
        Ok(document) => document,
        Err(_) => return Opened::Error("document").encode(),
    };
    let found_id = document
        .get("id")
        .and_then(|raw| serde_json::from_str::<String>(raw.get()).ok());
    if found_id.as_deref() != Some(&id)
        || !document
            .get("name")
            .is_some_and(|raw| raw.get().starts_with('"'))
    {
        return Opened::Error("document").encode();
    }
    let Some(raw) = document
        .get_mut("source")
        .filter(|raw| raw.get().starts_with('{'))
    else {
        return Opened::Error("document").encode();
    };
    let Some(source) = layout.map_raw_source(raw, false) else {
        return Opened::Error("source").encode();
    };
    *raw = &source;
    Opened::Document(document).encode()
}

/// # Safety
/// Input is readable for length initialized bytes.
#[no_mangle]
pub unsafe extern "C" fn project_catalog_call(
    operation: u32,
    input: *const u8,
    length: usize,
) -> u64 {
    let request = unsafe { from_raw_parts(input, length) };
    output(match operation {
        0 => list_projects(request).ok(),
        1 => open_project(request).ok(),
        _ => None,
    })
}
