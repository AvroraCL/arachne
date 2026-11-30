//! Browser operations backed by the shared working color profiles.

use super::render_output::exr_matrix;
use crate::working_display::{
    display_required, display_rgba, hex_bytes, profile, profiles, write_transfer_table,
    DEFAULT_EXR, IDENTITY, TABLE_BYTES,
};
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::{json, Value};

const INVALID: &str = "工作色域或颜色数值无效";

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
enum Request {
    Catalog,
    Matrix { space: String },
    PreferredExr { space: String },
    ExrSource { space: String, destination: String },
    Lab { space: String, hex: String },
    Hex { space: String, lab: [f64; 3] },
    Swatch { id: usize, hex: String, p3: bool },
}

pub(super) fn process(payload: &[u8]) -> Result<Value, &'static str> {
    let value = match serde_json::from_slice(payload).map_err(|_| INVALID)? {
        Request::Catalog => {
            let profiles: IndexMap<_, _> = profiles()
                .iter()
                .enumerate()
                .map(|(id, profile)| {
                    (
                        profile.id,
                        json!({"id":id,"matrix":profile.to_srgb.is_some(),"wide":profile.wide()}),
                    )
                })
                .collect();
            json!(profiles)
        }
        Request::Matrix { space } => json!(profile(&space).srgb_to_working()),
        Request::PreferredExr { space } => json!(profile(&space).exr.unwrap_or(DEFAULT_EXR)),
        Request::ExrSource { space, destination } => {
            let Some(profile) = profiles().iter().find(|profile| profile.id == space) else {
                return Ok(json!({"inverseSource":false}));
            };
            if profile.exr == Some(destination.as_str()) {
                json!({"sourceMatrix":null,"inverseSource":false})
            } else if let Some(exr) = profile.exr {
                json!({"sourceMatrix":exr_matrix(exr).unwrap_or(IDENTITY),"inverseSource":true})
            } else if let Some(matrix) = profile.to_srgb {
                json!({"sourceMatrix":matrix,"inverseSource":false})
            } else {
                json!({"inverseSource":false})
            }
        }
        Request::Lab { space, hex } => json!(profile(&space).hex_to_lab(&hex).ok_or(INVALID)?),
        Request::Hex { space, lab } => {
            let ([r, g, b], clipped) = profile(&space).lab_to_rgb(lab);
            json!({"hex":format!("#{r:02x}{g:02x}{b:02x}"),"clipped":clipped})
        }
        Request::Swatch { id, hex, p3 } => {
            let [r, g, b] = hex_bytes(&hex).ok_or(INVALID)?;
            let mut rgba = [r, g, b, 255];
            display_rgba(id, p3, false, &mut rgba);
            json!(rgba[..3])
        }
    };
    Ok(value)
}

#[no_mangle]
pub extern "C" fn working_color_component(id: usize, value: f64, encode: bool) -> f64 {
    profiles()
        .get(id)
        .unwrap_or(&profiles()[0])
        .component(value, encode)
}

#[no_mangle]
pub extern "C" fn working_color_transfer_table(id: usize, output: &mut [u8; TABLE_BYTES]) {
    write_transfer_table(profiles().get(id).unwrap_or(&profiles()[0]), output);
}

#[no_mangle]
pub extern "C" fn working_color_needs_display(id: usize, p3: bool, gamut: bool) -> bool {
    display_required(id, p3, gamut)
}

/// # Safety
/// Pixels contains length initialized writable RGBA bytes.
#[no_mangle]
pub unsafe extern "C" fn convert_working_color_display(
    id: usize,
    p3: bool,
    gamut: bool,
    pixels: *mut u8,
    length: usize,
) {
    display_rgba(id, p3, gamut, unsafe {
        std::slice::from_raw_parts_mut(pixels, length)
    });
}
