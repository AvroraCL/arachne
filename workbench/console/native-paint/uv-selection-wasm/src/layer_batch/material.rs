//! Authoring and drag planning for the material stack.

use super::{append_tree, identifier, utf16_prefix, Error, Request, Tree};
use crate::material_stack::LAYER_LIMIT;
use crate::material_stack::{material_edit_field, material_mask_present};
use crate::selection_command::material_selection_stroke;
use serde::Deserialize;
use serde_json::{json, Value};

pub(super) mod apply;
pub(super) mod preset;

pub(super) const INVALID_TREE: &str = "文件夹归属无效或超过 6 层";
const ATTRIBUTES: &str = "不支持的属性";

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct MaskMetadata {
    image: bool,
    base: Option<f64>,
    strokes: usize,
    effects: usize,
    explicit: bool,
}

impl MaskMetadata {
    fn present(&self) -> bool {
        material_mask_present(
            self.image,
            self.base.unwrap_or(f64::NAN),
            self.strokes,
            self.effects,
            self.explicit,
        )
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct EditRequest {
    keys: Option<Vec<String>>,
    source_id: Option<Value>,
    copy: Option<bool>,
    #[serde(default)]
    has_text: bool,
    images: Option<serde_json::Map<String, Value>>,
    placement: Option<Value>,
}

#[derive(Deserialize)]
pub(super) struct DocumentBinding {
    channel: Value,
    document: String,
    name: String,
}

#[derive(Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct BoundChannels {
    document_maps: serde_json::Map<String, Value>,
    channels: serde_json::Map<String, Value>,
    maps: Option<serde_json::Map<String, Value>>,
}

fn edit_keys(edit: Option<&EditRequest>, group: bool) -> Result<&[String], &'static str> {
    edit.and_then(|edit| edit.keys.as_deref())
        .filter(|keys| keys.iter().all(|key| material_edit_field(key, group)))
        .ok_or(ATTRIBUTES)
}

fn new_material_layer(request: &Request, kind: &str, parent: &Value) -> Result<Value, Error> {
    let group = kind == "group";
    edit_keys(request.material_edit.as_ref(), group)?;
    Ok(crate::material_stack::initial_layer(&request.new_id, kind, parent)?)
}

struct Arrangement {
    order: Vec<usize>,
    parent: Option<usize>,
    selected: Vec<usize>,
}

enum PlacementError {
    Invalid(&'static str),
    Locked(usize),
}

impl From<&'static str> for PlacementError {
    fn from(error: &'static str) -> Self {
        Self::Invalid(error)
    }
}

