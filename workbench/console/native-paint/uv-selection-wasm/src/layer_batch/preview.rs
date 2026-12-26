//! Select the drawing layers and clipping bases required by a preview.

use super::{append_tree, ids, Error, Layer, Request, Tree};
use crate::document::{document_preview_dimensions, document_thumbnail_dimensions};
use crate::preview_request::valid_window;
use indexmap::IndexSet;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;

#[derive(Deserialize)]
pub(super) struct Options {
    #[serde(flatten)]
    source: Source,
    inspect: Option<Value>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Assets {
    asset: Option<String>,
    raster: Option<String>,
    mask_raster: Option<String>,
    #[serde(default)]
    clone_sources: Vec<Option<String>>,
    #[serde(default)]
    selection_sources: Vec<Option<String>>,
    #[serde(default)]
    brush_sources: Vec<Option<String>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Input {
    inspect: Option<Value>,
    isolated: Option<Value>,
    #[serde(default)]
    before_adjustment: Value,
    has_before: bool,
    #[serde(default)]
    move_plane: Value,
    moving: bool,
    resolution: f64,
    view: Option<[f64; 4]>,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(super) enum Sample {
    Eyedropper {
        #[serde(default)]
        target: Value,
        below: bool,
        ignore_adjustments: bool,
    },
    Layout {
        #[serde(default)]
        layer_ids: Value,
        #[serde(default)]
        point: Value,
        has_point: bool,
        resolution: Value,
    },
    Clone {
        #[serde(default)]
        target: Value,
        #[serde(default)]
        mode: Value,
    },
    Clipboard {
        #[serde(default)]
        target: Value,
        target_specified: bool,
        merged: Value,
        cut: Value,
    },
}

#[derive(Deserialize)]
struct MoveTiles {
    parts: [MoveTile; 2],
    interleaved: bool,
}

#[derive(Deserialize)]
struct MoveTile {
    id: Value,
    window: Value,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Sampling {
    source: String,
    #[serde(default)]
    target: Value,
    target_specified: bool,
    #[serde(default)]
    view: Value,
}

#[derive(Default, Serialize)]
struct SampleLayers {
    entries: Vec<PreviewLayer>,
    #[serde(skip_serializing_if = "Value::is_null")]
    patch: Value,
    #[serde(skip_serializing_if = "<[&str]>::is_empty")]
    clear: &'static [&'static str],
}

#[derive(Deserialize)]
#[serde(tag = "source", rename_all = "camelCase")]
enum Source {
    Composite,
    Isolated {
        target: Value,
    },
    BeforeAdjustment {
        target: Value,
    },
    Move {
        #[serde(default)]
        plane: Value,
        #[serde(default)]
        ids: Value,
    },
}

#[derive(Serialize)]
struct PreviewLayer {
    index: usize,
    detach: bool,
    unclip: bool,
}

impl PreviewLayer {
    fn source(index: usize) -> Self {
        Self {
            index,
            detach: false,
            unclip: false,
        }
    }
}

fn before(tree: &Tree<'_>, index: usize, base: Option<usize>) -> Vec<PreviewLayer> {
    let mut selected = Vec::new();
    tree.collect_before(index, base, &mut selected);
    selected
        .into_iter()
        .map(|(index, detach)| PreviewLayer {
            index,
            detach,
            unclip: false,
        })
        .collect()
}

fn find(layers: &[Layer], id: &Value) -> Option<usize> {
    let id = id.as_str()?;
    layers.iter().position(|layer| layer.id == id)
}

fn isolated(tree: &Tree<'_>, index: usize) -> Vec<PreviewLayer> {
    let mut descendants = Vec::new();
    append_tree(&mut descendants, &tree.children, index);
    std::iter::once(PreviewLayer {
        index,
        detach: true,
        unclip: true,
    })
    .chain(descendants.into_iter().map(PreviewLayer::source))
    .collect()
}

fn select(layers: &[Layer], source: &Source) -> Result<Vec<PreviewLayer>, Error> {
    match source {
        Source::Composite => Ok((0..layers.len()).map(PreviewLayer::source).collect()),
        Source::Isolated { target } => {
            let index = find(layers, target).ok_or("图像图层不存在")?;
            Ok(isolated(&Tree::new(layers)?, index))
        }
        Source::BeforeAdjustment { target } => {
            let index = find(layers, target)
                .filter(|&index| layers[index].kind == "adjustment")
                .ok_or("图像调整图层不存在")?;
            let tree = Tree::new(layers)?;
            Ok(before(&tree, index, tree.bases[index]))
        }
        Source::Move { plane, ids: input } => {
            const PARAMETERS: &str = "移动图层预览参数无效";
            const SELECTION: &str = "移动图层预览选择无效";
            let plane = plane
                .as_str()
                .filter(|plane| matches!(*plane, "background" | "content" | "underlay"))
                .ok_or(PARAMETERS)?;
            if input
                .as_array()
                .is_none_or(|ids| ids.is_empty() || ids.len() > layers.len())
            {
                return Err(PARAMETERS.into());
            }
            let ids = ids(input, layers.len(), SELECTION)?;
            let matches = |layer: &Layer| ids.contains(&layer.id.as_str());
            let selected: Vec<_> = layers
                .iter()
                .enumerate()
                .filter(|(_, layer)| matches(layer))
                .collect();
            if selected.len() != ids.len()
                || selected.iter().any(|(_, layer)| {
                    layer.parent_id.is_some() || !matches!(layer.kind.as_str(), "image" | "shape")
                })
            {
                return Err(SELECTION.into());
            }
            if plane == "underlay" {
                let tree = Tree::new(layers)?;
                return Ok(before(&tree, selected[0].0, None));
            }
            Ok(layers
                .iter()
                .enumerate()
                .filter(|(_, layer)| matches(layer) == (plane == "content"))
                .map(|(index, _)| PreviewLayer::source(index))
                .collect())
        }
    }
}

fn visit<'a>(
    parent: Option<&'a str>,
    layers: &'a [Layer],
    selected: &[PreviewLayer],
    children: &BTreeMap<Option<&'a str>, Vec<usize>>,
    visible: &mut [bool],
    revealed: Option<usize>,
) {
    let mut base_visible = false;
    for &entry in children.get(&parent).into_iter().flatten() {
        let layer = &layers[selected[entry].index];
        let clipped = layer.clipped && !selected[entry].unclip;
        let active =
            Some(selected[entry].index) == revealed || layer.visible && layer.opacity > 0.0;
        if !clipped {
            base_visible = active && !layer.group() && layer.kind != "adjustment";
        }
        if active && (!clipped || base_visible) && !visible[entry] {
            visible[entry] = true;
            if layer.group() {
                visit(
                    Some(&layer.id),
                    layers,
                    selected,
                    children,
                    visible,
                    revealed,
                );
            }
        }
    }
}

fn visible_layers(
    layers: &[Layer],
    selected: Vec<PreviewLayer>,
    revealed: Option<usize>,
) -> Vec<PreviewLayer> {
    let mut children: BTreeMap<_, Vec<_>> = BTreeMap::new();
    for (entry, layer) in selected.iter().enumerate() {
        let parent = if layer.detach {
            None
        } else {
            layers[layer.index].parent_id.as_deref()
        };
        children.entry(parent).or_default().push(entry);
    }
    let mut visible = vec![false; selected.len()];
    visit(None, layers, &selected, &children, &mut visible, revealed);
    selected
        .into_iter()
        .zip(visible)
        .filter_map(|(entry, visible)| visible.then_some(entry))
        .collect()
}

fn entries(layers: &[Layer], options: &Options) -> Result<Vec<PreviewLayer>, Error> {
    let selected = select(layers, &options.source)?;
    if let Some(inspect) = &options.inspect {
        let inspect = find(layers, inspect).ok_or("图像蒙版不存在")?;
        return Ok(selected
            .into_iter()
            .filter(|entry| entry.index == inspect)
            .collect());
    }
    Ok(visible_layers(layers, selected, None))
}

pub(super) fn run(request: &Request) -> Result<Value, Error> {
    let default = Options {
        source: Source::Composite,
        inspect: None,
    };
    Ok(json!(entries(
        &request.layers,
        request.preview.as_ref().unwrap_or(&default)
    )?))
}

pub(super) fn input(request: &Request) -> Result<Value, Error> {
    let input = request.preview_input.as_ref().ok_or("图像预览参数无效")?;
    let source = if input.moving {
        Source::Move {
            plane: input.move_plane["plane"].clone(),
            ids: input.move_plane["ids"].clone(),
        }
    } else if let Some(target) = &input.isolated {
        Source::Isolated {
            target: target.clone(),
        }
    } else if input.has_before {
        Source::BeforeAdjustment {
            target: input.before_adjustment.clone(),
        }
    } else {
        Source::Composite
    };
    let options = Options {
        source,
        inspect: input.inspect.clone(),
    };
    let entries = entries(&request.layers, &options)?;
    let mask = options.inspect.is_some();
    let assets = asset_ids(
        &request.layers,
        &entries,
        if mask {
            AssetScope::Mask
        } else {
            AssetScope::All
        },
    );
    let thumbnail = input.view.is_some() && input.isolated.is_some() && input.resolution == 64.0;
    let size = input
        .view
        .map(|[width, height, frame_width, frame_height]| {
            let mut size = [0.0; 2];
            if thumbnail {
                document_thumbnail_dimensions(&mut size, width, height, input.resolution);
            } else {
                document_preview_dimensions(
                    &mut size,
                    width,
                    height,
                    frame_width,
                    frame_height,
                    input.resolution,
                );
            }
            size
        });
    Ok(json!({
        "entries": entries,
        "assets": assets,
        "thumbnail": thumbnail,
        "size": size,
        "maskFields": mask.then(mask_fields)
    }))
}

fn mask_fields() -> Value {
    json!({
        "always": ["id","maskBase","maskStrokes"],
        "defined": ["maskDensity","maskFeather"],
        "enabled": ["maskGradient","maskRaster","selectionSources","maskTransform","maskWarpSteps","brushSources"]
    })
}

enum AssetScope {
    All,
    Mask,
    RawPixels,
}

fn asset_ids<'a>(
    layers: &'a [Layer],
    entries: &[PreviewLayer],
    scope: AssetScope,
) -> IndexSet<&'a str> {
    let mut assets = IndexSet::new();
    for entry in entries {
        if let Some(source) = &layers[entry.index].preview_assets {
            if matches!(scope, AssetScope::All) {
                assets.extend(source.asset.as_deref());
            }
            if !matches!(scope, AssetScope::RawPixels) {
                assets.extend(source.mask_raster.as_deref());
            }
            if !matches!(scope, AssetScope::Mask) {
                assets.extend(source.raster.as_deref());
                assets.extend(source.clone_sources.iter().filter_map(Option::as_deref));
            }
            assets.extend(source.selection_sources.iter().filter_map(Option::as_deref));
            assets.extend(source.brush_sources.iter().filter_map(Option::as_deref));
        }
    }
    assets.shift_remove("");
    assets
}

