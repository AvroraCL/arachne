//! Prepare a Cycles viewport readback rectangle and identify completed frames.

use crate::render_png::fingerprint_render_png;
use std::collections::hash_map::DefaultHasher;
use std::ffi::{c_char, CStr};
use std::hash::Hasher;
use std::path::Path;
use std::slice::from_raw_parts;

#[repr(C)]
pub struct Capture {
    left: u32,
    bottom: u32,
    width: u32,
    height: u32,
    zoom: f64,
}

fn capture_geometry(
    corners: &[[f64; 2]; 4],
    region: [u32; 2],
    framebuffer: [u32; 2],
    fit: bool,
) -> Option<Capture> {
    if region.contains(&0) || corners.iter().flatten().any(|n| !n.is_finite()) {
        return None;
    }
    let [left, bottom] = corners
        .iter()
        .fold([f64::INFINITY; 2], |[x, y], &[a, b]| [x.min(a), y.min(b)]);
    let [right, top] = corners
        .iter()
        .fold([f64::NEG_INFINITY; 2], |[x, y], &[a, b]| {
            [x.max(a), y.max(b)]
        });
    if fit {
        if right <= left || top <= bottom {
            return None;
        }
        let horizontal = f64::from(region[0]) / (right - left);
        let vertical = f64::from(region[1]) / (top - bottom);
        let scale = horizontal.min(vertical) * 0.98;
        let base = std::f64::consts::SQRT_2;
        let zoom = ((base * scale.sqrt() - base) * 50.0).clamp(-30.0, 550.0);
        return Some(Capture {
            left: 0,
            bottom: 0,
            width: 0,
            height: 0,
            zoom,
        });
    }
    let pixel = |value: f64, axis: usize| {
        let extent = f64::from(framebuffer[axis]);
        (value * extent / f64::from(region[axis]))
            .round_ties_even()
            .clamp(0.0, extent) as u32
    };
    let [left, bottom, right, top] = [
        pixel(left, 0),
        pixel(bottom, 1),
        pixel(right, 0),
        pixel(top, 1),
    ];
    let (width, height) = (right - left, top - bottom);
    (width.min(height) >= 16).then_some(Capture {
        left,
        bottom,
        width,
        height,
        zoom: 0.0,
    })
}

#[no_mangle]
pub extern "C" fn arachne_cycles_capture_geometry_v1(
    corners: &[[f64; 2]; 4],
    region: &[u32; 2],
    framebuffer: &[u32; 2],
    fit: bool,
    output: &mut Capture,
) -> bool {
    let Some(capture) = capture_geometry(corners, *region, *framebuffer, fit) else {
        return false;
    };
    *output = capture;
    true
}

/// # Safety
/// Pixels has count initialized float32 values in one contiguous buffer. The
/// output is writable and does not overlap the borrowed pixels.
#[no_mangle]
pub unsafe extern "C" fn arachne_cycles_frame_identity_v1(
    pixels: *const f32,
    count: usize,
    output: &mut u64,
) -> bool {
    if count == 0 {
        return false;
    }
    let samples = unsafe { from_raw_parts(pixels, count) };
    if !samples.iter().any(|n| *n != 0.0) {
        return false;
    }
    let bytes = unsafe { from_raw_parts(pixels.cast::<u8>(), std::mem::size_of_val(samples)) };
    let mut hash = DefaultHasher::new();
    hash.write(bytes);
    *output = hash.finish();
    true
}

/// Verify the completed PNG before publishing it to the viewport session.
/// Returns 1 for a valid frame, 0 for invalid dimensions or header, and 2
/// for an invalid path or an I/O error.
///
/// # Safety
/// Path is a readable NUL-terminated UTF-8 path. Output is writable and
/// disjoint from the path.
#[no_mangle]
pub unsafe extern "C" fn arachne_cycles_frame_png_v1(
    path: *const c_char,
    width: u32,
    height: u32,
    output: &mut [u8; 64],
) -> u8 {
    let Ok(path) = (unsafe { CStr::from_ptr(path) }).to_str() else {
        return 2;
    };
    match fingerprint_render_png(Path::new(path), [width, height], None, false) {
        Ok(Some(sha256)) => {
            output.copy_from_slice(sha256.as_bytes());
            1
        }
        Ok(None) => 0,
        Err(_) => 2,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crop_rounds_ties_to_even_and_clips_to_the_framebuffer() {
        let corners = [[-3.0, 21.5], [65.5, 21.5], [65.5, 89.0], [-3.0, 89.0]];
        let crop = capture_geometry(&corners, [100, 100], [100, 80], false).unwrap();
        assert_eq!(
            [crop.left, crop.bottom, crop.width, crop.height],
            [0, 17, 66, 54]
        );
        let crop = capture_geometry(&corners, [100, 100], [100, 100], false).unwrap();
        assert_eq!(
            [crop.left, crop.bottom, crop.width, crop.height],
            [0, 22, 66, 67]
        );
        assert!(capture_geometry(&corners, [100, 100], [12, 12], false).is_none());
    }

    #[test]
    fn frame_identity_skips_zeroes_and_tracks_the_exact_float_bytes() {
        let identity = |pixels: &[f32]| {
            let mut result = 0;
            unsafe { arachne_cycles_frame_identity_v1(pixels.as_ptr(), pixels.len(), &mut result) }
                .then_some(result)
        };
        assert_eq!(identity(&[0.0, -0.0, 0.0, 0.0]), None);
        let pixels = [0.125, 0.25, 0.5, 1.0];
        assert_eq!(identity(&pixels), identity(&pixels.to_vec()));
        assert_ne!(identity(&pixels), identity(&[0.125, 0.25, 0.5, 0.5]));
        assert!(identity(&[f32::NAN]).is_some());
    }

    #[test]
    fn png_publication_checks_dimensions_and_hashes_the_encoded_frame() {
        use std::{ffi::CString, fs, time::SystemTime};

        let mut bytes = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut bytes, 2, 3);
            encoder.set_color(png::ColorType::Rgba);
            encoder.set_depth(png::BitDepth::Sixteen);
            let mut writer = encoder.write_header().unwrap();
            writer.write_image_data(&[0; 48]).unwrap();
            writer.finish().unwrap();
        }
        let id = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path =
            std::env::temp_dir().join(format!("arachne-frame-{}-{id}.png", std::process::id()));
        let native = CString::new(path.to_str().unwrap()).unwrap();
        fs::write(&path, &bytes).unwrap();
        let mut sha = [0; 64];
        assert_eq!(
            unsafe { arachne_cycles_frame_png_v1(native.as_ptr(), 2, 3, &mut sha) },
            1
        );
        assert_eq!(
            sha,
            crate::file_hash::sha256_reader(&bytes[..])
                .unwrap()
                .as_bytes()
        );
        assert_eq!(
            unsafe { arachne_cycles_frame_png_v1(native.as_ptr(), 3, 2, &mut sha) },
            0
        );
        fs::write(&path, &bytes[..24]).unwrap();
        assert_eq!(
            unsafe { arachne_cycles_frame_png_v1(native.as_ptr(), 2, 3, &mut sha) },
            0
        );
        fs::remove_file(path).unwrap();
        assert_eq!(
            unsafe { arachne_cycles_frame_png_v1(native.as_ptr(), 2, 3, &mut sha) },
            2
        );
    }
}
