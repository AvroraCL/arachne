//! Validate the font metadata shared by the editor and native asset intake.

use crate::{font_metadata::FontMetadata, transaction::valid_digest};
use serde_json::Value;

pub(crate) fn font_filename(id: &str, file: &str) -> bool {
    ["ttf", "otf"]
        .iter()
        .any(|extension| file == format!("font-{id}.{extension}"))
}

pub(crate) fn valid_font_metadata(metadata: &FontMetadata) -> bool {
    fn valid_name(name: &str) -> bool {
        !name.is_empty()
            && name.encode_utf16().count() <= 256
            && !name.bytes().any(|byte| byte < 32 || byte == 127)
    }
    valid_name(&metadata.family)
        && valid_name(&metadata.style)
        && metadata
            .weights
            .iter()
            .any(|(weight, _)| *weight == metadata.weight)
        && metadata
            .weights
            .iter()
            .all(|(weight, name)| (1..=1000).contains(weight) && valid_name(name))
}

pub fn valid_font_entry(id: &str, entry: &Value) -> bool {
    let Some(mut fields) = entry.as_object().cloned() else {
        return false;
    };
    let Some(file) = fields.remove("file") else {
        return false;
    };
    valid_digest(id)
        && file.as_str().is_some_and(|file| font_filename(id, file))
        && serde_json::from_value::<FontMetadata>(Value::Object(fields))
            .is_ok_and(|metadata| valid_font_metadata(&metadata))
}

#[cfg(target_arch = "wasm32")]
fn check_font(input: &[u8]) -> Option<Vec<u8>> {
    let (id, entry): (&str, Value) = serde_json::from_slice(input).ok()?;
    valid_font_entry(id, &entry).then(|| b"true".to_vec())
}

/// Input must be readable for length initialized bytes.
#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub unsafe extern "C" fn project_font_check(
    _operation: u32,
    input: *const u8,
    length: usize,
) -> u64 {
    crate::output(check_font(unsafe {
        std::slice::from_raw_parts(input, length)
    }))
}
