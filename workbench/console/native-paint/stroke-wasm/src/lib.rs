//! Synchronous stroke codec for the workbench's Node process.

#[path = "../../stroke_inflate.rs"]
mod stroke_inflate;
#[path = "../../file_hash.rs"]
#[allow(dead_code)]
mod file_hash;
#[path = "../../model_history_digest.rs"]
mod model_history_digest;
mod surface_rebind;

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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    inverted: Option<bool>,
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

fn encode_block(input: &[u8]) -> Option<Block> {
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
    Some(Block {
        stroke_block,
        count,
        bindings,
        inverted: None,
    })
}

fn encode(input: &[u8]) -> Option<Vec<u8>> {
    serde_json::to_vec(&encode_block(input)?).ok()
}

fn decode(input: &[u8]) -> Option<Vec<u8>> {
    let block: Block = serde_json::from_slice(input).ok()?;
    decode_block(&block)
}

fn decode_block(block: &Block) -> Option<Vec<u8>> {
    let json = inflate(block.stroke_block.as_bytes())?;
    let (count, bindings) = inspect(&json)?;
    (count == block.count && bindings == block.bindings).then_some(json)
}

const EXISTING_BLOCK: u32 = u32::MAX;
const MAX_STAMPS: u64 = 1024;

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "stroke_compaction")]
extern "C" {
    fn measure(start: usize, end: usize) -> usize;
    fn copy_json(output: *mut u8, length: usize);
    fn record(start: usize, end: usize, block: *const u8, length: usize) -> bool;
}

fn plan(input: &[u8]) -> Option<Vec<[usize; 2]>> {
    let entries = input.chunks_exact(4);
    if !entries.remainder().is_empty() {
        return None;
    }
    let mut ranges = Vec::new();
    let mut start = 0;
    let mut stamps = 0u64;
    for (index, bytes) in entries.enumerate() {
        let entry = u32::from_le_bytes(bytes.try_into().unwrap());
        if entry == EXISTING_BLOCK {
            if start != index {
                ranges.push([start, index]);
            }
            start = index + 1;
            stamps = 0;
            continue;
        }
        // The low bit marks a mirrored stroke. The remaining bits count stamps.
        stamps += u64::from(entry >> 1) * (1 + u64::from(entry & 1));
        let end = index + 1;
        if end - start == MAX_STROKES || stamps >= MAX_STAMPS {
            ranges.push([start, end]);
            start = end;
            stamps = 0;
        }
    }
    // Leave the final incomplete run uncompressed.
    Some(ranges)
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

/// # Safety
/// The input buffer is readable for length initialized bytes.
#[no_mangle]
pub unsafe extern "C" fn stroke_freeze_surfaces(input: *const u8, length: usize) -> u64 {
    output(Some(surface_rebind::freeze(unsafe {
        from_raw_parts(input, length)
    })))
}

/// # Safety
/// The input buffer is readable for length initialized bytes.
#[no_mangle]
pub unsafe extern "C" fn stroke_migrate_surfaces(input: *const u8, length: usize) -> u64 {
    output(Some(surface_rebind::migrate(unsafe {
        from_raw_parts(input, length)
    })))
}

/// # Safety
/// `input` must be readable for `length` initialized bytes. Host callbacks
/// copy one stable range at a time and do not keep pointers into this module.
#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub unsafe extern "C" fn stroke_compact(input: *const u8, length: usize) -> bool {
    let Some(ranges) = plan(unsafe { from_raw_parts(input, length) }) else {
        return false;
    };
    for [start, end] in ranges {
        let length = unsafe { measure(start, end) };
        if !(1..=MAX_BYTES).contains(&length) {
            return false;
        }
        let mut json = vec![0; length];
        unsafe { copy_json(json.as_mut_ptr(), length) };
        let Some(block) = encode_block(&json).filter(|block| block.count == end - start) else {
            return false;
        };
        drop(json);
        let Ok(block) = serde_json::to_vec(&block) else {
            return false;
        };
        if !unsafe { record(start, end, block.as_ptr(), block.len()) } {
            return false;
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plans_exact_boundaries_and_stops_at_existing_blocks() {
        let mut entries = vec![2u32; 64];
        entries.extend([EXISTING_BLOCK, 1025, 2, EXISTING_BLOCK, 2, 2]);
        let bytes: Vec<u8> = entries.into_iter().flat_map(u32::to_le_bytes).collect();
        assert_eq!(plan(&bytes), Some(vec![[0, 64], [65, 66], [66, 67]]));
        assert_eq!(plan(&bytes[..bytes.len() - 1]), None);
    }
}
