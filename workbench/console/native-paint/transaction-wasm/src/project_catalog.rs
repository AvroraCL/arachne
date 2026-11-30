//! Read validated project files and extract their directory listing.

use crate::output;
use crate::transaction::{valid_project_id, Failure, HostReader};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::value::RawValue;
use std::{io::BufReader, slice::from_raw_parts};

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
    entries: Vec<(String, f64)>,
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
    for (id, created) in entries {
        if !valid_project_id(&id) {
            continue;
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

/// # Safety
/// Input is readable for length initialized bytes.
#[no_mangle]
pub unsafe extern "C" fn project_catalog_call(
    _operation: u32,
    input: *const u8,
    length: usize,
) -> u64 {
    let request = unsafe { from_raw_parts(input, length) };
    output(list_projects(request).ok())
}
