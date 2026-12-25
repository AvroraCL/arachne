//! Bridge between the assistant's mesh / DDS buffers and generic diagnostics.
use super::{STATE, V};
#[path = "image_edges.rs"]
mod image_edges;
#[path = "texel_density.rs"]
mod texel_density;

pub(super) fn density(p: [V; 3], [w, h]: [usize; 2]) -> f32 {
    let xyz = p.map(|v| [v[0] as f64, v[1] as f64, v[2] as f64]);
    let uv = p.map(|v| [v[3] as f64 * w as f64, v[4] as f64 * h as f64]);
    texel_density::stretch(xyz, uv).map_or(0., texel_density::minimum) as f32
}

// Caller copies the resulting mask before the next draw reuses coverage.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn assist_edges(bc3: bool) -> *const u8 {
    STATE.with_borrow_mut(|s| {
        let [w, h] = s.size;
        if w == 0 || h == 0 || s.source.size != s.size {
            return std::ptr::null();
        }
        let pixels = &mut s.source.pixels;
        if bc3 {
            let format = texpresso::Format::Bc3;
            if s.scratch.len() * 4 != format.compressed_size(w, h) {
                return std::ptr::null();
            }
            // Use exactly the bytes supplied by the DDS header's validated first level.
            let bytes: Vec<_> = s.scratch.iter().flat_map(|u| u.to_le_bytes()).collect();
            format.decompress(&bytes, w, h, pixels.as_flattened_mut());
        } else {
            for p in pixels.iter_mut() {
                p.swap(0, 2)
            }
        }
        s.coverage = image_edges::inspect(pixels, [w, h]);
        s.coverage.as_ptr()
    })
}
