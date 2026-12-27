//! Plan the subset and compositing state used to bake drawing layers.

use super::{append_tree, identifier, locked, Error, Layer, Request, Tree, LAYER_LIMIT};
use crate::{drawing_layer_edit, drawing_mask};
use serde_json::{json, Value};
use std::collections::BTreeSet;

const PASS_THROUGH: &str = "passThrough";
const LOCKED: &str = "所选图层或组中有锁定的图层";

enum Combine {
    Locked(usize),
    ApplyMask {
        base: usize,
        copy: bool,
    },
    Rasterize {
        base: usize,
        children: Vec<usize>,
        styled: bool,
    },
    Stamp {
        hide: Vec<usize>,
    },
    ClipPrefix(Vec<usize>),
    Merge {
        render: Vec<usize>,
        roots: Vec<usize>,
    },
}

fn change(index: usize, clear: &[&str], patch: Value) -> Value {
    json!({"index": index, "clear": clear, "patch": patch})
}

// Pixel checkpoints are always 4096 square. A high-resolution bake uses
// the existing full-grid image placement, readable by older applications.
fn baked(mut edit: Value, placed: bool) -> Value {
    edit["baked"] = json!(true);
    if placed {
        edit["placed"] = json!(true);
        let patch = &mut edit["patch"];
        patch["kind"] = json!("image");
        patch["x"] = json!(0.5);
        patch["y"] = json!(0.5);
        patch["scale"] = json!(1);
        patch["rotation"] = json!(0);
        patch["stretch"] = json!([1, 1]);
    }
    edit
}

fn pixel_layer(id: &str, base: Option<&Layer>) -> Value {
    let mut layer = drawing_layer_edit::defaults();
    layer["id"] = json!(id);
    layer["kind"] = json!("pixel");
    if let Some(parent) = base.and_then(|layer| layer.parent_id.as_ref()) {
        layer["parentId"] = json!(parent);
    }
    layer
}

fn replace(count: usize, base: usize, remove: &[usize], edit: Value) -> Vec<Value> {
    (0..count)
        .filter_map(|index| {
            if index == base {
                Some(edit.clone())
            } else if remove.contains(&index) {
                None
            } else {
                Some(json!(index))
            }
        })
        .collect()
}

