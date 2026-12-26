//! Batch drawing-layer edits. Only stack metadata crosses the wasm boundary.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

mod combine;
mod edits;
mod layout;
mod material;
mod presentation;
mod preview;

pub(super) use material::preset::plan as plan_smart_material;
pub(super) use material::apply::process as apply_material_layers;

pub(super) use crate::material_stack::identifier;
// Drawing uses separate pixel buffers and retains its original limit.
pub(super) const LAYER_LIMIT: usize = crate::capacity::IMAGE_LAYERS;
const INVALID_SELECTION: &str = "请选择有效的图像图层";
const INVALID_TREE: &str = "图层组归属无效，最多嵌套 4 层";
const INVALID_COPY: &str = "图层副本编号无效";
const INVALID_PLACEMENT: &str = "请选择有效的放置位置";

#[derive(Debug, Serialize)]
struct Error {
    error: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    status: Option<u16>,
}

impl From<&'static str> for Error {
    fn from(error: &'static str) -> Self {
        Self {
            error,
            status: None,
        }
    }
}

fn locked(error: &'static str) -> Error {
    Error {
        error,
        status: Some(423),
    }
}

#[derive(Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Layer {
    id: String,
    kind: String,
    parent_id: Option<String>,
    #[serde(default)]
    name: Vec<u16>,
    #[serde(default)]
    title: String,
    #[serde(default)]
    clipped: bool,
    #[serde(default)]
    locked: bool,
    #[serde(default)]
    position_locked: bool,
    #[serde(default)]
    visible: bool,
    #[serde(default)]
    opacity: f64,
    #[serde(default)]
    blend: String,
    backdrop: Option<[f64; 4]>,
    blend_if: Option<Value>,
    #[serde(default)]
    has_style: bool,
    #[serde(default)]
    decontaminate: bool,
    #[serde(default)]
    mask_enabled: bool,
    #[serde(default)]
    mask_strokes: bool,
    #[serde(default)]
    mask_gradient: bool,
    #[serde(default)]
    mask_raster: bool,
    #[serde(default)]
    mask_unlinked: bool,
    layout: Option<layout::Geometry>,
    #[serde(default)]
    anchor_point: bool,
    #[serde(default)]
    anchor_sources: Vec<Option<String>>,
    material_mask: Option<material::MaskMetadata>,
    drawing_binding: Option<material::BoundChannels>,
    #[serde(default)]
    has_strokes: bool,
    preview_assets: Option<preview::Assets>,
    #[serde(default)]
    embedded: bool,
    #[serde(default)]
    alpha_locked: bool,
}

impl Layer {
    fn has_drawing_mask(&self) -> bool {
        self.mask_enabled || self.mask_strokes || self.mask_gradient || self.mask_raster
    }

    fn group(&self) -> bool {
        self.kind == "group"
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    operation: String,
    layers: Vec<Layer>,
    #[serde(default)]
    ids: Value,
    #[serde(default)]
    anchor_id: Value,
    #[serde(default)]
    placement: Value,
    #[serde(default)]
    direction: Value,
    #[serde(default)]
    copy_ids: Value,
    #[serde(default)]
    descendant_ids: Vec<String>,
    #[serde(default)]
    target_id: Value,
    #[serde(default)]
    new_id: Value,
    #[serde(default)]
    index: Value,
    #[serde(default)]
    kind: Value,
    #[serde(default)]
    clipped: Value,
    action: Option<String>,
    #[serde(default)]
    persist: bool,
    #[serde(default)]
    bake_inputs: bool,
    #[serde(default)]
    high_resolution: bool,
    preview: Option<preview::Options>,
    preview_input: Option<preview::Input>,
    preview_sample: Option<preview::Sample>,
    #[serde(default)]
    move_tiles: Value,
    sampling: Option<preview::Sampling>,
    #[serde(default)]
    transforms: Value,
    material_edit: Option<material::EditRequest>,
    document_binding: Option<material::DocumentBinding>,
    tree_view: Option<presentation::Options>,
    #[serde(default)]
    selection: Value,
}

pub(super) fn material_topology(
    properties: &[Value],
) -> Result<(Vec<usize>, Vec<bool>), &'static str> {
    let layers = properties
        .iter()
        .map(|value| {
            Ok(Layer {
                id: value["id"].as_str().ok_or("图层编号无效")?.into(),
                kind: value["kind"].as_str().ok_or("图层属性无效")?.into(),
                parent_id: if value["parentId"].is_null() {
                    None
                } else {
                    Some(value["parentId"].as_str().ok_or(material::INVALID_TREE)?.into())
                },
                anchor_point: value["anchorPoint"] == true,
                anchor_sources: value["maskEffects"].as_array().into_iter().flatten()
                    .filter(|effect| effect["kind"] == "anchor")
                    .filter_map(|effect| effect["source"].as_str())
                    .map(|source| Some(source.to_owned()))
                    .collect(),
                ..Layer::default()
            })
        })
        .collect::<Result<Vec<_>, _>>()?;
    if layers.iter().map(|layer| &layer.id).collect::<BTreeSet<_>>().len() != layers.len() {
        return Err("图层编号重复");
    }
    let tree = Tree::build(&layers, true).map_err(|error| error.error)?;
    let invalid_anchors = (0..layers.len())
        .map(|index| tree.has_invalid_material_anchor(index))
        .collect();
    Ok((tree.ordered, invalid_anchors))
}

