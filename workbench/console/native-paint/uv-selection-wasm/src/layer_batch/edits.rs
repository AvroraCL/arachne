//! Authoring commands that retain the stored stack order.

use super::{
    append_tree, identifier, locked, Error, Layer, Request, Tree, INVALID_COPY, INVALID_PLACEMENT,
};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

const LOCKED: &str = "图像图层或上级组已锁定";

#[derive(Serialize)]
struct Edit<'a> {
    order: Vec<usize>,
    parents: Vec<(usize, Option<&'a str>)>,
    clipping: Vec<(usize, bool)>,
}

impl Edit<'_> {
    fn new(order: Vec<usize>) -> Self {
        Self {
            order,
            parents: vec![],
            clipping: vec![],
        }
    }
}

impl<'a> Tree<'a> {
    fn parent_id(&self, parent: Option<usize>) -> Option<&'a str> {
        parent.map(|index| self.layers[index].id.as_str())
    }

    fn find_layer(&self, value: &Value) -> Option<usize> {
        value.as_str().and_then(|id| self.by_id.get(id)).copied()
    }

    fn check_group_lock(&self, index: usize) -> Result<(), Error> {
        if self.locked(index) {
            return Err(locked(LOCKED));
        }
        Ok(())
    }

    fn insertion(&self, request: &Request) -> Result<Value, Error> {
        let kind = request.kind.as_str().ok_or("图像图层参数无效")?;
        let mut index =
            requested_index(&request.index, self.layers.len()).ok_or("图像图层参数无效")?;
        let parent = if request.target_id.is_null() {
            None
        } else {
            let group = self
                .find_layer(&request.target_id)
                .filter(|&i| identifier(&self.layers[i].id) && self.layers[i].group())
                .ok_or("目标图层组不存在")?;
            self.check_group_lock(group)?;
            Some(group)
        };
        let next = (index..self.layers.len())
            .find(|&i| self.parents[i] == parent)
            .filter(|&i| self.layers[i].clipped);
        let mut clipped = false;
        if let Some(next) = next {
            if kind == "group" {
                index = self.following_clips(next).last().copied().unwrap_or(next) + 1;
            } else {
                clipped = self.bases[next].is_some();
            }
        }
        Ok(json!({ "index":index, "parentId":self.parent_id(parent), "clipped":clipped }))
    }

    fn group(&self, request: &'a Request) -> Result<Edit<'a>, Error> {
        let list = request
            .ids
            .as_array()
            .filter(|ids| !ids.is_empty() && ids.len() <= self.layers.len())
            .ok_or("请选择要成组的图层")?;
        if list
            .iter()
            .enumerate()
            .any(|(index, item)| list[..index].contains(item))
        {
            return Err("请选择要成组的图层".into());
        }
        let selected = list
            .iter()
            .filter_map(|id| self.find_layer(id))
            .collect::<BTreeSet<_>>();
        let Some(&first) = selected.first() else {
            return Err("请选择同一层级的图层".into());
        };
        let parent = self.parents[first];
        if selected.len() != list.len()
            || selected.iter().any(|&index| self.parents[index] != parent)
        {
            return Err("请选择同一层级的图层".into());
        }
        for &index in &selected {
            self.check_group_lock(index)?;
        }
        for (index, layer) in self.layers.iter().enumerate() {
            if layer.clipped
                && selected.contains(&index)
                    != self.bases[index].is_some_and(|base| selected.contains(&base))
            {
                return Err("请将剪贴蒙版和对应底层一起成组".into());
            }
        }
        let group = self.layers.len();
        let new_id = request.new_id.as_str().ok_or("新图层组参数无效")?;
        let mut edit = Edit::new((0..group).collect());
        edit.order.insert(selected.last().unwrap() + 1, group);
        edit.parents.push((group, self.parent_id(parent)));
        edit.parents
            .extend(selected.into_iter().map(|i| (i, Some(new_id))));
        Ok(edit)
    }

    fn ungroup(&self, group: usize) -> Result<Edit<'a>, Error> {
        if !self.layers[group].group() {
            return Err("请选择图层组".into());
        }
        let children = &self.children[group];
        let mut order = Vec::with_capacity(self.layers.len() - 1);
        for index in 0..self.layers.len() {
            if index == group {
                order.extend_from_slice(children);
            } else if self.parents[index] != Some(group) {
                order.push(index);
            }
        }
        let mut edit = Edit::new(order);
        edit.parents.extend(
            children
                .iter()
                .map(|&index| (index, self.parent_id(self.parents[group]))),
        );
        Ok(edit)
    }

    fn remove_one(&self, layer: usize) -> Result<Edit<'a>, Error> {
        let mut nested = vec![];
        append_tree(&mut nested, &self.children, layer);
        if nested.iter().any(|&index| self.layers[index].locked) {
            return Err(locked(LOCKED));
        }
        let mut edit = Edit::new(
            (0..self.layers.len())
                .filter(|index| *index != layer && !nested.contains(index))
                .collect(),
        );
        if !self.layers[layer].clipped {
            edit.clipping.extend(
                self.following_clips(layer)
                    .iter()
                    .map(|&index| (index, false)),
            );
        }
        Ok(edit)
    }

    fn copy_one(&self, source: usize, request: &Request) -> Result<Value, Error> {
        let id = request.new_id.as_str().ok_or(INVALID_COPY)?;
        let mut indices = vec![source];
        append_tree(&mut indices, &self.children, source);
        let all_ids = std::iter::once(id).chain(request.descendant_ids.iter().map(String::as_str));
        let ids = indices
            .iter()
            .copied()
            .zip(all_ids)
            .collect::<BTreeMap<_, _>>();
        if ids.len() != indices.len() {
            return Err(INVALID_COPY.into());
        }
        let copies = indices.into_iter().map(|index| {
            let layer = &self.layers[index];
            let (name, parent) = if index == source {
                let name = layer
                    .name
                    .iter()
                    .take(90)
                    .copied()
                    .chain(" 副本".encode_utf16())
                    .collect::<Vec<_>>();
                (name, layer.parent_id.as_deref())
            } else {
                (
                    layer.name.clone(),
                    self.parents[index].map(|parent| ids[&parent]),
                )
            };
            json!({ "source":index, "id":ids[&index], "name":name, "parentId":parent })
        });
        let after = if self.layers[source].clipped {
            source
        } else {
            self.following_clips(source)
                .last()
                .copied()
                .unwrap_or(source)
        };
        let mut output = (0..self.layers.len())
            .map(|index| json!(index))
            .collect::<Vec<_>>();
        output.splice(after + 1..after + 1, copies);
        Ok(json!(output))
    }

    fn arrange_one(&self, layer: usize, request: &Request) -> Result<Edit<'a>, Error> {
        let anchor = self
            .find_layer(&request.anchor_id)
            .filter(|&index| index != layer)
            .ok_or(INVALID_PLACEMENT)?;
        let placement = request.placement.as_str().ok_or(INVALID_PLACEMENT)?;
        let parent = match placement {
            "inside" if !self.layers[anchor].group() => return Err("请选择目标图层组".into()),
            "inside" => Some(anchor),
            "above" | "below" => self.parents[anchor],
            _ => return Err(INVALID_PLACEMENT.into()),
        };
        if let Some(parent) = parent {
            self.check_group_lock(parent)?;
        }
        let mut ancestor = self.parents[anchor];
        while let Some(index) = ancestor {
            if index == layer {
                return Err("不能将图层组移入自身".into());
            }
            ancestor = self.parents[index];
        }
        let siblings = &self.children[parent.unwrap_or(self.layers.len())];
        let next = match placement {
            "above" => siblings
                .iter()
                .copied()
                .skip_while(|&i| i != anchor)
                .skip(1)
                .find(|&i| i != layer),
            "below" => Some(anchor),
            _ => None,
        };
        let after = match placement {
            "above" => Some(anchor),
            "inside" => siblings.iter().rev().find(|&&i| i != layer).copied(),
            _ => None,
        };
        let mut order = (0..self.layers.len())
            .filter(|&index| index != layer)
            .collect::<Vec<_>>();
        let insertion = after
            .map(|after| index_of(&order, after) + 1)
            .unwrap_or_else(|| index_of(&order, anchor));
        order.insert(insertion, layer);
        let mut parents = self.parents.clone();
        parents[layer] = parent;
        let mut clipped = self
            .layers
            .iter()
            .map(|layer| layer.clipped)
            .collect::<Vec<_>>();
        if !self.layers[layer].group() && next.is_some_and(|next| clipped[next]) {
            clipped[layer] = true;
        }
        repair(self.layers, &order, &parents, &mut clipped);
        let mut edit = self.clipping_edit(order, &clipped);
        edit.parents.push((layer, self.parent_id(parent)));
        Ok(edit)
    }

    fn move_one(&self, layer: usize, target: &Value) -> Result<Edit<'a>, Error> {
        let index = requested_index(target, self.layers.len() - 1).ok_or("图像层序无效")?;
        if self.layers.iter().any(Layer::group) {
            return Err("图层组内请指定相邻图层".into());
        }
        let mut order = (0..self.layers.len()).collect::<Vec<_>>();
        if index == layer {
            return Ok(Edit::new(order));
        }
        order.remove(layer);
        let mut clipped = self
            .layers
            .iter()
            .map(|layer| layer.clipped)
            .collect::<Vec<_>>();
        if order.get(index).is_some_and(|&at| clipped[at])
            && base(self.layers, &order, &self.parents, &clipped, index).is_some()
        {
            clipped[layer] = true;
        }
        order.insert(index, layer);
        repair(self.layers, &order, &self.parents, &mut clipped);
        Ok(self.clipping_edit(order, &clipped))
    }

    fn set_clipping(&self, layer: usize, value: &Value) -> Result<Edit<'a>, Error> {
        let value = value.as_bool().ok_or("请选择创建或释放剪贴蒙版")?;
        let order = (0..self.layers.len()).collect::<Vec<_>>();
        let clipped = self
            .layers
            .iter()
            .map(|layer| layer.clipped)
            .collect::<Vec<_>>();
        let mut edit = Edit::new(order);
        if value {
            if base(self.layers, &edit.order, &self.parents, &clipped, layer).is_none() {
                return Err("剪贴蒙版需要下方的底层".into());
            }
            edit.clipping.push((layer, true));
        } else if clipped[layer] {
            edit.clipping.push((layer, false));
            edit.clipping.extend(
                self.following_clips(layer)
                    .iter()
                    .map(|&index| (index, false)),
            );
        }
        Ok(edit)
    }

    fn clipping_edit(&self, order: Vec<usize>, clipped: &[bool]) -> Edit<'a> {
        let mut edit = Edit::new(order);
        edit.clipping = clipped
            .iter()
            .copied()
            .enumerate()
            .filter(|&(index, value)| value != self.layers[index].clipped)
            .collect();
        edit
    }
}