impl Tree<'_> {
    fn bind_drawing_document(&self, request: &Request) -> Result<Value, Error> {
        let binding = request.document_binding.as_ref().ok_or("图像文档命令无效")?;
        let channel = binding.channel.as_str()
            .filter(|channel| crate::material_graph::valid_paint_channel(channel))
            .ok_or("请选择材质通道")?;
        if let Some(index) = self.material_index(&request.target_id) {
            if let Some(owner) = self.lock_owner(index) {
                return Ok(json!({"lockOwner":owner}));
            }
            if self.layers[index].kind != "fill" {
                return Err("请选择填充层".into());
            }
            let mut previous = self.layers[index].drawing_binding.clone().unwrap_or_default();
            previous
                .document_maps
                .insert(channel.into(), json!(binding.document));
            previous.channels.insert(channel.into(), json!(true));
            let mut patch = json!({
                "documentMaps": previous.document_maps, "channels": previous.channels
            });
            if let Some(mut maps) = previous.maps {
                maps.shift_remove(channel);
                patch["maps"] = json!(maps);
            }
            return Ok(json!({"index": index, "patch": patch}));
        }
        let target = &request.target_id;
        if !(target.is_null() || *target == "" || *target == false || *target == 0) {
            return Err("材质图层不存在".into());
        }
        let id = request.new_id.as_str()
            .filter(|id| identifier(id) && !self.by_id.contains_key(id))
            .ok_or("新材质图层编号无效")?;
        let mut layer = json!({
            "id":id,"kind":"fill","name":binding.name,"visible":true,"opacity":1,"blend":"normal",
            "channels":{"color":false,"metallic":false,"roughness":false},
            "values":{"color":"#808080","metallic":0,"roughness":0.5},
            "x":0.5,"y":0.5,"scale":1,"rotation":0,"mask":null
        });
        layer["documentMaps"][channel] = json!(binding.document);
        layer["channels"][channel] = json!(true);
        Ok(json!({"layer":layer}))
    }

    fn update_material_layer(&self, item: usize, edit: &EditRequest) -> Result<Value, Error> {
        let layer = &self.layers[item];
        let keys = edit_keys(Some(edit), layer.group())?;
        if let Some(owner) = self.lock_owner(item) {
            if keys
                .iter()
                .any(|key| key != "visible" && (key != "locked" || owner != item))
            {
                return Ok(json!({"lockOwner":owner}));
            }
        }
        let reproject = layer.kind == "decal"
            && keys.iter().any(|key| {
                matches!(
                    key.as_str(),
                    "projector" | "x" | "y" | "scale" | "rotation" | "space" | "uvScale"
                )
            });
        let clear_text = edit.has_text
            && edit
                .images
                .as_ref()
                .is_some_and(|images| images.get("before") != images.get("after"));
        Ok(json!({"index":item,"clearText":clear_text,"reproject":reproject}))
    }

    fn edit_material_mask(
        &self,
        item: usize,
        operation: &str,
        edit: &EditRequest,
    ) -> Result<Value, Error> {
        if let Some(owner) = self.lock_owner(item) {
            return Ok(json!({"lockOwner":owner}));
        }
        let has_mask = |index: usize| {
            self.layers[index]
                .material_mask
                .as_ref()
                .is_some_and(MaskMetadata::present)
        };
        let keys = edit.keys.as_ref().ok_or(ATTRIBUTES)?;
        if operation == "materialRemoveMask" {
            if keys.iter().any(|key| !matches!(key.as_str(), "op" | "id")) {
                return Err(ATTRIBUTES.into());
            }
            if !has_mask(item) {
                return Err("该图层没有蒙版".into());
            }
            return Ok(json!({"edits":[[item,null]]}));
        }
        if keys
            .iter()
            .any(|key| !matches!(key.as_str(), "op" | "id" | "sourceId" | "copy"))
        {
            return Err(ATTRIBUTES.into());
        }
        const SOURCE: &str = "请选择另一个材质图层的蒙版";
        let source = edit
            .source_id
            .as_ref()
            .and_then(|id| self.material_index(id))
            .filter(|&index| index != item && has_mask(index))
            .ok_or(SOURCE)?;
        if edit.copy.ok_or(SOURCE)? {
            return Ok(json!({"edits":[[item,source]]}));
        }
        if let Some(owner) = self.lock_owner(source) {
            return Ok(json!({"lockOwner":owner}));
        }
        Ok(json!({"edits":[[item,source],[source,null]]}))
    }

    fn material_index(&self, id: &Value) -> Option<usize> {
        id.as_str().and_then(|id| self.by_id.get(id)).copied()
    }

    fn material_id(&self, index: Option<usize>) -> Option<&str> {
        index.map(|index| self.layers[index].id.as_str())
    }

    fn material_selection(&self, ids: &Value) -> Result<Vec<usize>, Error> {
        let list = ids
            .as_array()
            .filter(|list| !list.is_empty() && list.len() <= LAYER_LIMIT)
            .ok_or("图层选择无效")?;
        let mut selected = list
            .iter()
            .map(|id| self.material_index(id).ok_or("请选择同一文件夹内的图层"))
            .collect::<Result<Vec<_>, _>>()?;
        let parent = self.parents[selected[0]];
        if selected.iter().any(|&index| self.parents[index] != parent) {
            return Err("请选择同一文件夹内的图层".into());
        }
        selected.sort_unstable();
        if selected.windows(2).any(|pair| pair[0] == pair[1]) {
            return Err("图层选择无效".into());
        }
        Ok(selected)
    }

    fn arrange_material(
        &self,
        selected: Vec<usize>,
        parent: Option<usize>,
        anchor: Option<usize>,
        above: bool,
    ) -> Result<Arrangement, PlacementError> {
        if anchor.is_some_and(|anchor| self.parents[anchor] != parent) {
            return Err("放置目标不在指定文件夹".into());
        }
        if parent.is_some_and(|parent| !self.layers[parent].group()) {
            return Err("文件夹不存在".into());
        }
        if let Some(owner) = parent
            .into_iter()
            .chain(selected.iter().copied())
            .find_map(|index| self.lock_owner(index))
        {
            return Err(PlacementError::Locked(owner));
        }
        let mut ancestor = parent;
        while let Some(index) = ancestor {
            if selected.contains(&index) {
                return Err("不能把文件夹放进自己的子级".into());
            }
            ancestor = self.parents[index];
        }
        let mut order = (0..self.layers.len())
            .filter(|index| !selected.contains(index))
            .collect::<Vec<_>>();
        let position = if let Some(anchor) = anchor {
            order.iter().position(|&index| index == anchor).unwrap() + usize::from(above)
        } else if above {
            order.len()
        } else {
            order
                .iter()
                .position(|&index| self.parents[index] == parent)
                .unwrap_or(order.len())
        };
        order.splice(position..position, selected.iter().copied());
        Ok(Arrangement {
            order,
            parent,
            selected,
        })
    }

    fn material_arrangement(&self, request: &Request) -> Result<Value, Error> {
        let selected = self.material_selection(&request.ids)?;
        let placement = request
            .placement
            .as_str()
            .filter(|placement| matches!(*placement, "above" | "below"))
            .ok_or("放置位置无效")?;
        let anchor = target(self, &request.anchor_id, "放置目标不在指定文件夹")?;
        if anchor.is_some_and(|i| selected.contains(&i)) {
            return Err("放置位置无效".into());
        }
        let parent = target(self, &request.target_id, "文件夹不存在")?;
        match self.arrange_material(selected, parent, anchor, placement == "above") {
            Ok(plan) => Ok(
                json!({"order":plan.order, "selected":plan.selected, "parentId":self.material_id(plan.parent)}),
            ),
            Err(PlacementError::Invalid(error)) => Err(error.into()),
            Err(PlacementError::Locked(owner)) => Ok(json!({"lockOwner":owner})),
        }
    }

    fn material_drop(&self, request: &Request) -> Option<Value> {
        let selected = self.material_selection(&request.ids).ok()?;
        let target_index = self.material_index(&request.target_id)?;
        let zone = request.placement.as_str()?;
        if selected.contains(&target_index) {
            return None;
        }
        let (parent, anchor, placement) = self.drop_target(target_index, zone)?;
        let plan = self
            .arrange_material(selected, parent, anchor, placement == "above")
            .ok()?;
        // Compare siblings only. A drag to the same visible slot must not
        // create a redo entry because of the raw child positions in the file.
        if self.parents[plan.selected[0]] == parent {
            let resulting = plan
                .order
                .iter()
                .copied()
                .filter(|&index| self.parents[index] == parent);
            if resulting.eq(self.children[parent.unwrap_or(self.layers.len())]
                .iter()
                .copied())
            {
                return None;
            }
        }
        let mut operation = json!({"op":"arrange", "ids":request.ids, "parentId":self.material_id(parent), "placement":placement});
        if let Some(anchor) = anchor {
            operation["anchorId"] = json!(self.layers[anchor].id);
        }
        Some(operation)
    }

    fn drop_target(
        &self,
        index: usize,
        zone: &str,
    ) -> Option<(Option<usize>, Option<usize>, &'static str)> {
        match zone {
            "inside" if self.layers[index].group() => Some((Some(index), None, "above")),
            "above" => Some((self.parents[index], Some(index), "above")),
            "below" => Some((self.parents[index], Some(index), "below")),
            _ => None,
        }
    }

    fn material_destination(&self, target: &Value, zone: &str) -> Option<(usize, Option<usize>)> {
        let target = if target.is_null() {
            // Undefined is rejected at the host boundary, while null is an
            // explicit drop below the last row of the main stack.
            return (zone == "above").then_some((0, None));
        } else {
            self.material_index(target)?
        };
        let (parent, anchor, placement) = self.drop_target(target, zone)?;
        if parent.is_some_and(|index| self.locked(index)) {
            return None;
        }
        let index = anchor
            .map(|i| i + usize::from(placement == "above"))
            .unwrap_or(self.layers.len());
        Some((index, parent))
    }

    fn material_insert(&self, request: &Request) -> Option<Value> {
        let (index, parent) =
            self.material_destination(&request.target_id, request.placement.as_str()?)?;
        Some(json!({"parentId":self.material_id(parent),"index":index}))
    }

    fn add_material_layer(&self, request: &Request) -> Result<Value, Error> {
        let parent = &request.target_id;
        if let Some(owner) = self
            .material_index(parent)
            .and_then(|parent| self.lock_owner(parent))
        {
            return Ok(json!({"lockOwner":owner}));
        }
        let kind = request.kind.as_str().ok_or("图层属性无效")?;
        let mut layer = new_material_layer(request, kind, parent)?;
        let placement = request
            .material_edit
            .as_ref()
            .and_then(|edit| edit.placement.as_ref());
        let mut index = self.layers.len();
        if kind != "group" {
            if let Some(placement) = placement {
                let (destination, parent) = placement
                    .get("targetId")
                    .zip(placement["zone"].as_str())
                    .and_then(|(target, zone)| self.material_destination(target, zone))
                    .ok_or("材质的放置位置已变化或被锁定")?;
                layer["parentId"] = json!(self.material_id(parent));
                index = destination;
            } else if !parent.is_null() {
                layer["parentId"] = parent.clone();
            }
        }
        Ok(json!({"layer":layer,"index":index}))
    }

    fn material_group(&self, request: &Request) -> Result<Value, Error> {
        let selected = self.material_selection(&request.ids)?;
        if let Some(owner) = selected
            .iter()
            .copied()
            .find_map(|index| self.lock_owner(index))
        {
            return Ok(json!({"lockOwner":owner}));
        }
        let parent = self.material_id(self.parents[selected[0]]);
        let index = selected.last().copied().unwrap();
        let folder = new_material_layer(request, "group", &json!(parent))?;
        Ok(json!({"selected":selected,"index":index,"layer":folder}))
    }

    fn material_remove(&self, selected: &[usize]) -> Value {
        // Removing a folder promotes its children in place. All selected
        // siblings share a parent, including the folders we dissolve here.
        let mut removed = vec![false; self.layers.len()];
        let mut promoted = Vec::new();
        for &index in selected {
            removed[index] = true;
            promoted.extend_from_slice(&self.children[index]);
        }
        let mut order = Vec::with_capacity(self.layers.len() - selected.len());
        for index in 0..self.layers.len() {
            if removed[index] {
                order.extend_from_slice(&self.children[index]);
            } else if !self.parents[index].is_some_and(|parent| removed[parent]) {
                order.push(index);
            }
        }
        let parent = self.material_id(self.parents[selected[0]]);
        json!({"order":order,"selected":promoted,"parentId":parent})
    }

    fn material_subtree(&self, item: usize) -> Vec<usize> {
        let mut sources = vec![item];
        append_tree(&mut sources, &self.children, item);
        sources
    }

    fn material_copy(&self, selected: &[usize]) -> Value {
        // Plan all selected siblings together so links between their masks
        // follow the copied source, just like links inside a copied folder.
        let sources = selected.iter().flat_map(|&item| self.material_subtree(item)).collect::<Vec<_>>();
        let anchors = self.anchor_copies(&sources);
        let mut copies = vec![None; self.layers.len()];
        for (copy, &source) in sources.iter().enumerate() {
            copies[source] = Some(copy);
        }
        let name = |item: usize| utf16_prefix(&self.layers[item].name, 95)
            .iter()
            .copied()
            .chain(" · 副本".encode_utf16())
            .collect::<Vec<_>>();
        let entries = sources
            .iter()
            .zip(anchors)
            .map(|(&source, anchors)| {
                let parent = self.parents[source].and_then(|parent| copies[parent]);
                let anchors = anchors
                    .into_iter()
                    .map(|(effect, source)| (effect, copies[source].unwrap()))
                    .collect::<Vec<_>>();
                let mut entry = json!({"source":source,"parent":parent,"anchors":anchors});
                if parent.is_none() && source != selected[0] {
                    entry["name"] = json!(name(source));
                }
                entry
            })
            .collect::<Vec<_>>();
        json!({"index":selected.last().unwrap()+1,"copies":entries,"name":name(selected[0])})
    }

    fn has_outside_anchors(&self, sources: &[usize], anchors: &[Vec<(usize, usize)>]) -> bool {
        sources.iter().zip(anchors).any(|(&index, targets)| {
            targets.len() != self.layers[index].anchor_sources.iter().flatten().count()
        })
    }

    fn anchor_copies(&self, sources: &[usize]) -> Vec<Vec<(usize, usize)>> {
        sources
            .iter()
            .map(|&index| {
                self.layers[index]
                    .anchor_sources
                    .iter()
                    .enumerate()
                    .filter_map(|(effect, source)| {
                        let source = self.by_id.get(source.as_deref()?)?;
                        sources.contains(source).then_some((effect, *source))
                    })
                    .collect::<Vec<_>>()
            })
            .collect()
    }

    fn anchor_sources(&self, item: usize) -> impl Iterator<Item = usize> + '_ {
        let siblings = &self.children[self.parents[item].unwrap_or(self.layers.len())];
        siblings
            .iter()
            .copied()
            .take_while(move |&index| index < item)
            .filter(|&index| matches!(self.layers[index].kind.as_str(), "paint" | "decal" | "fill") && self.layers[index].anchor_point)
    }

    fn material_validate(&self) -> Value {
        let invalid_anchors = (0..self.layers.len())
            .filter(|&index| self.has_invalid_material_anchor(index))
            .collect::<Vec<_>>();
        json!({"order":self.ordered,"invalidAnchors":invalid_anchors})
    }

    pub(super) fn has_invalid_material_anchor(&self, index: usize) -> bool {
        self.layers[index]
            .anchor_sources
            .iter()
            .flatten()
            .any(|id| {
                !self
                    .anchor_sources(index)
                    .any(|source| self.layers[source].id == *id)
            })
    }
}