fn ids<'a>(input: &'a Value, max: usize, error: &'static str) -> Result<Vec<&'a str>, Error> {
    let list = input
        .as_array()
        .filter(|list| !list.is_empty() && list.len() <= max)
        .ok_or(error)?;
    let strings = list
        .iter()
        .map(|value| value.as_str().filter(|id| identifier(id)).ok_or(error))
        .collect::<Result<Vec<_>, _>>()?;
    if strings.iter().copied().collect::<BTreeSet<_>>().len() != strings.len() {
        return Err(error.into());
    }
    Ok(strings)
}

fn validate_depth(parents: &[Option<usize>]) -> Result<(), Error> {
    validate_tree_depth(parents, 4, INVALID_TREE)
}

fn validate_tree_depth(
    parents: &[Option<usize>],
    limit: usize,
    invalid: &'static str,
) -> Result<(), Error> {
    for mut parent in parents.iter().copied() {
        for _ in 0..limit {
            parent = parent.and_then(|index| parents[index]);
        }
        if parent.is_some() {
            return Err(invalid.into());
        }
    }
    Ok(())
}

fn children(order: impl IntoIterator<Item = usize>, parents: &[Option<usize>]) -> Vec<Vec<usize>> {
    let mut children = vec![vec![]; parents.len() + 1];
    for index in order {
        children[parents[index].unwrap_or(parents.len())].push(index);
    }
    children
}

fn append_tree(result: &mut Vec<usize>, children: &[Vec<usize>], parent: usize) {
    for &index in &children[parent] {
        result.push(index);
        append_tree(result, children, index);
    }
}

fn clip_bases(layers: &[Layer], order: &[usize], parents: &[Option<usize>]) -> Vec<Option<usize>> {
    let mut last_base = vec![None; layers.len() + 1];
    let mut bindings = vec![None; layers.len()];
    for &index in order {
        let layer = &layers[index];
        let parent = parents[index].unwrap_or(layers.len());
        if layer.clipped {
            if !layer.group() {
                bindings[index] = last_base[parent];
            }
        } else {
            last_base[parent] = (!layer.group() && layer.kind != "adjustment").then_some(index);
        }
    }
    bindings
}

struct Tree<'a> {
    layers: &'a [Layer],
    by_id: BTreeMap<&'a str, usize>,
    parents: Vec<Option<usize>>,
    children: Vec<Vec<usize>>,
    ordered: Vec<usize>,
    bases: Vec<Option<usize>>,
}

impl<'a> Tree<'a> {
    fn new(layers: &'a [Layer]) -> Result<Self, Error> {
        Self::build(layers, false)
    }

    fn build(layers: &'a [Layer], material: bool) -> Result<Self, Error> {
        let invalid = if material {
            material::INVALID_TREE
        } else {
            INVALID_TREE
        };
        let by_id = layers
            .iter()
            .enumerate()
            .map(|(index, layer)| (layer.id.as_str(), index))
            .collect::<BTreeMap<_, _>>();
        let parents = layers
            .iter()
            .map(|layer| match layer.parent_id.as_deref() {
                None => Ok(None),
                Some(id) => by_id
                    .get(id)
                    .copied()
                    .filter(|&index| (material || identifier(id)) && layers[index].group())
                    .map(Some)
                    .ok_or(invalid),
            })
            .collect::<Result<Vec<_>, _>>()?;
        validate_tree_depth(&parents, if material { 6 } else { 4 }, invalid)?;
        let children = children(0..layers.len(), &parents);
        let mut ordered = Vec::with_capacity(layers.len());
        append_tree(&mut ordered, &children, layers.len());
        let bases = if material {
            vec![]
        } else {
            clip_bases(layers, &ordered, &parents)
        };
        Ok(Self {
            layers,
            by_id,
            parents,
            children,
            ordered,
            bases,
        })
    }