fn index_of(order: &[usize], index: usize) -> usize {
    order.iter().position(|&item| item == index).unwrap()
}

fn requested_index(value: &Value, limit: usize) -> Option<usize> {
    let value = value.as_f64()?;
    (value >= 0.0 && value <= limit as f64 && value.fract() == 0.0).then_some(value as usize)
}

fn base(
    layers: &[Layer],
    order: &[usize],
    parents: &[Option<usize>],
    clipped: &[bool],
    position: usize,
) -> Option<usize> {
    let index = order[position];
    if layers[index].group() {
        return None;
    }
    order[..position]
        .iter()
        .rev()
        .find(|&&i| parents[i] == parents[index] && !clipped[i])
        .copied()
        .filter(|&i| !layers[i].group() && layers[i].kind != "adjustment")
}

fn repair(layers: &[Layer], order: &[usize], parents: &[Option<usize>], clipped: &mut [bool]) {
    for (position, &index) in order.iter().enumerate() {
        if clipped[index] && base(layers, order, parents, clipped, position).is_none() {
            clipped[index] = false;
            for &item in order[position + 1..]
                .iter()
                .filter(|&&item| parents[item] == parents[index])
            {
                if !clipped[item] {
                    break;
                }
                clipped[item] = false;
            }
        }
    }
}

pub(super) fn run(request: &Request) -> Result<Value, Error> {
    let tree = Tree::new(&request.layers)?;
    let action = request.operation.as_str();
    match action {
        "validate" => return Ok(Value::Null),
        "insertion" => return tree.insertion(request),
        "group" => return tree.group(request).map(|edit| json!(edit)),
        _ => {}
    }
    let target = tree
        .find_layer(&request.target_id)
        .ok_or("图像图层不存在")?;
    let edit = match action {
        "ungroup" => tree.ungroup(target),
        "removeOne" => tree.remove_one(target),
        "arrangeOne" => tree.arrange_one(target, request),
        "moveOne" => tree.move_one(target, &request.index),
        "setClipping" => tree.set_clipping(target, &request.clipped),
        "copyOne" => return tree.copy_one(target, request),
        _ => unreachable!(),
    }?;
    Ok(json!(edit))
}
