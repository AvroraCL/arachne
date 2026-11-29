//! Synchronous stroke codec for the workbench's Node process.

#[path = "../../stroke_inflate.rs"]
mod stroke_inflate;

use base64::{engine::general_purpose::STANDARD, Engine};
use flate2::{write::GzEncoder, Compression};
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use std::io::Write;
use std::mem::MaybeUninit;
use std::ptr::slice_from_raw_parts_mut;
use std::slice::from_raw_parts;
use stroke_inflate::{inflate, MAX_BYTES, MAX_ENCODED, MAX_STROKES};

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Block {
    stroke_block: String,
    count: usize,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    bindings: Vec<String>,
}

fn inspect(json: &[u8]) -> Option<(usize, Vec<String>)> {
    let strokes: Vec<IndexMap<String, &RawValue>> = serde_json::from_slice(json).ok()?;
    if !(1..=MAX_STROKES).contains(&strokes.len()) {
        return None;
    }
    let mut bindings = Vec::new();
    for stroke in &strokes {
        if stroke.contains_key("strokeBlock") {
            return None;
        }
        if let Some(value) = stroke.get("surfaceBinding") {
            if matches!(value.get(), "null" | "false" | "0" | "\"\"") {
                continue;
            }
            let binding = serde_json::from_str(value.get()).ok()?;
            if !bindings.contains(&binding) {
                bindings.push(binding);
            }
        }
    }
    Some((strokes.len(), bindings))
}

fn encode(input: &[u8]) -> Option<Vec<u8>> {
    if input.len() > MAX_BYTES {
        return None;
    }
    let (count, bindings) = inspect(input)?;
    let mut gzip = GzEncoder::new(Vec::new(), Compression::fast());
    gzip.write_all(input).ok()?;
    let stroke_block = STANDARD.encode(gzip.finish().ok()?);
    if stroke_block.len() > MAX_ENCODED {
        return None;
    }
    serde_json::to_vec(&Block {
        stroke_block,
        count,
        bindings,
    })
    .ok()
}

fn decode(input: &[u8]) -> Option<Vec<u8>> {
    let block: Block = serde_json::from_slice(input).ok()?;
    let json = inflate(block.stroke_block.as_bytes())?;
    let (count, bindings) = inspect(&json)?;
    (count == block.count && bindings == block.bindings).then_some(json)
}

#[no_mangle]
pub extern "C" fn stroke_alloc(length: usize) -> *mut u8 {
    Box::into_raw(Box::<[u8]>::new_uninit_slice(length)).cast::<u8>()
}

/// # Safety
/// `data` must own a buffer with exactly `length` bytes from this module.
#[no_mangle]
pub unsafe extern "C" fn stroke_free(data: *mut u8, length: usize) {
    drop(unsafe {
        Box::from_raw(slice_from_raw_parts_mut(
            data.cast::<MaybeUninit<u8>>(),
            length,
        ))
    });
}

fn output(response: Option<Vec<u8>>) -> u64 {
    let Some(response) = response else {
        return 0;
    };
    let length = response.len() as u64;
    let pointer = Box::into_raw(response.into_boxed_slice()).cast::<u8>();
    // Each result returns two wasm32 words without a shared mutable output slot.
    (length << 32) | pointer as u32 as u64
}

/// # Safety
/// `input` must be readable for `length` initialized bytes.
#[no_mangle]
pub unsafe extern "C" fn stroke_encode(input: *const u8, length: usize) -> u64 {
    output(encode(unsafe { from_raw_parts(input, length) }))
}

/// # Safety
/// `input` must be readable for `length` initialized bytes.
#[no_mangle]
pub unsafe extern "C" fn stroke_decode(input: *const u8, length: usize) -> u64 {
    output(decode(unsafe { from_raw_parts(input, length) }))
}
