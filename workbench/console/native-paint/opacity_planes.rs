//! Assemble the cropped PNG textures used by live opacity changes.

use crate::document_png::{document_png_info, encode_scanlines_with_level};
use crate::document_dimensions::{EDITING_SIDE, GRID};
use crate::document_raster::{backdrop_mask_grid, render_document, DocumentInput, OutputFrame};
use crate::filters::alpha_bounds_from_rows;
use crate::framed_document::pack_frame;
use png::ColorType;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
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

fn encode_raster<'a>(
    packet: &mut Vec<u8>,
    [x, y]: [usize; 2],
    [width, height]: [usize; 2],
    color: ColorType,
    row: impl Fn(usize) -> &'a [u8],
) -> Result<Option<Header>, png::EncodingError> {
    let channels = color.samples();
    let rows = (0..height).map(|y| &row(y)[channels - 1..]);
    let [top, bottom, left, right] = alpha_bounds_from_rows(rows, width, height, channels);
    if bottom == 0 {
        return Ok(None);
    }
    let (width, height) = (right - left, bottom - top);
    let info = document_png_info(width as u32, height as u32, color, 0, &[]);
    let start = packet.len();
    encode_scanlines_with_level(info, &mut *packet, 1, |stream| {
        for y in top..bottom {
            stream.write_all(&row(y)[left * channels..right * channels])?;
        }
        Ok(())
    })?;
    Ok(Some(Header::Raster {
        bounds: [x + left, y + top, width, height],
        length: packet.len() - start,
    }))
}

fn prepend_header(packet: &mut Vec<u8>, entries: &[Option<Header>]) {
    let metadata = serde_json::to_vec(entries).expect("opacity headers are serializable");
    packet.splice(..0, (metadata.len() as u32).to_le_bytes().into_iter().chain(metadata));
}

#[derive(Deserialize)]
pub(crate) struct Plane {
    mode: String,
    ids: Vec<String>,
    opacity: Option<f64>,
    bounds: Option<[f64; 4]>,
}

fn crop([left, top, right, bottom]: [f64; 4]) -> Option<[usize; 4]> {
    let leading = |edge: f64| ((edge * GRID).floor() - 2.0) as usize;
    let trailing = |edge: f64| (((edge * GRID).ceil() + 2.0) as usize).min(EDITING_SIDE);
    let (left, top) = (leading(left), leading(top));
    let width = trailing(right).checked_sub(left)?;
    let height = trailing(bottom).checked_sub(top)?;
    let side = width.max(height);
    if side == 0 || side > EDITING_SIDE / 2 {
        return None;
    }
    Some([left.min(EDITING_SIDE - side), top.min(EDITING_SIDE - side), side, side])
}

pub(crate) fn render_backdrop_planes(
    input: &DocumentInput, planes: Vec<Plane>,
) -> Result<Vec<u8>, Box<dyn std::error::Error>> {
    let document = input.embedded_documents.get(&input.image_document_id)
        .ok_or("图像文档不存在")?;
    let layers = document["layers"].as_array().ok_or("图像图层无效")?;
    let layers: HashMap<_, _> = layers.iter()
        .filter_map(|layer| Some((layer["id"].as_str()?, layer)))
        .collect();
    let mut entries = Vec::with_capacity(planes.len());
    let mut packet = Vec::new();
    for plane in planes {
        let selected: Vec<_> = plane.ids.iter().filter_map(|id| layers.get(id.as_str()).copied()).collect();
        let entry = if selected.is_empty() {
            None
        } else if plane.mode == "invert" {
            let [layer] = selected.as_slice() else { return Err("反相预览图层无效".into()); };
            if let Some(mask) = backdrop_mask_grid(layer, &input.assets)? {
                encode_raster(&mut packet, [0; 2], [EDITING_SIDE; 2], ColorType::Grayscale,
                    |y| &mask[y * EDITING_SIDE..][..EDITING_SIDE])?
            } else {
                Some(Header::Uniform { opacity: plane.opacity.ok_or("反相预览缺少不透明度")? })
            }
        } else {
            let mut source = serde_json::json!({ "colorSpace": document["colorSpace"], "layers": [] });
            source["layers"] = Value::Array(selected.into_iter().map(|layer| {
                let mut layer = layer.clone();
                layer["parentId"] = Value::Null;
                layer["blend"] = Value::String("normal".into());
                layer
            }).collect());
            let sources = HashMap::from([(input.image_document_id.clone(), source)]);
            let region = plane.bounds.and_then(crop).unwrap_or([0, 0, EDITING_SIDE, EDITING_SIDE]);
            render_document(&input.image_document_id, &sources, &input.assets,
                OutputFrame::GridRegion(region), |pixels, side, frame, space| {
                    let packed = pack_frame(pixels, side, frame, space);
                    let [width, height] = frame.target;
                    Ok(encode_raster(&mut packet, [region[0], region[1]], [width, height],
                        ColorType::Rgba, |y| packed[y * width..][..width].as_flattened())?)
                })?
        };
        entries.push(entry);
    }
    prepend_header(&mut packet, &entries);
    Ok(packet)
}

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
        encode_raster(packet, [self.x, self.y], [self.width, self.height], color, row)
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
    prepend_header(&mut packet, &entries);
    *length = packet.len();
    Box::into_raw(packet.into_boxed_slice()).cast()
}