impl Combine {
    fn plan(self, request: &Request) -> Result<Value, Error> {
        let layers = &request.layers;
        Ok(match self {
            Self::Locked(owner) => json!({"lockOwner": owner}),
            Self::ApplyMask { base, copy } => {
                // Styles and gates are evaluated *after* coverage. Keep them live
                // on the result and do not render any backdrop into its alpha.
                let render = change(
                    base,
                    &["parentId", "blendIf", "blendSpace", "clipped", "styles"],
                    json!({"visible": true, "blend":"normal", "opacity":1}),
                );
                let mut result = json!({"bottom":base,"render":[render]});
                if request.persist {
                    let root = &layers[base];
                    let mut clear = vec![
                        "asset", "embedded", "renderLink", "text", "textOrigin", "textBaseline",
                        "x", "y", "scale", "rotation", "stretch", "warp", "shape",
                        "gradient", "gradientTransform", "strokes", "raster", "cloneSources",
                        "selectionSources", "brushSources", "edgeDecontaminate", "alphaLocked",
                    ];
                    clear.extend(drawing_mask::MASK_FIELDS);
                    let patch = drawing_mask::reset()["patch"].take();
                    let placed = request.high_resolution || root.kind != "pixel";
                    let mut edit = baked(change(base, &clear, patch), placed);
                    let mut saved = (0..layers.len()).map(Value::from).collect::<Vec<_>>();
                    if copy {
                        let id = request.new_id.as_str()
                            .filter(|id| identifier(id) && !layers.iter().any(|layer| layer.id == *id))
                            .ok_or("蒙版副本图层编号无效")?;
                        let mut used = layers.iter().filter(|layer| layer.parent_id == root.parent_id)
                            .map(|layer| layer.name.clone()).collect();
                        edit["copyName"] = json!(super::copy_name(&root.name, &mut used));
                        edit["patch"]["id"] = json!(id);
                        // Children clipped to a base continue to see the visible
                        // result as their base. Never stack two visible copies.
                        saved[base] = change(base, &[], json!({"visible":false}));
                        saved.insert(base + 1, edit);
                    } else {
                        saved[base] = edit;
                    }
                    result["saved"] = Value::Array(saved);
                }
                result
            }
            Self::Rasterize {
                base,
                children,
                styled,
            } => {
                let root = &layers[base];
                let mut render = vec![change(
                    base,
                    &["parentId", "blendIf", "clipped"],
                    json!({
                        "visible": true, "blend": "normal", "opacity": 1, "maskEnabled": styled && root.mask_enabled
                    }),
                )];
                render.extend(children.iter().map(|index| json!(index)));
                let mut result = json!({"bottom": base, "render": render});
                if request.persist {
                    let mut clear = vec![
                        "asset",
                        "embedded",
                        "renderLink",
                        "text",
                        "textOrigin",
                        "textBaseline",
                        "shape",
                        "x",
                        "y",
                        "scale",
                        "rotation",
                        "stretch",
                        "warp",
                        "styles",
                        "strokes",
                        "edgeDecontaminate",
                    ];
                    let mut patch = json!({"kind": "pixel"});
                    if styled {
                        let mut reset = drawing_mask::reset();
                        clear.extend(drawing_mask::MASK_FIELDS);
                        patch
                            .as_object_mut()
                            .unwrap()
                            .append(reset["patch"].as_object_mut().unwrap());
                    }
                    if root.blend == PASS_THROUGH {
                        patch["blend"] = json!("normal");
                    }
                    if request.high_resolution {
                        clear.extend(["raster", "alphaLocked", "cloneSources"]);
                        if styled {
                            clear.extend(["selectionSources", "brushSources"]);
                        }
                    }
                    let edit = baked(change(base, &clear, patch), request.high_resolution);
                    result["saved"] = json!(replace(layers.len(), base, &children, edit));
                }
                result
            }
            Self::Stamp { hide } => {
                let mut result = json!({"render": (0..layers.len()).collect::<Vec<_>>()});
                if request.persist {
                    let id = request
                        .new_id
                        .as_str()
                        .filter(|id| identifier(id) && !layers.iter().any(|layer| layer.id == *id))
                        .ok_or("盖印图层编号无效")?;
                    if layers.len() >= LAYER_LIMIT {
                        return Err("请先合并图层，为盖印结果腾出空间".into());
                    }
                    let mut saved = (0..layers.len())
                        .map(|index| {
                            if hide.contains(&index) {
                                change(index, &[], json!({"visible": false}))
                            } else {
                                json!(index)
                            }
                        })
                        .collect::<Vec<_>>();
                    saved.push(baked(json!({"patch": pixel_layer(id, None)}), request.high_resolution));
                    result["saved"] = json!(saved);
                }
                result
            }
            Self::ClipPrefix(indices) => {
                let base = indices[0];
                let mut render = vec![change(
                    base,
                    &["parentId", "blendIf"],
                    json!({
                        "visible": true, "opacity": 1, "blend": "normal"
                    }),
                )];
                render.extend(
                    indices[1..]
                        .iter()
                        .map(|&index| change(index, &["parentId"], json!({}))),
                );
                let mut result = json!({"bottom": base, "render": render});
                if request.persist {
                    let layer = &layers[base];
                    let mut patch = pixel_layer(&layer.id, Some(layer));
                    patch["visible"] = json!(layer.visible);
                    patch["opacity"] = json!(layer.opacity);
                    patch["blend"] = json!(layer.blend);
                    if let Some(blend_if) = &layer.blend_if {
                        patch["blendIf"] = blend_if.clone();
                    }
                    result["saved"] = json!(replace(
                        layers.len(),
                        base,
                        &indices,
                        baked(json!({"patch": patch}), request.high_resolution)
                    ));
                }
                result
            }
            Self::Merge { render, roots } => {
                let base = roots[0];
                let entries = render
                    .iter()
                    .map(|&index| {
                        if roots.contains(&index) {
                            change(index, &["parentId"], json!({}))
                        } else {
                            json!(index)
                        }
                    })
                    .collect::<Vec<_>>();
                let mut result = json!({"bottom": base, "render": entries});
                if request.persist {
                    let layer = &layers[base];
                    let patch = pixel_layer(&layer.id, Some(layer));
                    result["saved"] = json!(replace(
                        layers.len(),
                        base,
                        &render,
                        baked(json!({"patch": patch}), request.high_resolution)
                    ));
                }
                result
            }
        })
    }
}

impl Layer {
    fn contributing(&self) -> bool {
        self.visible && self.opacity != 0.0
    }
}

