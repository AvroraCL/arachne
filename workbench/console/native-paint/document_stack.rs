//! Execute drawing layers, groups and clipping stacks in sibling order.

use crate::composite::{
    arachne_mask_document_buffer_v2, composite_document_buffer, ToneGates, ToneOptions,
};
use crate::drawing_scratch::{DrawingScratch, Pixel};
use crate::feather_mask::DrawingMask;
use crate::layer_styles::{apply_styles, StyleBlend, StyleSpec};
use crate::mask::DOCUMENT_TILE_PIXELS;
use crate::registration_cache::write_error;
use crate::transfer::WorkingTransfer;
use serde::Deserialize;
use std::collections::HashMap;
use std::ptr::{null, null_mut};
use std::slice::{from_raw_parts, from_raw_parts_mut};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Layer<'a> {
    id: &'a str,
    parent_id: Option<&'a str>,
    kind: &'a str,
    visible: bool,
    pub(crate) opacity: f64,
    #[serde(default)]
    clipped: bool,
    #[serde(default)]
    pub(crate) mode: u8,
    #[serde(default)]
    pub(crate) passthrough: bool,
    pub(crate) styles: Option<StyleSpec>,
    pub(crate) blend_if: Option<ToneOptions>,
    pub(crate) mask_enabled: bool,
}

impl Layer<'_> {
    pub(crate) fn active(&self) -> bool {
        self.visible && self.opacity != 0.0
    }
}

#[repr(u8)]
#[derive(Clone, Copy)]
pub(crate) enum Action {
    Draw,
    Group,
    ClipStack,
    Clipped,
}

#[derive(Clone, Copy)]
struct Step {
    layer: usize,
    length: usize,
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
                length: 1,
                action: if group { Action::Group } else { Action::Draw },
            });
        }
        while let Some(clipped) = siblings.next_if(|&index| layers[index].clipped) {
            if active && can_clip && layers[clipped].active() {
                steps[start].action = Action::ClipStack;
                steps.push(Step {
                    layer: clipped,
                    length: 1,
                    action: Action::Clipped,
                });
            }
        }
        if active {
            if group {
                compile(layers, children, Some(base.id), steps);
            }
            steps[start].length = steps.len() - start;
        }
    }
}

type RenderResult = Result<(), Box<dyn std::error::Error>>;

#[repr(C)]
pub struct Callbacks {
    draw: unsafe extern "C" fn(usize, Action, *mut Pixel, isize, bool, &mut f32) -> bool,
    mask: unsafe extern "C" fn(usize, *mut *const DrawingMask) -> bool,
}

#[derive(Clone, Copy)]
pub(crate) struct Pick {
    pub(crate) id: usize,
    pub(crate) local: bool,
}

fn pick_args(pick: Option<Pick>) -> (isize, bool) {
    pick.map_or((-1, false), |pick| (pick.id as isize, pick.local))
}

struct Hit {
    layer: usize,
    alpha: f64,
    narrow: bool,
}

impl Hit {
    fn new(layer: usize, alpha: f32) -> Self {
        Self { layer, alpha: alpha.into(), narrow: false }
    }

    fn scale(&mut self, alpha: f64, narrow: bool) {
        self.narrow |= narrow;
        self.alpha = if self.narrow {
            ((self.alpha as f32) * (alpha as f32)).into()
        } else {
            self.alpha * alpha
        };
    }

    fn visible(&self) -> bool {
        if self.narrow {
            self.alpha as f32 > 1.0_f32 / 255.0
        } else {
            self.alpha > 1.0_f64 / 255.0
        }
    }
}

struct Stack<'a> {
    layers: &'a [Layer<'a>],
    draw_source: &'a DrawSource<'a>,
    read_mask: &'a ReadMask<'a>,
    transfer: WorkingTransfer,
    size: usize,
    nominal_size: usize,
}

