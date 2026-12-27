//! Validate preview requests without moving stroke samples or image data across the ABI.

use crate::document_dimensions::{valid_move_strip, EDITING_SIDE};
use serde::Deserialize;
use serde_json::{json, Value};

use super::stroke_queue::QUEUE_LIMIT;
const TARGET_ERROR: &str = "实时预览仅接受当前目标的笔触、变换或材质参数";
const BATCH_ERROR: &str = "实时笔触批次无效";
const MIXED_BATCH: &str = "图像笔触必须属于同一文档，材质笔触必须属于同一图层和目标";
const WINDOW_ERROR: &str = "局部预览范围无效";

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct Operation {
    op: Value,
    action: Value,
    kind: Value,
    library: Value,
    document_id: Value,
    layer_id: Value,
    id: Value,
    target: Value,
    has_stroke: bool,
    has_marking: bool,
    keys: Vec<String>,
}

impl Operation {
    fn marking(&self) -> bool {
        self.has_marking
            && self.has_stroke
            && (self.op == "addMasked" && self.kind == "fill"
                || self.op == "updateMark" && self.id.is_string())
    }
    pub(super) fn stroke(&self) -> Option<[&str; 4]> {
        if !self.has_stroke {
            return None;
        }
        let target = self.target.as_str()?;
        match self.op.as_str()? {
            "image" if self.action == "stroke" && matches!(target, "pixels" | "mask") => Some([
                "image",
                self.document_id.as_str()?,
                self.layer_id.as_str()?,
                target,
            ]),
            "stroke" if matches!(target, "material" | "mask") => {
                Some(["material", "surface", self.id.as_str()?, target])
            }
            _ => None,
        }
    }

    fn allowed(
        &self,
        layer: Option<&Layer>,
        registered_material: bool,
        channels: &[String],
    ) -> bool {
        let keys_allowed = |allowed: &[&str]| {
            !self.keys.is_empty() && self.keys.iter().all(|key| allowed.contains(&key.as_str()))
        };
        match self.op.as_str().unwrap_or_default() {
            "image" => match self.action.as_str().unwrap_or_default() {
                "stroke" | "transform" | "clear" | "updateLayer" | "layoutLayers"
                | "transformMask" => true,
                "addLayer" => matches!(self.kind.as_str(), Some("gradient" | "shape")),
                _ => false,
            },
            "shader" | "stroke" | "transformUV" => true,
            "library" => {
                self.library == "materials" && self.action == "update" && registered_material
            }
            "base" | "baseChannels" => {
                !self.keys.is_empty() && self.keys.iter().all(|key| channels.contains(key))
            }
            "update" => layer.is_some_and(|layer| {
                if keys_allowed(&["geometryMask"]) || keys_allowed(&["maskEnabled"]) { return true; }
                let allowed: &[&str] = match (layer.kind.as_str(), layer.projected, layer.uv) {
                    ("group", _, _) => &["opacity", "maskEffects"],
                    ("fill", _, _) => &[
                        "opacity",
                        "values",
                        "layerEffects",
                        "maskEffects",
                        "tiling",
                        "fillProjection",
                    ],
                    ("decal", true, _) => &["opacity", "values", "layerEffects", "maskEffects", "projector"],
                    ("decal", false, true) => &[
                        "opacity",
                        "values",
                        "layerEffects",
                        "maskEffects",
                        "x",
                        "y",
                        "scale",
                        "rotation",
                        "uvScale",
                    ],
                    ("decal", false, false) => &[
                        "opacity",
                        "values",
                        "layerEffects",
                        "maskEffects",
                        "x",
                        "y",
                        "scale",
                        "rotation",
                    ],
                    _ => &["opacity", "values", "layerEffects", "maskEffects"],
                };
                keys_allowed(allowed)
            }),
            _ => false,
        }
    }
}

