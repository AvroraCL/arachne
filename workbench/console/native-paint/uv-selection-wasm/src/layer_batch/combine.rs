//! Plan the subset and compositing state used to bake drawing layers.

use super::{append_tree, locked, Error, Layer, Request, Tree};
use serde_json::{json, Value};
use std::collections::BTreeSet;

const PASS_THROUGH: &str = "passThrough";
const LOCKED: &str = "所选图层或组中有锁定的图层";

impl Layer {
    fn contributing(&self) -> bool {
        self.visible && self.opacity != 0.0
    }
}

impl Tree<'_> {
    fn collect_before(&self, index: usize, base: Option<usize>, layers: &mut Vec<(usize, bool)>) {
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

    fn rasterize(&self, selection: &[Value]) -> Result<Value, Error> {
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
            return Ok(json!({ "lockOwner": owner }));
        }
        Ok(json!({ "mode": "rasterize", "bottom": index, "children": children, "styled": styled }))
    }

    fn stamp(&self) -> Result<Value, Error> {
        let roots = &self.children[self.layers.len()];
        if !roots.iter().any(|&index| self.layers[index].contributing()) {
            return Err("请先显示要盖印的图层".into());
        }
        let hide = roots
            .iter()
            .copied()
            .filter(|&index| self.layers[index].visible)
            .collect::<Vec<_>>();
        Ok(json!({ "mode": "stamp", "hide": hide }))
    }

    fn merge(&self, action: &str, selection: &[Value]) -> Result<Value, Error> {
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
            return Ok(json!({ "mode": "clipPrefix", "render": roots, "bottom": base }));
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
        Ok(json!({ "mode": "merge", "render": render, "roots": roots, "bottom": base }))
    }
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
            ("before", Some(index)) => {
                let base = request
                    .anchor_id
                    .as_str()
                    .and_then(|id| tree.by_id.get(id))
                    .copied();
                let mut layers = vec![];
                tree.collect_before(index, base, &mut layers);
                Ok(json!(layers))
            }
            ("beforeAdjustment", Some(index)) if tree.layers[index].kind == "adjustment" => {
                let mut layers = vec![];
                tree.collect_before(index, tree.bases[index], &mut layers);
                Ok(json!(layers))
            }
            ("beforeAdjustment", _) => Ok(Value::Null),
            ("through", Some(index)) => {
                let mut last = vec![None; tree.layers.len() + 1];
                let mut target = Some(index);
                while let Some(index) = target {
                    target = tree.parents[index];
                    last[target.unwrap_or(tree.layers.len())] = Some(index);
                }
                let mut layers = vec![];
                tree.collect_through(tree.layers.len(), &last, &mut layers);
                Ok(json!(layers))
            }
            ("through", None) => Err("仿制目标图层不存在".into()),
            _ => Ok(json!([])),
        };
    }
    let selection = request.ids.as_array().map_or(&[][..], Vec::as_slice);
    match request.action.as_deref() {
        Some("rasterize") => tree.rasterize(selection),
        Some("stampVisible") => tree.stamp(),
        Some(action) => tree.merge(action, selection),
        None => Err("图层合并方式无效".into()),
    }
}