fn composite(layers: &[Layer]) -> Result<Vec<PreviewLayer>, Error> {
    entries(
        layers,
        &Options {
            source: Source::Composite,
            inspect: None,
        },
    )
}

pub(super) fn bake_inputs(layers: &[Layer], render: &[Value]) -> (Value, Value) {
    let prepared: Vec<_> = render
        .iter()
        .map(|entry| {
            let index = entry
                .as_u64()
                .or_else(|| entry["index"].as_u64())
                .expect("planned render layer");
            let mut layer = layers[index as usize].clone();
            for field in entry["clear"].as_array().into_iter().flatten() {
                match field.as_str() {
                    Some("parentId") => layer.parent_id = None,
                    Some("clipped") => layer.clipped = false,
                    _ => {}
                }
            }
            if let Some(visible) = entry["patch"]["visible"].as_bool() {
                layer.visible = visible;
            }
            if let Some(opacity) = entry["patch"]["opacity"].as_f64() {
                layer.opacity = opacity;
            }
            layer
        })
        .collect();
    let selected = (0..prepared.len()).map(PreviewLayer::source).collect();
    let visible = visible_layers(&prepared, selected, None);
    let assets = asset_ids(&prepared, &visible, AssetScope::All);
    (
        json!(visible
            .iter()
            .map(|layer| &render[layer.index])
            .collect::<Vec<_>>()),
        json!(assets),
    )
}

