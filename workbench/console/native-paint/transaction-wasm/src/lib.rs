//! Recover and commit the project and its undo history as one transaction.

#[cfg(target_arch = "wasm32")]
#[path = "../../compact_json.rs"]
mod compact_json;
#[cfg(target_arch = "wasm32")]
mod detail_preview;
#[cfg(target_arch = "wasm32")]
#[path = "../../document_dimensions.rs"]
mod document_dimensions;
#[cfg(target_arch = "wasm32")]
#[path = "../../file_hash.rs"]
mod file_hash;
#[cfg(target_arch = "wasm32")]
#[path = "../../font_metadata.rs"]
mod font_metadata;
#[cfg(target_arch = "wasm32")]
mod history;
#[cfg(target_arch = "wasm32")]
mod history_change;
#[cfg(target_arch = "wasm32")]
mod job_output;
#[cfg(target_arch = "wasm32")]
mod jobs;
#[cfg(target_arch = "wasm32")]
#[path = "../../live_frame.rs"]
mod live_frame;
#[cfg(target_arch = "wasm32")]
mod preview_queue;
#[cfg(target_arch = "wasm32")]
mod preview_reply;
#[cfg(target_arch = "wasm32")]
mod project_assets;
#[cfg(target_arch = "wasm32")]
mod project_catalog;
#[cfg(target_arch = "wasm32")]
mod slot_assets;
#[cfg(target_arch = "wasm32")]
mod transaction;
#[cfg(target_arch = "wasm32")]
mod workspace_paths;
#[cfg(target_arch = "wasm32")]
#[path = "../../registration_files.rs"]
mod registration_files;

#[cfg(target_arch = "wasm32")]
pub use transaction::*;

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
