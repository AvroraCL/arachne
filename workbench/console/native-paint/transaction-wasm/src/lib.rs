//! Recover and commit the project and its undo history as one transaction.

#[cfg(not(target_arch = "wasm32"))]
#[path = "../../compact_json.rs"]
mod compact_json;
#[cfg(target_arch = "wasm32")]
mod detail_preview;
#[cfg(target_arch = "wasm32")]
#[path = "../../legacy_viewport_key.rs"]
mod legacy_viewport_key;
#[cfg(target_arch = "wasm32")]
mod viewport_paths;
#[cfg(target_arch = "wasm32")]
#[path = "../../glb_header.rs"]
mod glb_header;
#[cfg(target_arch = "wasm32")]
#[path = "../../registered_viewport.rs"]
mod registered_viewport;
#[cfg(target_arch = "wasm32")]
#[path = "../../mesh_map_request.rs"]
mod mesh_map_request;
#[cfg(target_arch = "wasm32")]
#[path = "../../id_selection.rs"]
mod id_selection;
#[cfg(target_arch = "wasm32")]
mod mesh_map_plan;
#[cfg(target_arch = "wasm32")]
mod model_cache;
#[cfg(target_arch = "wasm32")]
mod model_build_state;
#[cfg(target_arch = "wasm32")]
#[path = "../../model_cache_report.rs"]
mod model_cache_report;
#[cfg(not(target_arch = "wasm32"))]
#[path = "../../desktop_preferences.rs"]
mod desktop_preferences;
#[cfg(not(target_arch = "wasm32"))]
mod desktop_profile;
#[cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]
#[cfg(not(target_arch = "wasm32"))]
#[path = "../../document_dimensions.rs"]
mod document_dimensions;
#[allow(dead_code)]
#[path = "../../file_hash.rs"]
mod file_hash;
#[allow(dead_code)]
#[path = "../../font_metadata.rs"]
mod font_metadata;
mod font_registration;
#[cfg(not(target_arch = "wasm32"))]
mod history;
#[cfg(not(target_arch = "wasm32"))]
#[allow(dead_code)]
#[path = "../../adjustment_hue.rs"]
mod adjustment_hue;
#[cfg(not(target_arch = "wasm32"))]
#[path = "../../adjustment_schema.rs"]
mod adjustment_schema;
#[cfg(not(target_arch = "wasm32"))]
mod history_change;
#[cfg(not(target_arch = "wasm32"))]
#[path = "../../json_utf16.rs"]
mod json_utf16;
#[cfg(not(target_arch = "wasm32"))]
mod project_validation;
#[cfg(not(target_arch = "wasm32"))]
pub use project_validation::validate_project;
#[cfg(target_arch = "wasm32")]
mod job_output;
mod job_records;
#[cfg(not(target_arch = "wasm32"))]
mod paint_job_publish;
#[cfg(target_arch = "wasm32")]
mod jobs;
#[cfg(target_arch = "wasm32")]
#[path = "../../live_frame.rs"]
mod live_frame;
#[cfg(target_arch = "wasm32")]
mod preview_queue;
#[cfg(target_arch = "wasm32")]
mod preview_reply;
#[cfg(not(target_arch = "wasm32"))]
mod project_assets;
#[cfg(target_arch = "wasm32")]
mod png_header;
#[cfg(not(target_arch = "wasm32"))]
mod project_catalog;
#[cfg(not(target_arch = "wasm32"))]
mod project_management;
#[cfg(target_arch = "wasm32")]
mod project_snapshot;
#[cfg(not(target_arch = "wasm32"))]
mod slot_assets;
mod transaction;
#[cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]
mod workspace_paths;
#[cfg(target_arch = "wasm32")]
#[path = "../../registration_files.rs"]
mod registration_files;

#[cfg(target_arch = "wasm32")]
pub use transaction::*;

#[cfg(not(target_arch = "wasm32"))]
mod storage;
#[cfg(not(target_arch = "wasm32"))]
pub use transaction::{parse_project_revision, valid_project_id};
#[cfg(not(target_arch = "wasm32"))]
pub use storage::{
    commit_revision, history_limit, inspect_registered_project, open_registered_fields, open_registered_project, publish_project,
    registered_project_sources, registered_snapshot_bytes, run, run_worker, storage_reply,
    storage_value, workspace_layout,
};
#[cfg(not(target_arch = "wasm32"))]
pub use project_assets::{describe_font, PreparedFont, FONT_UPLOAD_LIMIT, INVALID_FONT_UPLOAD};
#[cfg(not(target_arch = "wasm32"))]
pub use font_registration::valid_font_entry;

#[derive(serde::Deserialize, serde::Serialize)]
struct SnapshotHead {
    revision: Option<String>,
    paint: bool,
}

// The low and high words return a wasm32 allocation and its exact length.
#[cfg(target_arch = "wasm32")]
fn output(bytes: Option<Vec<u8>>) -> u64 {
    let Some(bytes) = bytes else {
        return 0;
    };
    let length = bytes.len() as u64;
    let pointer = Box::into_raw(bytes.into_boxed_slice()).cast::<u8>() as u32;
    (length << 32) | u64::from(pointer)
}
