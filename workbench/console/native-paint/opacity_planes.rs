//! Assemble the cropped PNG textures used by live opacity changes.

use crate::document_png::{document_png_info, encode_scanlines_with_level};
use crate::filters::alpha_bounds_from_rows;
use png::ColorType;
use serde::Serialize;
use std::ptr::{null, null_mut};
use std::slice::from_raw_parts;

#[repr(C)]
pub struct OpacityPlane {
    pixels: *const u8,
    stride: isize,
    width: usize,
    height: usize,
    x: usize,
    y: usize,
    opacity: f64,
    kind: u8,
}

#[derive(Serialize)]
#[serde(untagged)]
enum Header {
    Uniform {
        opacity: f64,
    },
    Raster {
        #[serde(rename = "box")]
        bounds: [usize; 4],
        length: usize,
    },
}

type ReadPlane = unsafe extern "C" fn(usize, &mut OpacityPlane) -> bool;

impl OpacityPlane {
    // The caller keeps the logical rows readable until the next ReadPlane call.
    unsafe fn encode(&self, packet: &mut Vec<u8>) -> Result<Option<Header>, png::EncodingError> {
        let (color, channels) = match self.kind {
            1 => {
                return Ok(Some(Header::Uniform {
                    opacity: self.opacity,
                }))
            }
            2 => (ColorType::Grayscale, 1),
            3 => (ColorType::Rgba, 4),
            _ => return Ok(None),
        };
        let row = |y| unsafe {
            from_raw_parts(
                self.pixels.offset(y as isize * self.stride),
                self.width * channels,
            )
        };
        let alpha = channels - 1;
        let rows = (0..self.height).map(|y| &row(y)[alpha..]);
        let [top, bottom, left, right] =
            alpha_bounds_from_rows(rows, self.width, self.height, channels);
        if bottom == 0 {
            return Ok(None);
        }
        let width = right - left;
        let height = bottom - top;
        let info = document_png_info(width as u32, height as u32, color, 0, &[]);
        let start = packet.len();
        encode_scanlines_with_level(info, &mut *packet, 1, |stream| {
            for y in top..bottom {
                stream.write_all(&row(y)[left * channels..right * channels])?;
            }
            Ok(())
        })?;
        Ok(Some(Header::Raster {
            bounds: [self.x + left, self.y + top, width, height],
            length: packet.len() - start,
        }))
    }
}

/// # Safety
/// The callback fills one descriptor per request, with kind 0 (absent),
/// 1 (uniform opacity), 2 (gray mask) or 3 (RGBA). For raster planes, width
/// and height are positive and fit a PNG. Each logical row contains width
/// packed samples, remains readable until the next callback, and can be
/// addressed by a signed byte stride. Free the packet with
/// arachne_free_document_png_v1.
#[no_mangle]
pub unsafe extern "C" fn arachne_encode_opacity_planes_v1(
    count: usize,
    read_plane: ReadPlane,
    length: &mut usize,
) -> *mut u8 {
    *length = 0;
    let mut entries = Vec::with_capacity(count);
    let mut packet = Vec::new();
    for index in 0..count {
        let mut plane = OpacityPlane {
            pixels: null(),
            stride: 0,
            width: 0,
            height: 0,
            x: 0,
            y: 0,
            opacity: 0.0,
            kind: 0,
        };
        if !unsafe { read_plane(index, &mut plane) } {
            return null_mut();
        }
        let Ok(entry) = (unsafe { plane.encode(&mut packet) }) else {
            return null_mut();
        };
        entries.push(entry);
    }
    let metadata = serde_json::to_vec(&entries).expect("opacity headers are serializable");
    packet.splice(
        ..0,
        (metadata.len() as u32)
            .to_le_bytes()
            .into_iter()
            .chain(metadata),
    );
    *length = packet.len();
    Box::into_raw(packet.into_boxed_slice()).cast()
}