    fn locked(&self, mut index: usize) -> bool {
        loop {
            if self.layers[index].locked {
                return true;
            }
            let Some(parent) = self.parents[index] else {
                return false;
            };
            index = parent;
        }
    }

    fn lock_owner(&self, mut index: usize) -> Option<usize> {
        let mut owner = None;
        loop {
            if self.layers[index].locked {
                owner = Some(index);
            }
            let Some(parent) = self.parents[index] else {
                return owner;
            };
            index = parent;
        }
    }

    fn following_clips(&self, index: usize) -> &[usize] {
        let siblings = &self.children[self.parents[index].unwrap_or(self.layers.len())];
        let next = siblings.iter().position(|&item| item == index).unwrap() + 1;
        let clips = &siblings[next..];
        let end = clips
            .iter()
            .position(|&item| !self.layers[item].clipped)
            .unwrap_or(clips.len());
        &clips[..end]
    }

    fn require_unlocked(&self, indices: &[usize]) -> Result<(), Error> {
        if indices.iter().any(|&index| self.locked(index)) {
            return Err(locked("所选图层、组内图层或剪贴图层已锁定"));
        }
        Ok(())
    }

    fn batch(&self, ids: &[&str]) -> Result<Batch, Error> {
        let mut selected = vec![false; self.layers.len()];
        for id in ids {
            let index = *self.by_id.get(id).ok_or("部分所选图层已不存在")?;
            selected[index] = true;
        }
        let mut covered = vec![false; self.layers.len()];
        let mut roots = vec![];
        let mut affected = vec![];
        for &index in &self.ordered {
            let from_group = self.parents[index].is_some_and(|parent| covered[parent]);
            covered[index] = selected[index] || from_group;
            if selected[index] && !from_group {
                roots.push(index);
            }
            if covered[index] {
                affected.push(index);
            }
        }
        Ok(Batch {
            roots,
            affected,
            covered,
        })
    }

    fn move_layers(&self, batch: &Batch, anchor: usize, placement: &str) -> Result<Move, Error> {
        if batch.covered[anchor] {
            return Err("不能将所选图层放到自身或组内子项".into());
        }
        let parent = match placement {
            "inside" if !self.layers[anchor].group() => return Err("请选择目标图层组".into()),
            "inside" => Some(anchor),
            "above" | "below" => self.parents[anchor],
            _ => return Err(INVALID_PLACEMENT.into()),
        };
        if parent.is_some_and(|index| self.locked(index)) {
            return Err(locked("图像图层或上级组已锁定"));
        }
        let after = if placement == "inside" {
            self.children[anchor]
                .iter()
                .rev()
                .find(|&&index| !batch.covered[index])
                .copied()
                .unwrap_or(anchor)
        } else {
            anchor
        };
        let mut next = self
            .ordered
            .iter()
            .copied()
            .filter(|&index| !batch.covered[index])
            .collect::<Vec<_>>();
        let at = next.iter().position(|&index| index == after).unwrap()
            + usize::from(placement != "below");
        next.splice(at..at, batch.affected.iter().copied());
        let mut parents = self.parents.clone();
        for &root in &batch.roots {
            parents[root] = parent;
        }
        validate_depth(&parents)?;
        let mut order = Vec::with_capacity(next.len());
        append_tree(&mut order, &children(next, &parents), parents.len());
        if clip_bases(self.layers, &order, &parents) != self.bases {
            return Err(
                "此位置会改变剪贴关系。请选择同一剪贴组的底层和图层，或移到剪贴组外。".into(),
            );
        }
        let changed = order != self.ordered || parents != self.parents;
        Ok(Move {
            order,
            parent,
            changed,
        })
    }