#[derive(Deserialize)]
struct Layer {
    kind: String,
    projected: bool,
    uv: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Drafts {
    #[serde(default)]
    document_id: Value,
    in_document: bool,
    operation: Option<Operation>,
    batch: Option<Vec<Operation>>,
    has_batch: bool,
    layer: Option<Layer>,
    #[serde(default)]
    registered_material: bool,
    #[serde(default)]
    channels: Vec<String>,
}

fn validate_drafts(request: Drafts) -> Result<(), &'static str> {
    if request.has_batch {
        let batch = request
            .batch
            .filter(|batch| request.operation.is_none() && (1..=QUEUE_LIMIT).contains(&batch.len()))
            .ok_or(BATCH_ERROR)?;
        if !request.in_document && batch.iter().all(Operation::marking) {
            return Ok(());
        }
        let first = batch[0].stroke().ok_or(MIXED_BATCH)?;
        if request.in_document && (first[0] != "image" || request.document_id != first[1]) {
            return Err(MIXED_BATCH);
        }
        if batch[1..].iter().any(|edit| {
            edit.stroke().is_none_or(|target| {
                if first[0] == "image" {
                    target[..2] != first[..2]
                } else {
                    target != first
                }
            })
        }) {
            return Err(MIXED_BATCH);
        }
    } else if let Some(edit) = request.operation {
        if !request.in_document && edit.marking() {
            return Ok(());
        }
        // Layer comp comparisons are read-only drafts scoped to the requested image.
        if request.in_document
            && edit.op == "image"
            && edit.document_id == request.document_id
            && edit.action == "applyComp"
            && edit.keys == ["name"]
        {
            return Ok(());
        }
        if request.in_document && (edit.op != "image" || edit.document_id != request.document_id)
            || !edit.allowed(
                request.layer.as_ref(),
                request.registered_material,
                &request.channels,
            )
        {
            return Err(TARGET_ERROR);
        }
    }
    Ok(())
}

