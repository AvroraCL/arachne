//! Select the drawing layers and clipping bases required by a preview.

use super::{append_tree, ids, Error, Layer, Request, Tree};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;

#[derive(Deserialize)]
pub(super) struct Options {
    #[serde(flatten)]
    source: Source,
    inspect: Option<Value>,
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

pub(super) fn run(request: &Request) -> Result<Value, Error> {
    let layers = &request.layers;
    let default = Options {
        source: Source::Composite,
        inspect: None,
    };
    let options = request.preview.as_ref().unwrap_or(&default);
    let selected = select(layers, &options.source)?;
    if let Some(inspect) = &options.inspect {
        let inspect = find(layers, inspect).ok_or("图像蒙版不存在")?;
        return Ok(json!(selected
            .into_iter()
            .filter(|entry| entry.index == inspect)
            .collect::<Vec<_>>()));
    }
    Ok(json!(visible_layers(layers, selected, None)))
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