    fn step(&self, batch: &Batch, direction: &Value) -> Result<Value, Error> {
        let direction = direction
            .as_f64()
            .filter(|&d| d == 1.0 || d == -1.0)
            .ok_or("请选择图层移动方向")? as isize;
        self.require_unlocked(&batch.affected)?;
        let parent = self.parents[batch.roots[0]];
        if batch.roots.iter().any(|&root| self.parents[root] != parent) {
            return Ok(Value::Null);
        }
        let siblings = &self.children[parent.unwrap_or(self.layers.len())];
        let edge = if direction > 0 {
            batch.roots.last()
        } else {
            batch.roots.first()
        };
        let start = siblings
            .iter()
            .position(|index| Some(index) == edge)
            .unwrap();
        let mut next = start as isize + direction;
        let placement = if direction > 0 { "above" } else { "below" };
        while let Some(&anchor) = siblings.get(next as usize) {
            match self.move_layers(batch, anchor, placement) {
                Ok(plan) if plan.changed => {
                    return Ok(
                        json!({ "anchorId": self.layers[anchor].id, "placement": placement }),
                    )
                }
                Err(error) if error.status == Some(423) => return Err(error),
                _ => {}
            }
            next += direction;
        }
        Ok(Value::Null)
    }

    fn delete(&self, batch: &Batch) -> Result<Value, Error> {
        self.require_unlocked(&batch.affected)?;
        let kept = self
            .ordered
            .iter()
            .copied()
            .filter(|&index| !batch.covered[index])
            .collect::<Vec<_>>();
        let released = kept
            .iter()
            .copied()
            .filter(|&index| self.bases[index].is_some_and(|base| batch.covered[base]))
            .collect::<Vec<_>>();
        self.require_unlocked(&released)?;
        let mut result = self.describe(batch);
        result["order"] = json!(kept);
        result["released"] = json!(released);
        Ok(result)
    }

    fn check_duplicate(&self, batch: &Batch) -> Result<(), Error> {
        self.require_unlocked(&batch.roots)?;
        if self.layers.len() + batch.affected.len() > LAYER_LIMIT {
            return Err("复制后将超过 2048 个图层".into());
        }
        Ok(())
    }

    fn copy(
        &self,
        batch: &Batch,
        copy_ids: &Value,
        descendant_ids: &[String],
        transfer: bool,
    ) -> Result<Value, Error> {
        let roots = ids(copy_ids, batch.roots.len(), INVALID_COPY)?;
        if roots.len() != batch.roots.len()
            || descendant_ids.len() != batch.affected.len() - roots.len()
        {
            return Err(INVALID_COPY.into());
        }
        let mut taken = self.by_id.keys().copied().collect::<BTreeSet<_>>();
        if roots
            .iter()
            .copied()
            .chain(descendant_ids.iter().map(String::as_str))
            .any(|id| !identifier(id) || !taken.insert(id))
        {
            return Err(INVALID_COPY.into());
        }
        if transfer {
            // A board owns a separate tree. Detach selected roots, preserving
            // descendant groups and every clipping base within the selection.
            let mut new_ids = vec![None; self.layers.len()];
            for (&index, id) in batch.roots.iter().zip(roots) {
                new_ids[index] = Some(id);
            }
            let mut children = descendant_ids.iter();
            let mut result = Vec::with_capacity(batch.affected.len());
            for &index in &batch.affected {
                if self.bases[index].is_some_and(|base| !batch.covered[base]) {
                    return Err("跨画板复制剪贴蒙版时，请同时选择其底层".into());
                }
                let parent = self.parents[index].and_then(|i| new_ids[i]);
                let id = *new_ids[index].get_or_insert_with(|| children.next().unwrap().as_str());
                result.push(json!({"source": index, "id": id, "parentId": parent}));
            }
            return Ok(Value::Array(result));
        }
        let count = self.layers.len();
        let mut copied = vec![None; count];
        let mut originals = vec![None; count];
        let mut layers = self.layers.to_vec();
        let mut parents = self.parents.clone();
        let mut names = vec![BTreeSet::new(); count + 1];
        for &index in &self.ordered {
            names[self.parents[index].unwrap_or(count)].insert(self.layers[index].name.clone());
        }
        let root_ids = batch
            .roots
            .iter()
            .copied()
            .zip(roots)
            .collect::<BTreeMap<_, _>>();
        let mut descendant_ids = descendant_ids.iter();
        for &index in &batch.affected {
            let mut layer = self.layers[index].clone();
            let parent = self.parents[index];
            let new_parent = if let Some(&id) = root_ids.get(&index) {
                layer.id = id.to_owned();
                layer.name = copy_name(&layer.name, &mut names[parent.unwrap_or(count)]);
                parent
            } else {
                layer.id = descendant_ids.next().unwrap().clone();
                parent.and_then(|parent| copied[parent])
            };
            layer.parent_id = new_parent.map(|p: usize| layers[p].id.clone());
            copied[index] = Some(layers.len());
            originals.push(Some(index));
            layers.push(layer);
            parents.push(new_parent);
        }
        let mut after = vec![vec![]; count];
        for &root in &batch.roots {
            if self.layers[root].clipped
                && self.bases[root].is_some_and(|base| copied[base].is_some())
            {
                continue;
            }
            let clips = if self.layers[root].clipped {
                &[][..]
            } else {
                self.following_clips(root)
            };
            let list = &mut after[clips.last().copied().unwrap_or(root)];
            list.push(copied[root].unwrap());
            let mut nested = vec![];
            append_tree(&mut nested, &self.children, root);
            list.extend(nested.into_iter().filter_map(|index| copied[index]));
            list.extend(clips.iter().filter_map(|index| {
                root_ids
                    .contains_key(index)
                    .then(|| copied[*index].unwrap())
            }));
        }
        let in_order = self
            .ordered
            .iter()
            .flat_map(|&index| std::iter::once(index).chain(after[index].iter().copied()));
        let mut order = Vec::with_capacity(layers.len());
        append_tree(&mut order, &children(in_order, &parents), layers.len());
        let bases = clip_bases(&layers, &order, &parents);
        let mut expected = self.bases.clone();
        for index in originals.iter().skip(count).flatten() {
            expected.push(self.bases[*index].map(|base| copied[base].unwrap_or(base)));
        }
        if bases != expected {
            return Err("无法复制并保留剪贴关系".into());
        }
        Ok(json!(order.into_iter().map(|index| match originals[index] {
            None => json!(index),
            Some(source) => {
                let layer = &layers[index];
                json!({ "source": source, "id": layer.id, "name": layer.name, "parentId": layer.parent_id })
            }
        }).collect::<Vec<_>>()))
    }

