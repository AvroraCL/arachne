//! Resolve drawing layers in sibling order and mix pass-through group results.

use serde::Deserialize;
use std::collections::HashMap;
use crate::mask::{document_weights, ReadDocumentMask, DOCUMENT_TILE_PIXELS};
use std::mem::MaybeUninit;
use std::slice::{from_raw_parts, from_raw_parts_mut};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Layer<'a> {
    id: &'a str,
    parent_id: Option<&'a str>,
    kind: &'a str,
    visible: bool,
    opacity: f64,
    #[serde(default)]
    clipped: bool,
}

impl Layer<'_> {
    fn active(&self) -> bool {
        self.visible && self.opacity != 0.0
    }
}

#[repr(u8)]
#[derive(Clone, Copy)]
enum Action {
    Draw,
    Group,
    ClipStack,
    Clipped,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct Step {
    layer: usize,
    end: usize,
    action: Action,
}

fn compile<'a>(
    layers: &[Layer<'a>],
    children: &mut HashMap<Option<&'a str>, Vec<usize>>,
    parent: Option<&'a str>,
    steps: &mut Vec<Step>,
) {
    let siblings = children.remove(&parent).unwrap_or_default();
    let mut siblings = siblings.into_iter().peekable();
    while let Some(layer) = siblings.next() {
        let base = &layers[layer];
        let start = steps.len();
        let group = base.kind == "group";
        let can_clip = !group && base.kind != "adjustment";
        let active = base.active() && !base.clipped;
        if active {
            steps.push(Step {
                layer,
                end: start + 1,
                action: if group { Action::Group } else { Action::Draw },
            });
        }
        while let Some(clipped) = siblings.next_if(|&index| layers[index].clipped) {
            if active && can_clip && layers[clipped].active() {
                steps[start].action = Action::ClipStack;
                steps.push(Step {
                    layer: clipped,
                    end: steps.len() + 1,
                    action: Action::Clipped,
                });
            }
        }
        if active {
            if group {
                compile(layers, children, Some(base.id), steps);
            }
            steps[start].end = steps.len();
        }
    }
}

/// # Safety
/// Input points to readable JSON for a list of validated layer summaries.
/// Output has capacity for one writable step per layer, independent of input.
/// Returns usize::MAX for an unreadable request.
#[no_mangle]
pub unsafe extern "C" fn arachne_plan_document_stack_v1(
    input: *const u8,
    input_length: usize,
    output: *mut MaybeUninit<Step>,
    capacity: usize,
) -> usize {
    let input = unsafe { from_raw_parts(input, input_length) };
    let Ok(layers) = serde_json::from_slice::<Vec<Layer<'_>>>(input) else {
        return usize::MAX;
    };
    if layers.len() != capacity {
        return usize::MAX;
    }
    let mut children = HashMap::<_, Vec<_>>::new();
    for (index, layer) in layers.iter().enumerate() {
        children.entry(layer.parent_id).or_default().push(index);
    }
    let mut steps = Vec::with_capacity(layers.len());
    compile(&layers, &mut children, None, &mut steps);
    let output = unsafe { from_raw_parts_mut(output, steps.len()) };
    for (slot, step) in output.iter_mut().zip(steps) {
        slot.write(step);
    }
    output.len()
}

/// Interpolate the group result against the original premultiplied backdrop.
///
/// # Safety
/// Both arrays contain count initialized RGBA pixels, are disjoint, and
/// represent the same range of canvas pixels starting at offset.
#[no_mangle]
pub unsafe extern "C" fn arachne_resolve_document_group_v2(
    target: *mut [f32; 4], group: *const [f32; 4], count: usize, offset: usize,
    opacity: f32, read_mask: Option<ReadDocumentMask>,
) -> bool {
    let target = unsafe { from_raw_parts_mut(target, count) };
    let group = unsafe { from_raw_parts(group, count) };
    let Some(read_mask) = read_mask else {
        for (backdrop, result) in target.iter_mut().flatten().zip(group.iter().flatten()) {
            *backdrop += (*result - *backdrop) * opacity;
        }
        return true;
    };
    let mut ids = Vec::with_capacity(count.min(DOCUMENT_TILE_PIXELS));
    for (tile, (target, group)) in target.chunks_mut(DOCUMENT_TILE_PIXELS).zip(group.chunks(DOCUMENT_TILE_PIXELS)).enumerate() {
        let start = (offset + tile * DOCUMENT_TILE_PIXELS) as isize;
        ids.clear();
        ids.extend(start..start + target.len() as isize);
        let Some(weights) = (unsafe { document_weights(read_mask, &ids) }) else { return false };
        for ((backdrop, result), &coverage) in target.iter_mut().zip(group).zip(weights) {
            let amount = opacity * coverage;
            for (back, new) in backdrop.iter_mut().zip(result) {
                *back += (*new - *back) * amount;
            }
        }
    }
    true
}
