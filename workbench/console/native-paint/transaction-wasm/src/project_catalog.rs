//! Read validated project files and extract their directory listing.

use crate::transaction::{
    birthtime, directory_names, ignore_missing_error, open_working_project, parse_project_revision, publish_formal_project,
    recover, recover_for_read, remove_file, take_host_error, valid_project_id, Failure, HostReader, DRAFT, PROJECT,
};
use crate::workspace_paths::Layout;
use indexmap::IndexMap;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{json, value::RawValue};
use std::io::{BufReader, Read};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Head {
    id: String,
    name: String,
    #[serde(default)]
    untitled: bool,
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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Listed {
    id: String,
    name: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    untitled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    workflow_type: Option<Box<RawValue>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    revision: Option<Box<RawValue>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    updated: Option<Box<RawValue>>,
    created: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    size_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    source: Option<Box<RawValue>>,
}

pub(crate) fn list_projects(request: &[u8]) -> Result<Vec<u8>, Failure> {
    let include_source: bool = serde_json::from_slice(request).map_err(|_| Failure::Invalid)?;
    serde_json::to_vec(&list_records(include_source)?).map_err(|_| Failure::Invalid)
}

pub(crate) fn list_sized() -> Result<Vec<u8>, Failure> {
    let root = crate::transaction::storage_root();
    let mut records = list_records(false)?;
    for project in &mut records {
        project.size_bytes = crate::project_management::folder_bytes(&root.join(&project.id));
    }
    serde_json::to_vec(&records).map_err(|_| Failure::Invalid)
}

fn list_records(include_source: bool) -> Result<Vec<Listed>, Failure> {
    let entries = directory_names("", true)?;
    let mut projects = Vec::new();
    for id in entries {
        if !valid_project_id(&id) {
            continue;
        }
        match catalog_entry(&id, include_source) {
            Ok(Some(project)) => projects.push(project),
            Ok(None) => {}
            Err(Failure::Host) if ignore_missing_error() => continue,
            Err(Failure::Host) => {
                let code = take_host_error();
                eprintln!("无法读取工程 {id}（{}），原文件已保留", code.as_deref().unwrap_or("EIO"));
            }
            Err(Failure::Invalid) => {
                eprintln!("工程 {id} 的文件或恢复记录无效，原文件已保留");
            }
        }
    }
    projects.sort_by(|a, b| {
        a.created
            .partial_cmp(&b.created)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    Ok(projects)
}

fn catalog_entry(id: &str, include_source: bool) -> Result<Option<Listed>, Failure> {
    let directory = format!("{id}/");
    recover_for_read(&directory)?;
    let Some(created) = birthtime(id)? else {
        return Ok(None);
    };
    let Some(reader) = open_working_project(&directory)? else {
        return Ok(None);
    };
    let head: Head = serde_json::from_reader(BufReader::new(reader)).map_err(|error| {
        if error.is_io() { Failure::Host } else { Failure::Invalid }
    })?;
    if !head.matches(id) {
        return Err(Failure::Invalid);
    }
    Ok(Some(Listed {
        id: id.to_owned(),
        name: head.name,
        untitled: head.untitled,
        workflow_type: head.workflow_type,
        revision: head.revision,
        updated: head.updated,
        created,
        size_bytes: None,
        source: include_source.then_some(head.source),
    }))
}

#[derive(Serialize)]
pub struct CatalogSource {
    pub id: String,
    pub source: Box<RawValue>,
}

pub(crate) fn registered_sources(
    layout: &Layout, material: &str, preferred: &[String],
) -> Result<Option<Vec<CatalogSource>>, Failure> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Binding {
        material: String,
        binding_version: f64,
    }

    let mut projects = list_records(true)?;
    projects.sort_by_key(|project| {
        preferred.iter().position(|id| id == &project.id).unwrap_or(preferred.len())
    });
    let mut resolved = Vec::new();
    for project in projects {
        let raw = project.source.as_ref().expect("catalog read includes source");
        let Ok(binding) = serde_json::from_str::<Binding>(raw.get()) else { continue };
        if binding.material != material || binding.binding_version != 2.0 {
            continue;
        }
        let Some(source) = layout.map_raw_source(raw, false) else { return Ok(None) };
        resolved.push(CatalogSource { id: project.id, source });
    }
    Ok(Some(resolved))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
enum Opened<'a> {
    Document(IndexMap<String, &'a RawValue>),
    Snapshot {
        head: crate::SnapshotHead,
        document: IndexMap<String, &'a RawValue>,
    },
    Revision {
        #[serde(skip_serializing_if = "Option::is_none")]
        value: Option<&'a RawValue>,
        paint: bool,
    },
    Error(&'static str),
}

impl Opened<'_> {
    fn encode(&self) -> Result<Vec<u8>, Failure> {
        serde_json::to_vec(self).map_err(|_| Failure::Invalid)
    }
}

pub(crate) fn read_checkpoint(request: &[u8]) -> Result<Vec<u8>, Failure> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Formal {
        id: String,
        revision: Box<RawValue>,
        workflow_type: Option<String>,
        updated: Option<Box<RawValue>>,
    }

    let id: String = serde_json::from_slice(request).map_err(|_| Failure::Invalid)?;
    recover_for_read("")?;
    let Some(file) = HostReader::open(PROJECT)? else {
        return Opened::Error("missing").encode();
    };
    let header: Formal = match serde_json::from_reader(BufReader::new(file)) {
        Ok(header) => header,
        Err(error) if error.is_io() => return Err(Failure::Host),
        Err(_) => return Opened::Error("document").encode(),
    };
    let Some(revision) = parse_project_revision(header.revision.get()) else {
        return Opened::Error("document").encode();
    };
    if header.id != id || revision > 9_007_199_254_740_991 {
        return Opened::Error("document").encode();
    }
    if header.workflow_type.as_deref() != Some("pbr_paint") {
        return Opened::Error("workflow").encode();
    }
    serde_json::to_vec(&json!({"revision":revision,"savedAt":header.updated}))
        .map_err(|_| Failure::Invalid)
}

pub(crate) fn save_checkpoint(request: &[u8]) -> Result<Vec<u8>, Failure> {
    // The optional fifth field names an untitled project at its first manual save.
    #[derive(Deserialize)]
    struct Checkpoint<'a>(&'a str, Option<u64>, &'a RawValue, Layout, #[serde(default)] Option<String>);
    let Checkpoint(id, expected, time, layout, name) =
        serde_json::from_slice(request).map_err(|_| Failure::Invalid)?;
    recover("")?;
    let Some(mut file) = open_working_project("")? else {
        return Opened::Error("missing").encode();
    };
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).map_err(|_| Failure::Host)?;
    drop(file);
    let mut document: IndexMap<String, &RawValue> = match serde_json::from_slice(&bytes) {
        Ok(document) => document,
        Err(_) => return Opened::Error("document").encode(),
    };
    let field = |key| document.get(key).map(|raw| raw.get());
    if field("id").and_then(|raw| serde_json::from_str::<String>(raw).ok()).as_deref() != Some(id)
        || !field("name").is_some_and(|raw| raw.starts_with('"'))
    {
        return Opened::Error("document").encode();
    }
    if field("workflowType").and_then(|raw| serde_json::from_str::<String>(raw).ok()).as_deref() != Some("pbr_paint") {
        return Opened::Error("workflow").encode();
    }
    let Some(revision) = field("revision").and_then(parse_project_revision) else {
        return Opened::Error("document").encode();
    };
    if expected != Some(revision) {
        return serde_json::to_vec(&json!({"conflict":revision})).map_err(|_| Failure::Invalid);
    }
    let source = document.get("source")
        .and_then(|raw| layout.map_raw_source(raw, false))
        .and_then(|raw| layout.map_raw_source(&raw, true));
    let Some(source) = source else { return Opened::Error("source").encode() };

    // Naming and publishing must succeed together. Advance the revision once so
    // another open tab cannot write back a pre-naming snapshot.
    let (encoded_name, encoded_revision);
    let mut revision = revision;
    if let Some(name) = name {
        if field("untitled") != Some("true") || name.trim().is_empty()
            || name.encode_utf16().count() > 100 || name.chars().any(char::is_control)
            || revision >= 9_007_199_254_740_991
        {
            return Opened::Error("name").encode();
        }
        revision += 1;
        encoded_name = serde_json::value::to_raw_value(&name).map_err(|_| Failure::Invalid)?;
        encoded_revision = serde_json::value::to_raw_value(&revision).map_err(|_| Failure::Invalid)?;
        document.insert("name".into(), &encoded_name);
        document.insert("revision".into(), &encoded_revision);
        document.shift_remove("untitled");
    }
    // Keep the other authored fields as raw JSON.
    document.insert("source".into(), &source);
    document.insert("updated".into(), time);
    let saved = serde_json::to_vec(&document).map_err(|_| Failure::Invalid)?;
    publish_formal_project(&saved)?;
    // The formal file is authoritative after replacement even if cleanup fails.
    let warning = if remove_file(DRAFT).is_err() && !ignore_missing_error() {
        take_host_error()
    } else {
        None
    };
    serde_json::to_vec(&json!({"revision":revision,"savedAt":time,"cleanupWarning":warning}))
        .map_err(|_| Failure::Invalid)
}

pub(super) type Document<'a> = IndexMap<String, &'a RawValue>;
type Checked<T> = Result<T, &'static str>;

fn working_bytes(id: &str) -> Result<Checked<Vec<u8>>, Failure> {
    if !valid_project_id(id) {
        return Ok(Err("id"));
    }
    match recover_for_read(&format!("{id}/")) {
        Ok(_) => {}
        Err(Failure::Invalid) => return Ok(Err("pending")),
        Err(error) => return Err(error),
    }
    let Some(mut file) = open_working_project(&format!("{id}/"))? else {
        return Ok(Err("missing"));
    };
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).map_err(|_| Failure::Host)?;
    Ok(Ok(bytes))
}