impl Tree<'_> {
    pub(super) fn collect_before(
        &self,
        index: usize,
        base: Option<usize>,
        layers: &mut Vec<(usize, bool)>,
    ) {
        let parent = self.parents[index];
        if base.is_none() {
            if let Some(group) = parent.filter(|&i| self.layers[i].blend == PASS_THROUGH) {
                self.collect_before(group, None, layers);
            }
        }
        let siblings = &self.children[parent.unwrap_or(self.layers.len())];
        let start = base
            .and_then(|base| siblings.iter().position(|&i| i == base))
            .unwrap_or(0);
        for &root in siblings[start..].iter().take_while(|&&i| i < index) {
            layers.push((root, true));
            let mut children = vec![];
            append_tree(&mut children, &self.children, root);
            layers.extend(children.into_iter().map(|child| (child, false)));
        }
    }

    fn collect_through(&self, parent: usize, last: &[Option<usize>], layers: &mut Vec<usize>) {
        for &index in &self.children[parent] {
            layers.push(index);
            self.collect_through(index, last, layers);
            if last[parent] == Some(index) {
                break;
            }
        }
    }

    fn depends_on_backdrop(&self, index: usize) -> bool {
        let layer = &self.layers[index];
        if !layer.contributing() || layer.clipped {
            return false;
        }
        if layer.blend == PASS_THROUGH && !layer.has_style {
            return self.children[index]
                .iter()
                .any(|&child| self.depends_on_backdrop(child));
        }
        layer.kind == "adjustment"
            || !matches!(layer.blend.as_str(), "normal" | PASS_THROUGH)
            || layer
                .backdrop
                .is_some_and(|gate| gate != [0.0, 0.0, 255.0, 255.0])
    }

    fn rasterize(&self, selection: &[Value]) -> Result<Combine, Error> {
        const INVALID: &str = "请选择要栅格化的图像、文字、形状或已应用样式的图层";
        let [target] = selection else {
            return Err(INVALID.into());
        };
        let index = target
            .as_str()
            .and_then(|id| self.by_id.get(id))
            .copied()
            .ok_or(INVALID)?;
        let layer = &self.layers[index];
        let styled = layer.has_style || layer.decontaminate && layer.mask_enabled;
        if !(matches!(layer.kind.as_str(), "image" | "shape")
            || styled && matches!(layer.kind.as_str(), "pixel" | "group"))
        {
            return Err(INVALID.into());
        }
        let mut children = vec![];
        append_tree(&mut children, &self.children, index);
        if let Some(owner) = children
            .iter()
            .copied()
            .chain(std::iter::once(index))
            .find_map(|target| self.lock_owner(target))
        {
            return Ok(Combine::Locked(owner));
        }
        Ok(Combine::Rasterize {
            base: index,
            children,
            styled,
        })
    }

    fn apply_mask(&self, selection: &[Value], copy: bool, high: bool) -> Result<Combine, Error> {
        const INVALID: &str = "请选择一个有蒙版的图层";
        let [target] = selection else {
            return Err(INVALID.into());
        };
        let base = target.as_str().and_then(|id| self.by_id.get(id)).copied().ok_or(INVALID)?;
        let layer = &self.layers[base];
        if let Some(owner) = self.lock_owner(base) {
            return Ok(Combine::Locked(owner));
        }
        if layer.alpha_locked {
            return Err(locked("请先解锁透明像素"));
        }
        if !layer.mask_enabled {
            return Err(if layer.has_drawing_mask() { "请先启用蒙版" } else { INVALID }.into());
        }
        match layer.kind.as_str() {
            "group" => return Err("组蒙版控制多层合成，请使用盖印可见图层保留源组".into()),
            "adjustment" => return Err("调整图层依赖下方内容，请使用盖印可见图层".into()),
            "pixel" if !copy && high =>
                return Err("高分辨率结果需置入为图像，请应用到副本保留可绘制原件".into()),
            "gradient" | "shape" if !copy =>
                return Err("应用后将失去参数，请应用到副本保留原件".into()),
            "pixel" | "image" | "gradient" | "shape" => {}
            _ => return Err(INVALID.into()),
        }
        if copy && self.layers.len() >= LAYER_LIMIT {
            return Err("请先合并图层，为蒙版副本腾出空间".into());
        }
        Ok(Combine::ApplyMask { base, copy })
    }

    fn stamp(&self) -> Result<Combine, Error> {
        let roots = &self.children[self.layers.len()];
        if !roots.iter().any(|&index| self.layers[index].contributing()) {
            return Err("请先显示要盖印的图层".into());
        }
        let hide = roots
            .iter()
            .copied()
            .filter(|&index| self.layers[index].visible)
            .collect::<Vec<_>>();
        Ok(Combine::Stamp { hide })
    }

    fn merge(&self, action: &str, selection: &[Value]) -> Result<Combine, Error> {
        let mut selected = BTreeSet::new();
        for item in selection {
            let index = item
                .as_str()
                .and_then(|id| self.by_id.get(id))
                .copied()
                .ok_or("请选择图层")?;
            selected.insert(index);
        }
        let first = *selected.first().ok_or("请选择图层")?;
        let parent = self.parents[first];
        if selected.iter().any(|&index| self.parents[index] != parent) {
            return Err("请选择同一组内的图层".into());
        }
        let siblings = &self.children[parent.unwrap_or(self.layers.len())];
        if action == "mergeDown" {
            let first = siblings.iter().position(|&index| index == first).unwrap();
            if selected.len() != 1 || first == 0 {
                return Err("下方没有可合并的图层".into());
            }
            selected.insert(siblings[first - 1]);
        } else if action != "mergeSelected" {
            return Err("图层合并方式无效".into());
        }
        if selected.len() < 2 {
            return Err("请至少选择两个图层".into());
        }
        // Siblings are ordered by their positions in the persisted stack.
        let roots = selected.iter().copied().collect::<Vec<_>>();
        let base = roots[0];
        let clips = self.following_clips(base);
        if !self.layers[base].clipped && clips.starts_with(&roots[1..]) {
            if roots.iter().any(|&index| self.locked(index)) {
                return Err(locked(LOCKED));
            }
            return Ok(Combine::ClipPrefix(roots));
        }
        for &index in &roots {
            let root = if self.layers[index].clipped {
                self.bases[index]
            } else {
                Some(index)
            };
            if root.is_none_or(|root| {
                !selected.contains(&root)
                    || self
                        .following_clips(root)
                        .iter()
                        .any(|clip| !selected.contains(clip))
            }) {
                return Err("请一并选择底层和整组剪贴蒙版".into());
            }
        }
        let top = *roots.last().unwrap();
        if siblings
            .iter()
            .copied()
            .filter(|&index| base <= index && index <= top)
            .any(|index| !selected.contains(&index) && self.layers[index].contributing())
        {
            return Err("所选图层之间还有可见图层。请一并选择，或隐藏中间图层后再合并".into());
        }
        let mut render = vec![];
        for &root in &roots {
            render.push(root);
            append_tree(&mut render, &self.children, root);
        }
        if render.iter().any(|&index| self.locked(index)) {
            return Err(locked(LOCKED));
        }
        let backdrop = siblings
            .iter()
            .copied()
            .take_while(|&index| index < base)
            .any(|index| self.layers[index].contributing())
            || parent.is_some_and(|index| self.layers[index].blend == PASS_THROUGH);
        if backdrop && roots.iter().any(|&index| self.depends_on_backdrop(index)) {
            return Err("这些图层依赖下方的颜色。请从底层一起合并，或使用盖印可见图层".into());
        }
        Ok(Combine::Merge { render, roots })
    }
}