fn raw_pixels(layer: &Layer) -> Value {
    json!({
        "fields":["strokes","raster","cloneSources","selectionSources","brushSources"],
        "patch":{"id":layer.id,"kind":"pixel","visible":true,"opacity":1,"blend":"normal","maskEnabled":false}
    })
}

pub(super) fn sample_input(request: &Request) -> Result<Value, Error> {
    let layers = &request.layers;
    match request.preview_sample.as_ref().ok_or("画布取样参数无效")? {
        Sample::Eyedropper { target, below, ignore_adjustments } => {
            let mut entries = if *below {
                let index = find(layers, target).ok_or("请先选择取样图层")?;
                let tree = Tree::new(layers)?;
                let through = super::combine::through(&tree, index)
                    .into_iter().map(PreviewLayer::source).collect();
                visible_layers(layers, through, None)
            } else {
                composite(layers)?
            };
            if *ignore_adjustments {
                entries.retain(|entry| layers[entry.index].kind != "adjustment");
            }
            let assets = asset_ids(layers, &entries, AssetScope::All);
            Ok(json!({"entries": entries, "assets": assets, "resolution": 256}))
        }
        Sample::Layout {
            layer_ids,
            point,
            has_point,
            resolution,
        } => {
            const INVALID: &str = "画布取样参数无效";
            let resolution = resolution
                .as_u64()
                .filter(|size| matches!(size, 256 | 512 | 1024) && (*has_point || *size == 256))
                .ok_or("画布取样分辨率无效")?;
            let requested = if layer_ids.as_array().is_some_and(Vec::is_empty) {
                Vec::new()
            } else {
                ids(layer_ids, layers.len(), INVALID)?
            };
            let selected: Vec<_> = layers
                .iter()
                .enumerate()
                .filter(|(_, layer)| {
                    requested.contains(&layer.id.as_str())
                        && matches!(
                            layer.kind.as_str(),
                            "image" | "shape" | "pixel" | "gradient"
                        )
                })
                .map(|(index, _)| PreviewLayer::source(index))
                .collect();
            if selected.len() != requested.len() {
                return Err(INVALID.into());
            }
            let (entries, probe) = if *has_point {
                let point = crate::drawing_validation::vector::<2>(point)
                    .filter(|coords| coords.iter().all(|coord| (0.0..=1.0).contains(coord)))
                    .ok_or(INVALID)?;
                (composite(layers)?, json!({"point":point}))
            } else {
                (selected, json!({"layerIds":layer_ids}))
            };
            let assets = asset_ids(layers, &entries, AssetScope::All);
            Ok(json!({"entries":entries, "assets":assets, "resolution":resolution, "probe":probe}))
        }
        Sample::Clone { target, mode } => {
            const INVALID: &str = "请选择要修补的像素层";
            let index = find(layers, target)
                .filter(|&index| layers[index].kind == "pixel")
                .ok_or(INVALID)?;
            let (entries, raw) = match mode.as_str() {
                Some("visible") => (composite(layers)?, Value::Null),
                Some("below") => {
                    let tree = Tree::new(layers)?;
                    let through = super::combine::through(&tree, index)
                        .into_iter()
                        .map(PreviewLayer::source)
                        .collect();
                    (visible_layers(layers, through, None), Value::Null)
                }
                Some("current") => (
                    vec![PreviewLayer::source(index)],
                    raw_pixels(&layers[index]),
                ),
                _ => return Err(INVALID.into()),
            };
            let assets = asset_ids(
                layers,
                &entries,
                if raw.is_null() {
                    AssetScope::All
                } else {
                    AssetScope::RawPixels
                },
            );
            Ok(
                json!({"entries":entries,"assets":assets,"resolution":crate::document_dimensions::EDITING_SIDE,"raw":raw}),
            )
        }
        Sample::Clipboard {
            target,
            target_specified,
            merged,
            cut,
        } => {
            const INVALID: &str = "图像复制来源无效";
            let merged = merged.as_bool().ok_or(INVALID)?;
            let cut = cut.as_bool().ok_or(INVALID)?;
            if merged && (*target_specified || cut) {
                return Err(INVALID.into());
            }
            let (entries, raw) = if merged {
                (composite(layers)?, Value::Null)
            } else {
                let tree = Tree::new(layers)?;
                let index = find(layers, target)
                    .filter(|&index| {
                        let layer = &layers[index];
                        layer.opacity != 0.0
                            && layer.kind != "adjustment"
                            && std::iter::successors(Some(index), |&index| tree.parents[index])
                                .all(|index| layers[index].visible)
                    })
                    .ok_or("请选择包含像素的可见图像图层")?;
                let layer = &layers[index];
                if cut {
                    if layer.kind != "pixel" || layer.alpha_locked {
                        return Err("请选择可编辑的像素图层并解锁透明像素".into());
                    }
                    if let Some(owner) = tree.lock_owner(index) {
                        return Ok(json!({"lockOwner":owner}));
                    }
                    (vec![PreviewLayer::source(index)], raw_pixels(layer))
                } else {
                    (
                        visible_layers(layers, isolated(&tree, index), None),
                        Value::Null,
                    )
                }
            };
            let assets = asset_ids(
                layers,
                &entries,
                if cut {
                    AssetScope::RawPixels
                } else {
                    AssetScope::All
                },
            );
            Ok(
                json!({"entries":entries, "assets":assets, "resolution":crate::document_dimensions::EDITING_SIDE,
                "raw":raw, "editingGrid":cut}),
            )
        }
    }
}