    fn describe(&self, batch: &Batch) -> Value {
        json!({ "ordered": self.ordered, "roots": batch.roots, "affected": batch.affected })
    }
}

struct Move {
    order: Vec<usize>,
    parent: Option<usize>,
    changed: bool,
}

struct Batch {
    roots: Vec<usize>,
    affected: Vec<usize>,
    covered: Vec<bool>,
}

fn utf16_prefix(name: &[u16], limit: usize) -> &[u16] {
    let mut cut = name.len().min(limit);
    if cut > 0
        && name.get(cut).is_some_and(|next| (0xdc00..=0xdfff).contains(next))
        && (0xd800..=0xdbff).contains(&name[cut - 1])
    {
        cut -= 1;
    }
    &name[..cut]
}

pub(super) fn copy_name(name: &[u16], used: &mut BTreeSet<Vec<u16>>) -> Vec<u16> {
    for count in 1.. {
        let suffix = if count == 1 {
            " 副本".to_owned()
        } else {
            format!(" 副本 {count}")
        };
        let limit = 100 - suffix.encode_utf16().count();
        let mut prefix = utf16_prefix(name, limit);
        // Read and write UTF-16 units so projects with a formerly split
        // surrogate can still duplicate and save existing names.
        while prefix
            .last()
            .and_then(|&unit| char::from_u32(u32::from(unit)))
            .is_some_and(|ch| (ch.is_whitespace() && ch != '\u{85}') || ch == '\u{feff}')
        {
            prefix = &prefix[..prefix.len() - 1];
        }
        let candidate = prefix
            .iter()
            .copied()
            .chain(suffix.encode_utf16())
            .collect::<Vec<_>>();
        if used.insert(candidate.clone()) {
            return candidate;
        }
    }
    unreachable!()
}

