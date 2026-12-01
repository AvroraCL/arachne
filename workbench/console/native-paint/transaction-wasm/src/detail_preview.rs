//! Choose the 4K compositor command and validate its output byte budget.

use crate::output;
use serde::{Deserialize, Serialize};

const MIB: usize = 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    image: bool,
    #[serde(default)]
    asset_stage: bool,
    export: bool,
    file: bool,
    clipboard: bool,
    png: bool,
    tiff: bool,
    opacity: bool,
    size: [usize; 2],
    format: Option<String>,
    profile_length: usize,
    selection: Option<Selection>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Selection {
    source: Option<String>,
    has_layer: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Plan {
    command: &'static str,
    exact: bool,
    min_bytes: usize,
    max_bytes: usize,
    overflow: &'static str,
}

fn plan(request: Request) -> Option<Plan> {
    let selection = request.selection.as_ref();
    let direct = selection.is_some_and(|selection| match selection.source.as_deref() {
        Some("path") => true,
        Some("refine") => !selection.has_layer,
        _ => false,
    });
    if request.asset_stage {
        if request.image && selection.is_some() {
            return Some(Plan {
                command: if direct { "prepare-image-selection" } else { "prepare-composed-selection" },
                exact: false,
                min_bytes: 4,
                max_bytes: crate::live_frame::MAX_BODY,
                overflow: "选区快照记录过大",
            });
        }
        return (request.image && request.png).then_some(Plan {
            command: "prepare-image-asset",
            exact: false,
            min_bytes: 2,
            max_bytes: 4096,
            overflow: "图像快照素材记录无效",
        });
    }
    let command = if request.export {
        "image-export"
    } else if direct {
        "image-selection"
    } else if request.image {
        "image-preview"
    } else {
        "material-preview"
    };
    let exact = !(request.clipboard
        || request.png
        || request.tiff
        || selection.is_some()
        || request.opacity);
    let max_bytes = if request.file {
        0
    } else if exact {
        let [width, height] = request.size;
        let components = match request.format.as_deref() {
            Some("rgba") => 4,
            Some("pbr8") => 15,
            _ => 6,
        };
        width.checked_mul(height)?.checked_mul(components)?
    } else {
        let budget = if request.clipboard {
            24 * MIB
        } else {
            crate::live_frame::MAX_BODY
        };
        budget.checked_add(request.profile_length.checked_mul(3)?.div_ceil(4))?
    };
    let min_bytes = if exact {
        max_bytes
    } else if request.opacity {
        6
    } else if selection.is_some() {
        8
    } else {
        45
    };
    let overflow = if request.clipboard {
        "选区 PNG 超过 24 MiB，请缩小选区"
    } else {
        "4K 实时贴图尺寸无效"
    };
    Some(Plan {
        command,
        exact,
        min_bytes,
        max_bytes,
        overflow,
    })
}

/// # Safety
/// Input must be readable for `length` initialized bytes.
#[no_mangle]
pub unsafe extern "C" fn preview_detail_call(
    _operation: u32,
    input: *const u8,
    length: usize,
) -> u64 {
    let bytes = unsafe { std::slice::from_raw_parts(input, length) };
    output(
        serde_json::from_slice(bytes)
            .ok()
            .and_then(plan)
            .and_then(|plan| serde_json::to_vec(&plan).ok()),
    )
}