pub(super) fn move_tiles(request: &Request) -> Result<Value, Error> {
    const INVALID: &str = "移动图层准备参数无效";
    let MoveTiles { parts, interleaved } =
        serde_json::from_value(request.move_tiles.clone()).map_err(|_| INVALID)?;
    let layers = &request.layers;
    let target = |part: &MoveTile| {
        find(layers, &part.id)
            .filter(|&index| {
                let layer = &layers[index];
                layer.visible
                    && layer.parent_id.is_none()
                    && matches!(layer.kind.as_str(), "image" | "shape")
            })
            .ok_or(INVALID)
    };
    let indices = [target(&parts[0])?, target(&parts[1])?];
    if indices[0] == indices[1]
        || parts.iter().any(|part| {
            !part.window.is_array() || part.window[2].as_f64().is_some_and(|side| side > 1024.0)
        })
    {
        return Err(INVALID.into());
    }
    if parts
        .iter()
        .any(|part| !valid_window(&part.window, &[256, 512, 768, 1024]))
    {
        return Err("局部预览范围无效".into());
    }
    if layers.iter().any(|layer| layer.embedded) {
        return Err("内嵌图像应单独准备移动像素".into());
    }
    let tree = Tree::new(layers)?;
    let mut assets = IndexSet::new();
    let jobs = std::array::from_fn::<_, 2, _>(|index| {
        let current = indices[index];
        let back = (0..layers.len())
            .filter(|item| {
                if interleaved {
                    !indices.contains(item)
                } else {
                    *item != current
                }
            })
            .map(PreviewLayer::source)
            .collect();
        let back = visible_layers(layers, back, None);
        let ink = visible_layers(layers, isolated(&tree, current), None);
        let windows = [back, ink].map(|entries| {
            let tile_assets = asset_ids(layers, &entries, AssetScope::All);
            assets.extend(tile_assets.iter().copied());
            json!({"entries":entries, "assets":tile_assets})
        });
        json!({ "window": parts[index].window, "planes": windows })
    });
    Ok(json!({"jobs":jobs, "assets":assets}))
}