type DrawSource<'a> = dyn Fn(usize, Action, &mut [Pixel], isize, bool) -> Result<f32, Box<dyn std::error::Error>> + 'a;
type ReadMask<'a> = dyn Fn(usize, &mut dyn FnMut(Option<&DrawingMask>) -> RenderResult) -> RenderResult + 'a;

fn plan(layers: &[Layer<'_>]) -> Vec<Step> {
    let mut children = HashMap::<_, Vec<_>>::new();
    for (index, layer) in layers.iter().enumerate() {
        children.entry(layer.parent_id).or_default().push(index);
    }
    let mut steps = Vec::with_capacity(layers.len());
    compile(layers, &mut children, None, &mut steps);
    steps
}

/// Match the exact group and clipping rules used for composition. Preparing an
/// embedded layer can require a second full-size canvas, even for a small tile.
pub(crate) fn drawn_layers(layers: &[Layer<'_>]) -> impl Iterator<Item = usize> {
    plan(layers).into_iter().map(|step| step.layer)
}

pub(crate) fn paint_native<'a>(
    layers: &[Layer<'a>], target: &mut [Pixel], size: usize, nominal_size: usize,
    transfer: WorkingTransfer, draw_source: &DrawSource<'_>, read_mask: &ReadMask<'_>,
    pick: Option<Pick>,
) -> Result<Vec<&'a str>, Box<dyn std::error::Error>> {
    let stack = Stack { layers, draw_source, read_mask, transfer, size, nominal_size };
    let mut hits = Vec::new();
    stack.paint(target, &plan(layers), 0, pick, &mut hits)?;
    Ok(hits.iter().rev().filter(|hit| hit.visible()).map(|hit| layers[hit.layer].id).collect())
}

impl Stack<'_> {
    fn render(&self, target: &mut [Pixel], pick: Option<Pick>) -> Result<Option<usize>, Box<dyn std::error::Error>> {
        let mut hits = Vec::new();
        self.paint(target, &plan(self.layers), 0, pick, &mut hits)?;
        Ok(hits.iter().rev().find(|hit| hit.visible()).map(|hit| hit.layer))
    }

    fn draw(
        &self, index: usize, action: Action, target: &mut [Pixel], pick: Option<Pick>, hits: &mut Vec<Hit>,
    ) -> RenderResult {
        let (sample, local) = pick_args(pick);
        let coverage = (self.draw_source)(index, action, target, sample, local)?;
        if coverage > 0.0 {
            hits.push(Hit::new(index, coverage));
        }
        Ok(())
    }

    fn paint(
        &self, target: &mut [Pixel], mut steps: &[Step], depth: usize, pick: Option<Pick>,
        hits: &mut Vec<Hit>,
    ) -> RenderResult {
        while let Some(step) = steps.first() {
            let count = step.length;
            let children = &steps[1..count];
            match step.action {
                Action::Group => self.group(target, step.layer, children, depth, pick, hits)?,
                Action::ClipStack => self.clips(target, step.layer, children, depth, pick, hits)?,
                _ => self.draw(step.layer, Action::Draw, target, pick, hits)?,
            }
            steps = &steps[count..];
        }
        Ok(())
    }

    fn group(
        &self, target: &mut [Pixel], index: usize, children: &[Step], depth: usize, pick: Option<Pick>,
        hits: &mut Vec<Hit>,
    ) -> RenderResult {
        let group = &self.layers[index];
        if group.mask_enabled {
            (self.read_mask)(index, &mut |mask| self.paint_group(target, index, children, depth, pick, hits, mask))
        } else {
            self.paint_group(target, index, children, depth, pick, hits, None)
        }
    }

    fn paint_group(
        &self, target: &mut [Pixel], index: usize, children: &[Step], depth: usize, pick: Option<Pick>,
        hits: &mut Vec<Hit>, mask: Option<&DrawingMask>,
    ) -> RenderResult {
        let group = &self.layers[index];
        let passthrough = group.passthrough && group.styles.is_none();
        if passthrough && group.opacity == 1.0 && mask.is_none() {
            return self.paint(target, children, depth, pick, hits);
        }
        let start = hits.len();
        {
            let mut scratch = DrawingScratch::new(target.len(), depth > 0)?;
            let buffer = scratch.pixels();
            if passthrough {
                buffer.copy_from_slice(target);
            }
            let child_pick = pick.map(|p| Pick { local: p.local && group.styles.is_none(), ..p });
            self.paint(buffer, children, depth + 1, child_pick, hits)?;
            let opacity = group.opacity as f32;
            if passthrough {
                let (view, source, offset) = sample_view(target, buffer, pick);
                unsafe {
                    arachne_resolve_document_group_v3(
                        view.as_mut_ptr(), source.as_ptr(), view.len(), offset, opacity, mask,
                    )
                };
            } else if let Some(styles) = &group.styles {
                if let Some(mask) = mask {
                    unsafe { arachne_mask_document_buffer_v2(buffer.as_mut_ptr(), buffer.len(), mask) };
                }
                let (sample, local) = pick_args(pick);
                let options = StyleBlend {
                    opacity, mode: group.mode, clipped: false, local, sample, tone: null(),
                };
                unsafe {
                    apply_styles(target, buffer, self.size, self.nominal_size, styles, &self.transfer, &options)
                };
            } else {
                flatten(target, buffer, opacity, group.mode, None, pick, mask);
            }
        }
        if start < hits.len() {
            let weight = if let (Some(mask), Some(pick)) = (mask, pick) {
                let coverage = unsafe { mask.weight(pick.id) };
                f64::from(group.opacity as f32 * coverage)
            } else {
                group.opacity
            };
            for hit in &mut hits[start..] {
                hit.scale(weight, mask.is_some());
            }
        }
        Ok(())
    }

    fn clips(
        &self, target: &mut [Pixel], index: usize, clipped: &[Step], depth: usize, pick: Option<Pick>,
        hits: &mut Vec<Hit>,
    ) -> RenderResult {
        let base = &self.layers[index];
        let start = hits.len();
        let mut scratch = DrawingScratch::new(target.len(), depth > 0)?;
        let buffer = scratch.pixels();
        self.draw(index, Action::ClipStack, buffer, pick, hits)?;
        for step in clipped {
            self.draw(step.layer, Action::Clipped, buffer, pick, hits)?;
        }
        let gates = base.blend_if.as_ref().map(|tone| ToneGates::new(tone, self.transfer));
        let weight = flatten(target, buffer, base.opacity as f32, base.mode, gates, pick, None);
        if weight > 0.0 {
            if hits.get(start).is_some_and(|hit| hit.layer == index) {
                hits[start] = Hit::new(index, weight);
            } else {
                hits.insert(start, Hit::new(index, weight));
            }
            for hit in &mut hits[start + 1..] {
                hit.scale(weight.into(), false);
            }
        } else {
            hits.truncate(start);
        }
        Ok(())
    }
}

