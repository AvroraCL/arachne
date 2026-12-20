//! Browser operations backed by the shared working color profiles.

use super::material_graph::working_space_label;
use super::render_output::exr_matrix;
use crate::transfer::{linear_luminance64, working_component};
use crate::working_display::{
    display_required, display_rgba, hex_bytes, profile, profiles, write_transfer_table,
    DEFAULT_EXR, IDENTITY, TABLE_BYTES,
};
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeSet;

const INVALID: &str = "工作色域或颜色数值无效";

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
enum Request {
    Catalog,
    Matrix { space: String },
    PreferredExr { space: String },
    ProjectSpace { spaces: BTreeSet<String> },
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
        Request::ProjectSpace { spaces } => json!(project_space(spaces)?),
        Request::Matrix { space } => json!(profile(&space).srgb_to_working()),
        Request::PreferredExr { space } => json!(profile(&space).exr.unwrap_or(DEFAULT_EXR)),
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

fn project_space(mut spaces: BTreeSet<String>) -> Result<String, &'static str> {
    spaces.remove("linear");
    if spaces
        .iter()
        .any(|space| working_space_label(space).is_none())
    {
        return Err(INVALID);
    }
    if spaces.len() < 2 {
        return Ok(spaces.into_iter().next().unwrap_or_else(|| "srgb".into()));
    }
    spaces.retain(|space| !matches!(space.as_str(), "gray-g22" | "gray-linear"));
    if spaces.len() < 2 {
        return Ok(spaces
            .into_iter()
            .next()
            .unwrap_or_else(|| "gray-g22".into()));
    }
    let rec709 = |space: &str| matches!(space, "srgb" | "linear-srgb" | "rec709" | "rec709-g24");
    let target = if spaces.iter().all(|space| rec709(space)) {
        "srgb"
    } else if spaces
        .iter()
        .all(|space| rec709(space) || matches!(space.as_str(), "display-p3" | "linear-p3"))
    {
        "display-p3"
    } else {
        // AP0 has the broadest built-in RGB primaries for mixed wide-gamut projects.
        "aces2065-1"
    };
    Ok(target.into())
}