pub(super) fn sampling(request: &Request) -> Result<Value, Error> {
    let sampling = request.sampling.as_ref().ok_or("选区取样参数无效")?;
    let layers = &request.layers;
    let index = find(layers, &sampling.target);
    let source = sampling.source.as_str();
    let raw = json!({"visible": true, "opacity": 1, "blend": "normal", "maskEnabled": false});
    let edge_view = source == "edgeView";
    let view = if edge_view {
        Some(
            sampling
                .view
                .as_str()
                .filter(|view| {
                    matches!(
                        *view,
                        "original" | "black" | "white" | "overlay" | "mask" | "coverage"
                    )
                })
                .ok_or("检查视图无效")?,
        )
    } else {
        None
    };
    if view == Some("coverage") {
        return Ok(json!({"layers":SampleLayers::default(),"assets":[],"view":view,"direct":true}));
    }
    let mut base = None;
    let mut ancestors = None;
    let mask = source == "mask";
    let mut mask_id = None;
    let selected = if source == "edge" || edge_view {
        let index = index
            .filter(|&index| matches!(layers[index].kind.as_str(), "image" | "pixel" | "shape"))
            .ok_or("请选择要修边的图像、像素或形状图层")?;
        if view == Some("mask") {
            return Ok(
                json!({"layers":SampleLayers::default(),"assets":[],"view":view,"direct":true}),
            );
        }
        SampleLayers {
            entries: isolated(&Tree::new(layers)?, index),
            patch: raw,
            clear: &["styles", "blendIf", "edgeDecontaminate"],
        }
    } else {
        if sampling.target_specified || matches!(source, "alpha" | "visibleAlpha" | "mask") {
            index
                .filter(|&index| {
                    let layer = &layers[index];
                    if mask {
                        layer.has_drawing_mask()
                    } else {
                        layer.kind != "adjustment"
                    }
                })
                .ok_or("请选择包含像素或蒙版的图层")?;
        }
        if matches!(source, "refine" | "path") {
            SampleLayers::default()
        } else if let Some(index) = index {
            if mask {
                mask_id = Some(layers[index].id.as_str());
                SampleLayers {
                    entries: vec![PreviewLayer::source(index)],
                    ..SampleLayers::default()
                }
            } else {
                let tree = Tree::new(layers)?;
                if source == "visibleAlpha" {
                    let alpha_source = |index: usize| SampleLayers {
                        entries: visible_layers(layers, isolated(&tree, index), None),
                        patch: if layers[index].group() {
                            Value::Null
                        } else {
                            json!({"blend":"normal"})
                        },
                        clear: &["blendIf"],
                    };
                    base = tree.bases[index].map(alpha_source);
                    ancestors = Some(
                        std::iter::successors(tree.parents[index], |&parent| tree.parents[parent])
                            .collect::<Vec<_>>(),
                    );
                    alpha_source(index)
                } else {
                    SampleLayers {
                        entries: visible_layers(layers, isolated(&tree, index), Some(index)),
                        patch: raw,
                        ..SampleLayers::default()
                    }
                }
            }
        } else {
            SampleLayers {
                entries: composite(layers)?,
                ..SampleLayers::default()
            }
        }
    };
    let scope = if mask {
        AssetScope::Mask
    } else {
        AssetScope::All
    };
    let mut assets = asset_ids(layers, &selected.entries, scope);
    if let Some(base) = &base {
        assets.extend(asset_ids(layers, &base.entries, AssetScope::All));
    }
    if let Some(ancestors) = &ancestors {
        let entries: Vec<_> = ancestors
            .iter()
            .copied()
            .map(PreviewLayer::source)
            .collect();
        assets.extend(asset_ids(layers, &entries, AssetScope::All));
    }
    Ok(json!({
        "layers": selected, "base":base, "ancestors":ancestors, "assets":assets,
        "maskFields":mask.then(mask_fields), "maskId":mask_id,"view":view,
        "resolution": if edge_view {1024} else {crate::document_dimensions::EDITING_SIDE}
    }))
}