fn sample_view<'a>(
    target: &'a mut [Pixel], source: &'a [Pixel], pick: Option<Pick>,
) -> (&'a mut [Pixel], &'a [Pixel], usize) {
    if let Some(Pick { id, local: true }) = pick {
        (&mut target[id..id + 1], &source[id..id + 1], id)
    } else {
        (target, source, 0)
    }
}

fn flatten(
    target: &mut [Pixel], source: &[Pixel], opacity: f32, mode: u8, gates: Option<ToneGates>,
    pick: Option<Pick>, mask: Option<&DrawingMask>,
) -> f32 {
    let (target, source, offset) = sample_view(target, source, pick);
    let sample = pick.map_or(usize::MAX, |pick| pick.id - offset);
    unsafe { composite_document_buffer(target, source, offset, opacity, mode, gates, sample, mask) }
}

/// Execute the drawing stack with native scratch ownership. Source layers
/// and masks still use the drawing surface supplied by the caller.
/// # Safety
/// The input is validated layer metadata. Space is readable for space_length
/// bytes. Target is writable for size² pixels, independent of
/// inputs. A nonnegative sample belongs to the target. Callbacks preserve the
/// borrowed masks until release and do not retain pixel buffers. Error is
/// an independent writable region of capacity bytes.
#[no_mangle]
pub unsafe extern "C" fn arachne_render_document_stack_v4(
    input: *const u8, input_length: usize, target: *mut Pixel,
    size: usize, nominal_size: usize, space: *const u8, space_length: usize,
    sample: isize, local: bool, callbacks: &Callbacks, hit: &mut isize,
    error: *mut u8, capacity: usize,
) -> usize {
    let result = (|| {
        let input = unsafe { from_raw_parts(input, input_length) };
        let space = std::str::from_utf8(unsafe { from_raw_parts(space, space_length) })?;
        let layers: Vec<Layer<'_>> = serde_json::from_slice(input)?;
        let target = unsafe { from_raw_parts_mut(target, size * size) };
        let draw_source = |index, action, target: &mut [Pixel], sample, local| {
            let mut coverage = 0.0;
            if unsafe { (callbacks.draw)(index, action, target.as_mut_ptr(), sample, local, &mut coverage) } {
                Ok(coverage)
            } else {
                Err("drawing callback failed".into())
            }
        };
        let read_mask = |index, paint: &mut dyn FnMut(Option<&DrawingMask>) -> RenderResult| {
            let mut mask = null();
            if !unsafe { (callbacks.mask)(index, &mut mask) } {
                return Err("drawing callback failed".into());
            }
            let result = paint(unsafe { mask.as_ref() });
            let released = mask.is_null() || unsafe { (callbacks.mask)(index, null_mut()) };
            result.and(released.then_some(()).ok_or_else(|| "drawing mask release failed".into()))
        };
        let stack = Stack { layers: &layers, draw_source: &draw_source, read_mask: &read_mask,
            transfer: WorkingTransfer::new(space), size, nominal_size };
        let pick = (sample >= 0).then_some(Pick { id: sample as usize, local });
        *hit = stack.render(target, pick)?.map_or(-1, |index| index as isize);
        Ok(())
    })();
    write_error(result, error, capacity)
}