fn target(tree: &Tree<'_>, value: &Value, error: &'static str) -> Result<Option<usize>, Error> {
    if value.is_null() {
        Ok(None)
    } else {
        tree.material_index(value).map(Some).ok_or(error.into())
    }
}

pub(super) fn run(request: &Request) -> Result<Value, Error> {
    let tree = Tree::build(&request.layers, true)?;
    match request.operation.as_str() {
        "materialArrange" => tree.material_arrangement(request),
        "materialDrop" => Ok(tree.material_drop(request).unwrap_or(Value::Null)),
        "materialInsert" => Ok(tree.material_insert(request).unwrap_or(Value::Null)),
        "materialAdd" => tree.add_material_layer(request),
        "materialGroup" => tree.material_group(request),
        "materialVisibility" => Ok(json!(tree.material_selection(&request.ids)?)),
        "materialCopy" | "materialRemove" => {
            let selected = if request.ids.is_null() {
                vec![tree.material_index(&request.target_id).ok_or("图层不存在")?]
            } else {
                tree.material_selection(&request.ids)?
            };
            if request.operation == "materialRemove" {
                if let Some(owner) = selected.iter().find_map(|&item| tree.lock_owner(item)) {
                    return Ok(json!({"lockOwner":owner}));
                }
                return Ok(tree.material_remove(&selected));
            }
            if let Some(owner) = tree.parents[selected[0]].and_then(|parent| tree.lock_owner(parent)) {
                return Ok(json!({"lockOwner":owner}));
            }
            Ok(tree.material_copy(&selected))
        }
        "materialBindDrawing" => tree.bind_drawing_document(request),
        "materialValidate" => Ok(tree.material_validate()),
        "materialPresetAnchors" => Ok(json!(
            tree.anchor_copies(&(0..tree.layers.len()).collect::<Vec<_>>())
        )),
        "materialAnchors" => {
            let sources = tree
                .material_index(&request.target_id)
                .map(|i| tree.anchor_sources(i).collect::<Vec<_>>())
                .unwrap_or_default();
            Ok(json!(sources))
        }
        _ => {
            let item = tree
                .material_index(&request.target_id)
                .ok_or("图层不存在")?;
            match request.operation.as_str() {
                "materialUpdate" => tree
                    .update_material_layer(item, request.material_edit.as_ref().ok_or(ATTRIBUTES)?),
                "materialTransferMask" | "materialRemoveMask" => tree.edit_material_mask(
                    item,
                    &request.operation,
                    request.material_edit.as_ref().ok_or(ATTRIBUTES)?,
                ),
                "materialStroke" => {
                    if let Some(owner) = tree.lock_owner(item) {
                        return Ok(json!({"lockOwner":owner}));
                    }
                    let field = match request.selection.as_str() {
                        Some("mask") => "maskStrokes",
                        Some("material") if tree.layers[item].kind == "paint" => "strokes",
                        Some("material") => return Err("请在绘制层上绘制材质".into()),
                        _ => return Err("请选择材质或蒙版作为笔触目标".into()),
                    };
                    Ok(json!({"index": item, "field": field, "mask": field == "maskStrokes"}))
                }
                "materialTransformUv" | "materialClearUv" => {
                    if let Some(owner) = tree.lock_owner(item) {
                        return Ok(json!({"lockOwner":owner}));
                    }
                    let layer = &tree.layers[item];
                    if layer.kind != "paint" || !layer.has_strokes {
                        return Err("请选择已有笔触的绘制层".into());
                    }
                    let stroke = material_selection_stroke(
                        &request.selection,
                        request.operation == "materialTransformUv",
                    )?;
                    Ok(json!({"index":item,"stroke":stroke}))
                }
                "materialMove" => {
                    if let Some(owner) = tree.lock_owner(item) {
                        return Ok(json!({"lockOwner":owner}));
                    }
                    let index = request
                        .index
                        .as_f64()
                        .filter(|&i| i >= 0.0 && i < (tree.layers.len() as f64) && i.fract() == 0.0)
                        .ok_or("层序无效")? as usize;
                    let mut order = (0..tree.layers.len())
                        .filter(|&i| i != item)
                        .collect::<Vec<_>>();
                    order.insert(index, item);
                    Ok(json!(order))
                }
                _ => Err("制作命令无效".into()),
            }
        }
    }
}