pub(super) fn validate_drawing_tree<'a>(values: impl Iterator<Item = &'a Value>) -> Result<(), &'static str> {
    let mut channels = Vec::new();
    let layers = values.map(|value| {
        channels.push(value.get("writeChannel").is_some());
        let parent_id = match &value["parentId"] {
            Value::Null => None,
            value => Some(value.as_str().ok_or(INVALID_TREE)?.to_owned()),
        };
        Ok(Layer {
            id: value["id"].as_str().ok_or(INVALID_TREE)?.to_owned(),
            kind: value["kind"].as_str().ok_or(INVALID_TREE)?.to_owned(),
            parent_id,
            clipped: value["clipped"] == true,
            ..Layer::default()
        })
    }).collect::<Result<Vec<_>, &str>>()?;
    let tree = Tree::new(&layers).map_err(|error| error.error)?;
    if tree.bases.iter().flatten().any(|&index| channels[index]) {
        return Err("通道图层不能用作剪贴蒙版底层");
    }
    if layers.iter().zip(tree.bases).any(|(layer, base)| layer.clipped && base.is_none()) {
        return Err("剪贴蒙版需要下方的底层");
    }
    Ok(())
}

pub(super) fn embedding_members(layers: Value, id: &str) -> Result<(usize, Vec<usize>), &'static str> {
    let layers: Vec<Layer> = serde_json::from_value(layers).map_err(|_| INVALID_TREE)?;
    let tree = Tree::new(&layers).map_err(|error| error.error)?;
    let index = *tree.by_id.get(id).ok_or(INVALID_SELECTION)?;
    let mut members = Vec::new();
    append_tree(&mut members, &tree.children, index);
    if members.iter().any(|&index| layers[index].locked) {
        return Err("请先解锁组内图层");
    }
    Ok((index, members))
}

fn run(request: Request) -> Result<Value, Error> {
    if matches!(request.operation.as_str(), "layerTreeRows" | "layerTreeOrder") {
        return presentation::run(&request);
    }
    if request.operation.starts_with("material") {
        return material::run(&request);
    }
    if request.operation == "preview" {
        return preview::run(&request);
    }
    if request.operation == "previewInput" {
        return preview::input(&request);
    }
    if request.operation == "previewSample" {
        return preview::sample_input(&request);
    }
    if request.operation == "previewMoveTiles" {
        return preview::move_tiles(&request);
    }
    if request.operation == "sampling" {
        return preview::sampling(&request);
    }
    if request.operation == "layoutTransforms" {
        return layout::transforms(&request);
    }
    if matches!(
        request.operation.as_str(),
        "combine" | "isolate" | "beforeAdjustment" | "through"
    ) {
        return combine::run(&request);
    }
    if matches!(
        request.operation.as_str(),
        "validate"
            | "insertion"
            | "group"
            | "ungroup"
            | "removeOne"
            | "copyOne"
            | "arrangeOne"
            | "moveOne"
            | "setClipping"
    ) {
        return edits::run(&request);
    }
    let ids = ids(&request.ids, request.layers.len(), INVALID_SELECTION)?;
    let tree = Tree::new(&request.layers)?;
    let batch = tree.batch(&ids)?;
    match request.operation.as_str() {
        "selection" => Ok(tree.describe(&batch)),
        "layout" => Ok(json!(layout::targets(&tree, batch)?)),
        "move" => {
            tree.require_unlocked(&batch.affected)?;
            let anchor = request
                .anchor_id
                .as_str()
                .and_then(|id| tree.by_id.get(id))
                .copied()
                .ok_or(INVALID_PLACEMENT)?;
            let placement = request
                .placement
                .as_str()
                .filter(|placement| matches!(*placement, "inside" | "above" | "below"))
                .ok_or(INVALID_PLACEMENT)?;
            let plan = tree.move_layers(&batch, anchor, placement)?;
            let mut result = tree.describe(&batch);
            result["order"] = json!(plan.order);
            result["changed"] = json!(plan.changed);
            result["parentId"] = json!(plan.parent.map(|index| tree.layers[index].id.as_str()));
            Ok(result)
        }
        "step" => tree.step(&batch, &request.direction),
        "delete" => tree.delete(&batch),
        "duplicateCheck" => {
            tree.check_duplicate(&batch)?;
            Ok(tree.describe(&batch))
        }
        "duplicate" => {
            tree.check_duplicate(&batch)?;
            tree.copy(&batch, &request.copy_ids, &request.descendant_ids, false)
        }
        "transfer" => {
            tree.require_unlocked(&batch.roots)?;
            tree.copy(&batch, &request.copy_ids, &request.descendant_ids, true)
        }
        _ => Err(INVALID_SELECTION.into()),
    }
}

pub(super) fn plan(bytes: &[u8]) -> Value {
    match serde_json::from_slice(bytes)
        .map_err(|_| Error::from(INVALID_SELECTION))
        .and_then(run)
    {
        Ok(value) => value,
        Err(error) => json!(error),
    }
}
