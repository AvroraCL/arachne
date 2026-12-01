//! Publish content-addressed textures from a staging folder inside the project.
use crate::transaction::{prepare_directory, replace, valid_digest, valid_project_id};
use serde::Deserialize;
use std::collections::HashSet;

#[derive(Deserialize)]
struct Request<'a> {
    stage: &'a str,
    #[serde(borrow)]
    files: Vec<(usize, Vec<&'a str>)>,
}

pub(crate) fn install(input: &[u8]) -> Option<Vec<u8>> {
    let Request { stage, files } = serde_json::from_slice(input).ok()?;
    if !stage.starts_with("slot-maps-") || !valid_project_id(stage) {
        return None;
    }
    let files = files
        .into_iter()
        .flat_map(|(directory, ids)| ids.into_iter().map(move |id| (directory, id)))
        .collect::<Vec<_>>();
    if files.iter().any(|(_, id)| !valid_digest(id)) {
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
