//! Select the drawing layers and clipping bases required by a preview.

use super::{append_tree, ids, Error, Layer, Request, Tree};
use crate::document::{document_preview_dimensions, document_thumbnail_dimensions};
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
#[serde(rename_all = "camelCase")]
pub(super) struct Sampling {
    source: String,
    #[serde(default)]
    target: Value,
    target_specified: bool,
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
    let mut assets = IndexSet::new();
    for entry in &entries {
        if let Some(source) = &request.layers[entry.index].preview_assets {
            if !mask {
                assets.extend(
                    [source.asset.as_deref(), source.raster.as_deref()]
                        .into_iter()
                        .flatten(),
                );
                assets.extend(source.clone_sources.iter().filter_map(Option::as_deref));
            }
            assets.extend(source.selection_sources.iter().filter_map(Option::as_deref));
            assets.extend(source.brush_sources.iter().filter_map(Option::as_deref));
        }
    }
    assets.shift_remove("");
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
        "maskFields": mask.then(|| json!({
            "always": ["id","maskBase","maskStrokes"],
            "defined": ["maskDensity","maskFeather"],
            "enabled": ["maskGradient","selectionSources","maskTransform","maskWarpSteps","brushSources"]
        }))
    }))
}

pub(super) fn sampling(request: &Request) -> Result<Value, Error> {
    let sampling = request.sampling.as_ref().ok_or("选区取样参数无效")?;
    let layers = &request.layers;
    let index = find(layers, &sampling.target);
    let source = sampling.source.as_str();
    let raw = json!({"visible": true, "opacity": 1, "blend": "normal", "maskEnabled": false});
    if source == "edge" {
        let index = index
            .filter(|&index| matches!(layers[index].kind.as_str(), "image" | "pixel" | "shape"))
            .ok_or("请选择要修边的图像、像素或形状图层")?;
        return Ok(json!({
            "layers": {"entries": isolated(&Tree::new(layers)?, index), "patch": raw,
                       "clear": ["styles", "blendIf", "edgeDecontaminate"]}
        }));
    }
    if sampling.target_specified || matches!(source, "alpha" | "visibleAlpha" | "mask") {
        index
            .filter(|&index| {
                let layer = &layers[index];
                if source == "mask" {
                    layer.mask_enabled || layer.mask_strokes || layer.mask_gradient
                } else {
                    layer.kind != "adjustment"
                }
            })
            .ok_or("请选择包含像素或蒙版的图层")?;
    }
    if matches!(source, "refine" | "path") {
        return Ok(json!({"layers": {"entries": []}}));
    }
    let Some(index) = index.filter(|_| source != "mask") else {
        return Ok(Value::Null);
    };
    let tree = Tree::new(layers)?;
    if source != "visibleAlpha" {
        return Ok(json!({
            "layers": {"entries": visible_layers(layers, isolated(&tree, index), Some(index)), "patch": raw}
        }));
    }
    let alpha_source = |index: usize| {
        let patch = if layers[index].group() {
            json!({})
        } else {
            json!({"blend": "normal"})
        };
        json!({"entries": visible_layers(layers, isolated(&tree, index), None),
               "patch": patch, "clear": ["blendIf"]})
    };
    let ancestors: Vec<_> =
        std::iter::successors(tree.parents[index], |&parent| tree.parents[parent]).collect();
    Ok(json!({
        "layers": alpha_source(index),
        "base": tree.bases[index].map(alpha_source),
        "ancestors": ancestors
    }))
}