pub(super) fn valid_window(window: &Value, sizes: &[u64]) -> bool {
    let Some([x, y, side]) = window.as_array().map(Vec::as_slice) else {
        return false;
    };
    let (Some(x), Some(y), Some(side)) = (x.as_u64(), y.as_u64(), side.as_u64()) else {
        return false;
    };
    let limit = EDITING_SIDE as u64;
    sizes.contains(&side) && x <= limit - side && y <= limit - side
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Image {
    resolution: Value,
    #[serde(default)]
    window: Value,
    has_window: bool,
    window_only: Value,
    #[serde(default)]
    brush_tile: Value,
    has_brush_tile: bool,
    inspect: bool,
    isolated: bool,
    before_adjustment: bool,
    opacity: bool,
    moving: bool,
    document_view: bool,
    histogram: Value,
    #[serde(default)]
    hue_sample: Value,
    #[serde(default)]
    has_hue_sample: bool,
    has_edits: bool,
    image_edits: bool,
}

fn validate_image(request: Image) -> Result<(), &'static str> {
    let Image {
        resolution,
        window,
        has_window,
        window_only,
        brush_tile,
        has_brush_tile,
        inspect,
        isolated,
        before_adjustment,
        opacity,
        moving,
        document_view,
        histogram,
        hue_sample,
        has_hue_sample,
        has_edits,
        image_edits,
    } = request;
    let resolution = resolution.as_u64().unwrap_or(0);
    if has_brush_tile
        && (has_edits
            || has_window
            || inspect
            || isolated
            || before_adjustment
            || resolution != 256
            || !brush_tile["layerId"].is_string()
            || !valid_window(
                &brush_tile["window"],
                &crate::brush_tile_wire::BRUSH_TILE_SIDES,
            ))
    {
        return Err("笔刷局部底图范围无效");
    }
    // A saved composite may fit a narrow strip, just like a moving
    // foreground. Drafts and isolated masks still require square windows.
    let strip = window_only == true
        && (moving || isolated) != document_view
        && !has_edits
        && !inspect
        && serde_json::from_value::<[usize; 4]>(window.clone()).is_ok_and(valid_move_strip);
    if !window_only.is_boolean()
        || window_only == true && !has_window
        || has_window
            && (!strip && !valid_window(&window, &[256, 512, 768, 1024, 1536, 2048])
                || isolated && (has_edits || inspect)
                || before_adjustment
                || !has_edits && resolution != 256
                || !image_edits)
    {
        return Err(WINDOW_ERROR);
    }
    if ![64, 128, 256, 512, 1024, EDITING_SIDE as u64].contains(&resolution)
        || resolution == EDITING_SIDE as u64 && has_window
    {
        return Err("图像预览尺寸无效");
    }
    if opacity
        && (resolution != EDITING_SIDE as u64
            || has_edits
            || inspect
            || isolated
            || before_adjustment
            || has_window
            || has_brush_tile)
    {
        return Err("不透明度交互预览参数无效");
    }
    if before_adjustment && (has_edits || inspect || isolated || resolution > 512) {
        return Err("图像调整采样参数无效");
    }
    if !histogram.is_boolean()
        || histogram == true
            && (!before_adjustment
                || resolution != 256
                || has_window
                || has_brush_tile
                || moving
                || document_view)
    {
        return Err("图像直方图采样参数无效");
    }
    if has_hue_sample
        && (!before_adjustment
            || resolution != 512
            || histogram == true
            || document_view
            || !super::drawing_validation::vector::<2>(&hue_sample)
                .is_some_and(|point| point.into_iter().all(|axis| (0.0..=1.0).contains(&axis))))
    {
        return Err("图像取色坐标无效");
    }
    if moving
        && (!has_window || has_edits || has_brush_tile || inspect || isolated || before_adjustment)
    {
        return Err("移动图层预览参数无效");
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Material {
    format: Value,
    resolution: Value,
    raw_layer: Value,
    has_drafts: bool,
    inspect: bool,
    isolated: bool,
    picking: bool,
    #[serde(default)]
    pick_uv: Value,
}

fn validate_material(request: Material) -> Result<(), &'static str> {
    let Material {
        format,
        resolution,
        raw_layer,
        has_drafts,
        inspect,
        isolated,
        picking,
        pick_uv,
    } = request;
    if !matches!(format.as_str(), Some("legacy" | "pbr8")) {
        return Err("实时贴图格式无效");
    }
    if !raw_layer.is_boolean()
        || raw_layer == true && (has_drafts || inspect || !isolated || resolution != 256 || picking)
    {
        return Err("图层缩略图仅支持已保存的单层 256px 预览");
    }
    if picking {
        let unit = |value: &Value| {
            value
                .as_f64()
                .is_some_and(|value| (0.0..=1.0).contains(&value))
        };
        if !pick_uv
            .as_array()
            .is_some_and(|uv| uv.len() == 2 && uv.iter().all(unit))
        {
            return Err("表面 UV 坐标无效");
        }
    } else if !resolution.as_u64().and_then(|n| usize::try_from(n).ok())
        .is_some_and(|side| crate::material_resolution::PREVIEW_SIDES.contains(&side)) {
        return Err("实时预览分辨率无效");
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(tag = "check", rename_all = "camelCase")]
enum Request {
    Drafts(Drafts),
    Stroke { operation: Operation },
    Image(Image),
    Material(Material),
}

pub(super) fn process(bytes: &[u8]) -> Value {
    let result = match serde_json::from_slice(bytes) {
        Ok(Request::Drafts(value)) => validate_drafts(value),
        Ok(Request::Stroke { operation }) => return json!(operation.stroke()),
        Ok(Request::Image(value)) => validate_image(value),
        Ok(Request::Material(value)) => validate_material(value),
        Err(_) => Err("实时预览参数无效"),
    };
    match result {
        Ok(()) => json!(true),
        Err(error) => json!({ "error": error }),
    }
}
