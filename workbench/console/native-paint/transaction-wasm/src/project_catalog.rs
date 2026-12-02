//! Read validated project files and extract their directory listing.

use crate::transaction::{
    birthtime, directory_names, ignore_missing_error, recover, valid_project_id, Failure,
    HostReader,
};
use crate::workspace_paths::Layout;
use indexmap::IndexMap;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::value::RawValue;
use std::io::{BufReader, Read};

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

pub(crate) fn list_projects(request: &[u8]) -> Result<Vec<u8>, Failure> {
    let include_source: bool = serde_json::from_slice(request).map_err(|_| Failure::Invalid)?;
    serde_json::to_vec(&list_records(include_source)?).map_err(|_| Failure::Invalid)
}

fn list_records(include_source: bool) -> Result<Vec<Listed>, Failure> {
    let entries = directory_names("", true)?;
    let mut projects = Vec::new();
    for id in entries {
        if !valid_project_id(&id) {
            continue;
        }
        let directory = format!("{id}/");
        match recover(&directory) {
            Ok(_) => {}
            Err(Failure::Invalid) => continue,
            Err(Failure::Host) if ignore_missing_error() => continue,
            Err(error) => return Err(error),
        }
        let Some(created) = birthtime(&id)? else {
            continue;
        };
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
    Ok(projects)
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
    Revision {
        #[serde(skip_serializing_if = "Option::is_none")]
        value: Option<&'a RawValue>,
    },
    Error(&'static str),
}

impl Opened<'_> {
    fn encode(&self) -> Result<Vec<u8>, Failure> {
        serde_json::to_vec(self).map_err(|_| Failure::Invalid)
    }
}

pub(crate) fn open_project(request: &[u8], revision_only: bool) -> Result<Vec<u8>, Failure> {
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
    if revision_only {
        return Opened::Revision {
            value: document.get("revision").copied(),
        }
        .encode();
    }
    *raw = &source;
    Opened::Document(document).encode()
}