// The archive reader may reuse its file buffer after validating the same
// identity, draft, pending record and path rules as a desktop read.
fn inspect<T>(
    id: &str,
    layout: &Layout,
    bytes: &[u8],
    visit: impl FnOnce(Document<'_>, bool) -> T,
) -> Checked<T> {
    let mut document: IndexMap<String, &RawValue> = match serde_json::from_slice(bytes) {
        Ok(document) => document,
        Err(_) => return Err("document"),
    };
    let found_id = document
        .get("id")
        .and_then(|raw| serde_json::from_str::<String>(raw.get()).ok());
    if found_id.as_deref() != Some(id)
        || !document
            .get("name")
            .is_some_and(|raw| raw.get().starts_with('"'))
    {
        return Err("document");
    }
    let Some(raw) = document
        .get_mut("source")
        .filter(|raw| raw.get().starts_with('{'))
    else {
        return Err("document");
    };
    let Some(source) = layout.map_raw_source(raw, false) else {
        return Err("source");
    };
    let unchanged = raw.get() == source.get();
    *raw = &source;
    Ok(visit(document, unchanged))
}

pub(super) fn with_document<T>(
    id: &str,
    layout: &Layout,
    visit: impl FnOnce(Document<'_>) -> T,
) -> Result<Checked<T>, Failure> {
    Ok(working_bytes(id)?.and_then(|bytes| {
        inspect(id, layout, &bytes, |document, _| visit(document))
    }))
}

pub(super) fn snapshot_bytes(id: &str, layout: &Layout) -> Result<Checked<Vec<u8>>, Failure> {
    let bytes = match working_bytes(id)? {
        Ok(bytes) => bytes,
        Err(reason) => return Ok(Err(reason)),
    };
    match inspect(id, layout, &bytes, |document, unchanged| {
        (!unchanged).then(|| serde_json::to_vec(&document))
    }) {
        Err(reason) => Ok(Err(reason)),
        Ok(None) => Ok(Ok(bytes)),
        Ok(Some(encoded)) => Ok(Ok(encoded.map_err(|_| Failure::Invalid)?)),
    }
}

pub(crate) fn open_project(request: &[u8], action: &str) -> Result<Vec<u8>, Failure> {
    let (id, layout): (String, Layout) =
        serde_json::from_slice(request).map_err(|_| Failure::Invalid)?;
    match with_document(&id, &layout, |document| encode_document(document, action))? {
        Ok(reply) => reply,
        Err(reason) => Opened::Error(reason).encode(),
    }
}

fn encode_document(document: Document<'_>, action: &str) -> Result<Vec<u8>, Failure> {
    if action == "revision" {
        return Opened::Revision {
            value: document.get("revision").copied(),
            paint: document.get("workflowType")
                .and_then(|raw| serde_json::from_str::<String>(raw.get()).ok())
                .as_deref() == Some("pbr_paint"),
        }
        .encode();
    }
    if action == "read-snapshot" {
        let field = |key| document.get(key).map(|raw| raw.get()).filter(|raw| *raw != "null");
        let revision = field("revision").map(|value| parse_project_revision(value).map(|value| value.to_string()));
        let workflow = field("workflowType").map(serde_json::from_str::<String>).transpose();
        let (revision, workflow) = match (revision, workflow) {
            (Some(None), _) | (_, Err(_)) => return Opened::Error("snapshot").encode(),
            (revision, Ok(workflow)) => (revision.flatten(), workflow),
        };
        return Opened::Snapshot {
            head: crate::SnapshotHead { revision, paint: workflow.as_deref() == Some("pbr_paint") },
            document,
        }.encode();
    }
    Opened::Document(document).encode()
}
