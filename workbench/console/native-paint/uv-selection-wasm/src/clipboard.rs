//! Prepare copy/cut and paste operations on the same grid as the native compositor.

use super::selection_command::{clipped_shape, vector, SHAPE_FIELDS};
use crate::document_dimensions::{
    selection_padded_bounds, selection_pixel_bounds, EDITING_SIDE,
};
use serde::Deserialize;
use serde_json::{json, Map, Value};

type Point = [f64; 2];
const REGION_ERROR: &str = "图像复制选区无效";

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Origin {
    id: Option<String>,
    revision: Option<u64>,
    document_id: Option<String>,
    layer_id: Option<String>,
    target: Option<String>,
}

impl Origin {
    fn same_target(&self, other: &Self) -> bool {
        self.id == other.id
            && self.document_id == other.document_id
            && self.layer_id == other.layer_id
            && self.target == other.target
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CopiedImage {
    project_id: String,
    document_id: String,
    width: u32,
    height: u32,
    center: Point,
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Request {
    Copy {
        origin: Origin,
        region: Value,
        merged: bool,
        cut: bool,
        #[serde(default)]
        native: bool,
    },
    Cut {
        origin: Origin,
        current: Origin,
        region: Value,
    },
    Match {
        origin: Origin,
        current: Origin,
    },
    Placement {
        width: u32,
        height: u32,
        center: Option<Point>,
        fit: bool,
        #[serde(default)]
        native: bool,
    },
    Paste {
        image: CopiedImage,
        project_id: String,
        document_id: Option<String>,
        in_place: bool,
        #[serde(default)]
        native: bool,
        center: Option<Point>,
    },
}

fn region_fields(mut region: Value) -> Result<([f64; 4], Map<String, Value>), &'static str> {
    clipped_shape(&region, "clip", true).ok_or(REGION_ERROR)?;
    let rect = vector::<4>(&region["clip"]).ok_or(REGION_ERROR)?;
    let mut fields = Map::from_iter([("rect".to_owned(), json!(rect))]);
    for &key in SHAPE_FIELDS {
        if let Some(value) = region.as_object_mut().unwrap().shift_remove(key) {
            fields.insert(key.to_owned(), value);
        }
    }
    Ok((rect, fields))
}

fn side(native: bool) -> usize {
    if native { EDITING_SIDE * 2 } else { EDITING_SIDE }
}

fn center([left, top, right, bottom]: [f64; 4], feather: f64, native: bool) -> Point {
    let side = side(native);
    let frame = [side, side, side, side, 0, 0];
    let rect = [left, top, right, bottom];
    let [y0, y1, x0, x1] =
        selection_padded_bounds(frame, selection_pixel_bounds(frame, rect), feather);
    [
        ((x0 + x1) as f64) / (2 * side) as f64,
        ((2 * side - y0 - y1) as f64) / (2 * side) as f64,
    ]
}

fn placement(width: u32, height: u32, center: Option<Point>, fit: bool, native: bool) -> Value {
    let [x, y] = center.unwrap_or([0.5, 0.5]);
    let scale = f64::from(width.max(height)) / side(native) as f64;
    json!({"x":x, "y":y, "scale":if fit { scale.min(1.0) } else { scale }})
}

pub(super) fn plan(bytes: &[u8]) -> Result<Value, &'static str> {
    let request = serde_json::from_slice::<Request>(bytes).map_err(|_| "剪贴板参数无效")?;
    Ok(match request {
        Request::Copy {
            origin,
            region,
            merged,
            cut,
            native,
        } => {
            let (rect, mut body) = region_fields(region)?;
            if merged && cut {
                return Err("图像复制来源无效");
            }
            let center = center(
                rect,
                body.get("feather")
                    .and_then(Value::as_f64)
                    .unwrap_or_default(),
                native,
            );
            body.insert("revision".into(), json!(origin.revision));
            body.insert("documentId".into(), json!(origin.document_id));
            if merged {
                body.insert("merged".into(), json!(true));
            } else {
                body.insert("layerId".into(), json!(origin.layer_id));
            }
            if cut {
                body.insert("cut".into(), json!(true));
            }
            json!({"body":body, "center":center})
        }
        Request::Cut {
            origin,
            current,
            region,
        } => {
            if origin != current {
                return Err("原图层已变化，请重新剪切");
            }
            let (_, mut operation) = region_fields(region)?;
            operation.insert("action".into(), json!("cutPixels"));
            operation.insert("layerId".into(), json!(origin.layer_id));
            Value::Object(operation)
        }
        Request::Match { origin, current } => json!(origin.same_target(&current)),
        Request::Placement {
            width,
            height,
            center,
            fit,
            native,
        } => placement(width, height, center, fit, native),
        Request::Paste {
            image,
            project_id,
            document_id,
            in_place,
            native,
            center,
        } => {
            let original = in_place
                || (image.project_id == project_id
                    && document_id.as_deref() == Some(&image.document_id));
            placement(
                image.width,
                image.height,
                if original { Some(image.center) } else { center },
                false,
                native,
            )
        }
    })
}

pub(super) fn png_size(header: &[u8]) -> Result<[u32; 2], &'static str> {
    if header.len() < 24 || &header[..16] != b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR" {
        return Err("剪贴板 PNG 无效");
    }
    let width = u32::from_be_bytes(header[16..20].try_into().unwrap());
    let height = u32::from_be_bytes(header[20..24].try_into().unwrap());
    if !super::drawing_image_import::supported_size(width, height) {
        return Err("剪贴板 PNG 尺寸无效");
    }
    Ok([width, height])
}
