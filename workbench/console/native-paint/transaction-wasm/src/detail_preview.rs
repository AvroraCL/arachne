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
    #[serde(default)]
    gzip: bool,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    gzip_raw_bytes: Option<usize>,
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
                command: if direct {
                    "prepare-image-selection"
                } else {
                    "prepare-composed-selection"
                },
                exact: false,
                min_bytes: 4,
                max_bytes: crate::live_frame::MAX_BODY,
                gzip_raw_bytes: None,
                overflow: "选区快照记录过大",
            });
        }
        return (request.image && request.png).then_some(Plan {
            command: "prepare-image-asset",
            exact: false,
            min_bytes: 2,
            max_bytes: 4096,
            gzip_raw_bytes: None,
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
        } else if request.export && request.image && request.png {
            520 * MIB // 8192 square RGBA16 with PNG overhead, streamed to file
        } else {
            crate::live_frame::MAX_BODY
        };
        budget.checked_add(request.profile_length)?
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
    if request.gzip {
        return (command == "material-preview" && exact && !request.file && request.size == [4096,4096])
            .then_some(Plan {
                command,
                exact: false,
                // A complete gzip header and trailer are required. Allow
                // deflate framing overhead for incompressible 240 MiB PBR.
                min_bytes: 18,
                max_bytes: 256 * MIB,
                gzip_raw_bytes: Some(max_bytes),
                overflow,
            });
    }
    Some(Plan {
        command,
        exact,
        min_bytes,
        max_bytes,
        gzip_raw_bytes: None,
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

#[no_mangle]
pub extern "C" fn live_preview_route(
    pick: bool,
    selection: bool,
    edge: bool,
    full: bool,
    image: bool,
    layout: bool,
    tiles: bool,
) -> u8 {
    if pick {
        0
    } else if selection {
        1
    } else if edge {
        2
    } else if full {
        3
    } else if !image {
        4
    } else {
        5 + u8::from(layout) * 2 + u8::from(tiles)
    }
}

pub struct Receipt {
    min: usize,
    max: usize,
    length: usize,
}

#[no_mangle]
pub extern "C" fn preview_detail_receipt(min: usize, max: usize) -> *mut Receipt {
    Box::into_raw(Box::new(Receipt {
        min,
        max,
        length: 0,
    }))
}

/// # Safety
/// The pointer must come from preview_detail_receipt and be released once.
#[no_mangle]
pub unsafe extern "C" fn preview_detail_receipt_drop(receipt: *mut Receipt) {
    drop(unsafe { Box::from_raw(receipt) });
}

#[no_mangle]
pub extern "C" fn preview_detail_append(receipt: &mut Receipt, count: usize) -> f64 {
    let offset = receipt.length;
    let Some(end) = offset.checked_add(count).filter(|&end| end <= receipt.max) else {
        return -1.0;
    };
    receipt.length = end;
    offset as f64
}

#[no_mangle]
pub extern "C" fn preview_detail_finish(receipt: &Receipt, success: bool, file_length: f64) -> f64 {
    if !success {
        return -2.0;
    }
    // A negative value means stdout supplied the body. An actual file size
    // stays a host number so a huge file cannot wrap across the Wasm boundary.
    let length = if file_length < 0.0 {
        receipt.length as f64
    } else {
        file_length
    };
    if length > receipt.max as f64 {
        -1.0
    } else if length < receipt.min as f64 {
        -2.0
    } else {
        length
    }
}
