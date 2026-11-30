//! Publish content-addressed textures from a staging folder inside the project.
use crate::output;
use crate::transaction::{prepare_directory, replace, valid_project_id};
use serde::Deserialize;
use std::{collections::HashSet, slice::from_raw_parts};

#[derive(Deserialize)]
struct Request<'a> {
    stage: &'a str,
    #[serde(borrow)]
    files: Vec<(usize, Vec<&'a str>)>,
}

fn install(input: &[u8]) -> Option<Vec<u8>> {
    let Request { stage, files } = serde_json::from_slice(input).ok()?;
    if !stage.starts_with("slot-maps-") || !valid_project_id(stage) {
        return None;
    }
    let files = files
        .into_iter()
        .flat_map(|(directory, ids)| ids.into_iter().map(move |id| (directory, id)))
        .collect::<Vec<_>>();
    if files.iter().any(|(_, id)| {
        id.len() != 64
            || !id
                .bytes()
                .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
    }) {
        return None;
    }
    prepare_directory("assets").ok()?;
    let mut installed = HashSet::new();
    for (directory, id) in files {
        if installed.insert(id) {
            let file = format!("paint-{id}.png");
            replace(
                &format!("{stage}/{directory}/{file}"),
                &format!("assets/{file}"),
            )
            .ok()?;
        }
    }
    Some(b"true".to_vec())
}

/// # Safety
/// Input is readable for length initialized bytes.
#[no_mangle]
pub unsafe extern "C" fn slot_asset_call(_operation: u32, input: *const u8, length: usize) -> u64 {
    output(install(unsafe { from_raw_parts(input, length) }))
}