/// Interpolate the group result against the original premultiplied backdrop.
///
/// # Safety
/// Both arrays contain count initialized RGBA pixels, are disjoint, and
/// represent the same range of canvas pixels starting at offset.
#[no_mangle]
pub unsafe extern "C" fn arachne_resolve_document_group_v3(
    target: *mut [f32; 4], group: *const [f32; 4], count: usize, offset: usize,
    opacity: f32, mask: Option<&DrawingMask>,
) {
    let target = unsafe { from_raw_parts_mut(target, count) };
    let group = unsafe { from_raw_parts(group, count) };
    let Some(mask) = mask else {
        for (backdrop, result) in target.iter_mut().flatten().zip(group.iter().flatten()) {
            *backdrop += (*result - *backdrop) * opacity;
        }
        return;
    };
    let mut scratch = Vec::new();
    let mut ids = Vec::with_capacity(count.min(DOCUMENT_TILE_PIXELS));
    for (tile, (target, group)) in target.chunks_mut(DOCUMENT_TILE_PIXELS).zip(group.chunks(DOCUMENT_TILE_PIXELS)).enumerate() {
        let start = (offset + tile * DOCUMENT_TILE_PIXELS) as isize;
        ids.clear();
        ids.extend(start..start + target.len() as isize);
        let weights = unsafe { mask.weights(&ids, &mut scratch) };
        for ((backdrop, result), &coverage) in target.iter_mut().zip(group).zip(weights) {
            let amount = opacity * coverage;
            for (back, new) in backdrop.iter_mut().zip(result) {
                *back += (*new - *back) * amount;
            }
        }
    }
}