pub(super) fn exr_source(space: &str, destination: &str) -> Value {
    let Some(profile) = profiles().iter().find(|profile| profile.id == space) else {
        return json!({"inverseSource":false});
    };
    if profile.exr == Some(destination) {
        json!({"sourceMatrix":null,"inverseSource":false})
    } else if let Some(exr) = profile.exr {
        json!({"sourceMatrix":exr_matrix(exr).unwrap_or(IDENTITY),"inverseSource":true})
    } else if let Some(matrix) = profile.to_srgb {
        json!({"sourceMatrix":matrix,"inverseSource":false})
    } else {
        json!({"inverseSource":false})
    }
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

fn rgb_bytes(rgb: u32) -> [u8; 3] {
    let [_, r, g, b] = rgb.to_be_bytes();
    [r, g, b]
}

#[no_mangle]
pub extern "C" fn paint_color_hsv(rgb: u32, output: &mut [f64; 3]) {
    let [r, g, b] = rgb_bytes(rgb).map(|value| f64::from(value) / 255.0);
    let value = r.max(g).max(b);
    let delta = value - r.min(g).min(b);
    let sector = if delta == 0.0 {
        0.0
    } else if value == r {
        (g - b) / delta
    } else if value == g {
        (b - r) / delta + 2.0
    } else {
        (r - g) / delta + 4.0
    };
    let saturation = if value == 0.0 { 0.0 } else { delta / value };
    *output = [(sector * 60.0 + 360.0) % 360.0, saturation, value];
}

fn hsv_rgb(hue: f64, saturation: f64, value: f64) -> [u8; 3] {
    [5.0, 3.0, 1.0].map(|offset| {
        let k = (offset + hue / 60.0) % 6.0;
        let channel = value - value * saturation * k.min(4.0 - k).clamp(0.0, 1.0);
        rounded_byte(channel * 255.0)
    })
}

fn rounded_byte(value: f64) -> u8 {
    let integer = value as u8;
    integer + ((value - f64::from(integer)) >= 0.5) as u8
}

#[no_mangle]
pub extern "C" fn paint_color_rgb(hue: f64, saturation: f64, value: f64) -> u32 {
    let [r, g, b] = hsv_rgb(hue, saturation, value);
    u32::from_be_bytes([0, r, g, b])
}

#[no_mangle]
pub extern "C" fn paint_color_gray(rgb: u32, gamma: bool) -> u8 {
    let bytes = rgb_bytes(rgb).map(f64::from);
    let light = if gamma {
        let decode = working_component::<false>("gray-g22");
        let linear = linear_luminance64(bytes.map(|value| decode(value / 255.0)));
        working_component::<true>("gray-g22")(linear) * 255.0
    } else {
        linear_luminance64(bytes)
    };
    rounded_byte(light)
}

/// # Safety
/// Output points to width * height initialized writable RGBA pixels.
#[no_mangle]
pub unsafe extern "C" fn paint_color_field(
    id: usize,
    p3: bool,
    hue: f64,
    width: usize,
    height: usize,
    output: *mut u8,
) {
    let pixels = unsafe { std::slice::from_raw_parts_mut(output, width * height * 4) };
    let pure = hsv_rgb(hue, 1.0, 1.0).map(|byte| f64::from(byte) - 255.0);
    let last_row = height.saturating_sub(1).max(1) as f64;
    let last_column = width.saturating_sub(1).max(1) as f64;
    for (row, line) in pixels.chunks_exact_mut(width * 4).enumerate() {
        let value = 1.0 - row as f64 / last_row;
        for (column, pixel) in line.as_chunks_mut::<4>().0.iter_mut().enumerate() {
            let saturation = column as f64 / last_column;
            let [r, g, b] = pure.map(|delta| rounded_byte(value * (255.0 + delta * saturation)));
            *pixel = [r, g, b, 255];
        }
    }
    display_rgba(id, p3, false, pixels);
}

/// # Safety
/// Output points to count initialized writable RGBA pixels.
#[no_mangle]
pub unsafe extern "C" fn paint_color_ramp(
    id: usize,
    p3: bool,
    gray: bool,
    count: usize,
    output: *mut u8,
) {
    let pixels = unsafe { std::slice::from_raw_parts_mut(output, count * 4) };
    let intervals = count.saturating_sub(1).max(1) as f64;
    for (step, pixel) in pixels.as_chunks_mut::<4>().0.iter_mut().enumerate() {
        let [r, g, b] = if gray {
            [rounded_byte(step as f64 * 255.0 / intervals); 3]
        } else {
            hsv_rgb(step as f64 * 360.0 / intervals, 1.0, 1.0)
        };
        *pixel = [r, g, b, 255];
    }
    display_rgba(id, p3, false, pixels);
}

/// # Safety
/// Output holds side * side writable RGBA pixels, as for paint_color_field.
#[no_mangle]
pub unsafe extern "C" fn paint_color_wheel(
    id: usize,
    p3: bool,
    value: f64,
    side: usize,
    output: *mut u8,
) {
    let pixels = unsafe { std::slice::from_raw_parts_mut(output, side * side * 4) };
    let mid = (side as f64 - 1.) * 0.5;
    for (i, p) in pixels.as_chunks_mut::<4>().0.iter_mut().enumerate() {
        let x = (i % side) as f64 - mid;
        let y = (i / side) as f64 - mid;
        let radius = x.hypot(y);
        if radius > mid + 0.5 {
            *p = [0; 4];
            continue;
        }
        let h = y.atan2(x).to_degrees().rem_euclid(360.);
        let [r, g, b] = hsv_rgb(h, (radius / mid.max(1.)).min(1.), value);
        *p = [r, g, b, rounded_byte(255. * (mid + 0.5 - radius).min(1.))];
    }
    display_rgba(id, p3, false, pixels);
}