pub(super) fn through(tree: &Tree<'_>, index: usize) -> Vec<usize> {
    let mut last = vec![None; tree.layers.len() + 1];
    let mut target = Some(index);
    while let Some(index) = target {
        target = tree.parents[index];
        last[target.unwrap_or(tree.layers.len())] = Some(index);
    }
    let mut layers = vec![];
    tree.collect_through(tree.layers.len(), &last, &mut layers);
    layers
}

pub(super) fn run(request: &Request) -> Result<Value, Error> {
    let tree = Tree::new(&request.layers)?;
    if request.operation != "combine" {
        let index = request
            .target_id
            .as_str()
            .and_then(|id| tree.by_id.get(id))
            .copied();
        return match (request.operation.as_str(), index) {
            ("isolate", Some(index)) => {
                let mut layers = vec![index];
                append_tree(&mut layers, &tree.children, index);
                Ok(json!(layers))
            }
            ("beforeAdjustment", Some(index)) if tree.layers[index].kind == "adjustment" => {
                let mut layers = vec![];
                tree.collect_before(index, tree.bases[index], &mut layers);
                Ok(json!(layers))
            }
            ("beforeAdjustment", _) => Ok(Value::Null),
            ("through", Some(index)) => Ok(json!(through(&tree, index))),
            ("through", None) => Err("仿制目标图层不存在".into()),
            _ => Ok(json!([])),
        };
    }
    let selection = request
        .ids
        .as_array()
        .filter(|ids| ids.len() <= request.layers.len() && ids.iter().all(Value::is_string))
        .ok_or("图层操作参数无效")?;
    let mut plan = match request.action.as_deref() {
        Some("rasterize") => tree.rasterize(selection),
        Some(action @ ("applyMask" | "applyMaskCopy")) =>
            tree.apply_mask(selection, action == "applyMaskCopy", request.high_resolution),
        Some("stampVisible") => tree.stamp(),
        Some(action @ ("mergeDown" | "mergeSelected")) => tree.merge(action, selection),
        _ => Err("图层操作参数无效".into()),
    }?
    .plan(request)?;
    if request.bake_inputs {
        if let Some(render) = plan.get("render").and_then(Value::as_array) {
            let (render, assets) = super::preview::bake_inputs(&request.layers, render);
            plan["render"] = render;
            plan["assets"] = assets;
        }
    }
    Ok(plan)
}
