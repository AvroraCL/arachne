//! Resolve the ordered material stack before opening images or evaluating tiles.

use crate::material_channels::{CHANNELS, CHANNEL_COUNT};
use serde::Deserialize;
use std::collections::HashMap;
use std::slice::{from_raw_parts, from_raw_parts_mut};

// Bits 0 and 1 retain the legacy coverage/luminance ABI.
pub(crate) const EXTRA_ANCHORS: [&str; 6] = ["mask", "metallic", "roughness", "height", "alpha", "ao"];
pub(crate) fn anchor_index(channel: &str) -> Option<usize> {
    EXTRA_ANCHORS.iter().position(|&key| key == channel)
}

pub(crate) const SKIP: u8 = 0;
pub(crate) const DRAW: u8 = 1;
pub(crate) const ANCHOR_INPUT: u8 = 2;
pub(crate) const INSPECT_MASK: u8 = 3;
pub(crate) const GROUP: u8 = 4;
pub(crate) const INSPECT_GROUP: u8 = 5;

fn one() -> f64 {
    1.0
}

fn enabled() -> bool {
    true
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Layer {
    id: String,
    kind: String,
    parent_id: Option<String>,
    visible: bool,
    #[serde(default = "one")]
    opacity: f64,
    #[serde(default = "enabled")]
    mask_enabled: bool,
    #[serde(default)]
    mask_effects: Vec<Effect>,
    #[serde(default)]
    channels: HashMap<String, bool>,
    #[serde(default)]
    channel_opacity: HashMap<String, f64>,
    blend: Option<String>,
    #[serde(default)]
    channel_blend: HashMap<String,String>,
}

impl Layer {
    fn channel_amount(&self, name: &str) -> f64 {
        if self.channels.get(name) == Some(&true) {
            self.channel_opacity.get(name).copied().unwrap_or(1.0)
        } else {
            0.0
        }
    }

    fn mask_reads_below(&self, inspecting: bool) -> bool {
        (self.mask_enabled || inspecting) && self.mask_effects.iter().any(|effect| {
            matches!(effect.kind.as_str(), "compare" | "microRelief")
                && effect.enabled && effect.opacity > 0.0
        })
    }

    fn passes_through(&self) -> bool {
        CHANNELS.iter().any(|channel| {
            let mode = if channel.name == "color" {
                self.blend.as_deref()
            } else {
                self.channel_blend.get(channel.name).map(String::as_str)
            };
            mode == Some("passthrough") && self.channel_amount(channel.name) > 0.0
        })
    }
}

#[derive(Deserialize)]
struct Effect {
    kind: String,
    enabled: bool,
    opacity: f64,
    source: Option<String>,
    channel: Option<String>,
}

#[derive(Deserialize)]
struct Stack {
    layers: Vec<Layer>,
    inspect: Option<String>,
    isolated: Option<String>,
}

#[repr(C)]
pub struct PlannedLayer {
    pub(crate) channels: [f64; CHANNEL_COUNT],
    pub(crate) effects: u64,
    pub(crate) scope_from: isize,
    pub(crate) action: u8,
    pub(crate) anchors: u8,
    pub(crate) mask_enabled: bool,
}

pub(crate) struct Backdrop {
    pub(crate) needed: bool,
    pub(crate) reset_before: Option<usize>,
}

pub(crate) fn plan_material(
    layers: &[serde_json::Value], inspect: Option<String>, isolated: Option<String>,
) -> Result<(Vec<PlannedLayer>, Backdrop), String> {
    let layers: Vec<Layer> = layers.iter().map(Layer::deserialize)
        .collect::<Result<_, _>>().map_err(|error| error.to_string())?;
    let mut output: Vec<_> = (0..layers.len()).map(|_| PlannedLayer::default()).collect();
    let backdrop = plan(Stack {layers, inspect, isolated}, &mut output).map_err(str::to_owned)?;
    Ok((output, backdrop))
}

impl Default for PlannedLayer {
    fn default() -> Self {
        Self {
            channels: [0.0; CHANNEL_COUNT],
            effects: 0,
            scope_from: -1,
            action: SKIP,
            anchors: 0,
            mask_enabled: false,
        }
    }
}

fn plan(stack: Stack, output: &mut [PlannedLayer]) -> Result<Backdrop, &'static str> {
    let Stack {
        layers,
        inspect,
        isolated,
    } = stack;
    if layers.len() != output.len() {
        return Err("材质图层数量和执行缓冲区不一致");
    }
    let by_id: HashMap<_, _> = layers
        .iter()
        .enumerate()
        .map(|(index, layer)| (layer.id.as_str(), index))
        .collect();
    let index_of = |id: Option<&str>| id.and_then(|id| by_id.get(id).copied());
    let parents: Vec<_> = layers
        .iter()
        .map(|layer| index_of(layer.parent_id.as_deref()))
        .collect();
    let inspect = index_of(inspect.as_deref());
    let isolated = index_of(isolated.as_deref());
    let target = inspect.or(isolated);
    // Pass-through, comparison and micro-relief read the visible composite below.
    // Keep it alive for solo views and layer thumbnails as well as mask inspection.
    let mut backdrop = target.filter(|&i| {
        let layer = &layers[i];
        layer.mask_reads_below(inspect == Some(i)) || isolated.is_some() && layer.passes_through()
    });
    let mut reset = None;
    // Expand the solo subtree before adding backdrop layers. A folder that
    // contributes below the target must not pull in siblings above it.
    let mut solo = vec![false; layers.len()];
    if let Some(root) = isolated {
        solo[root] = true;
        for i in root + 1..layers.len() {
            solo[i] = parents[i].is_some_and(|parent| solo[parent]);
        }
    }
    let mut wanted: Vec<_> = (0..layers.len())
        .map(|i| target.is_none_or(|target| target == i) || solo[i] || backdrop.is_some_and(|end| i < end))
        .collect();

    // Effect references point down the stack. Reverse iteration expands transitive
    // dependencies before their source rows are considered for rendering.
    for (i, layer) in layers.iter().enumerate().rev() {
        let mut row = PlannedLayer::default();
        row.anchors = output[i].anchors;
        // An anchor can in turn depend on the composite beneath its source.
        // Evaluate this prefix once, then keep only its published anchors.
        if row.anchors != 0 && backdrop.is_none() && target.is_some_and(|root| i < root)
            && layer.visible && layer.opacity > 0.0
            && (layer.mask_reads_below(false) || layer.passes_through())
        {
            backdrop = Some(i + 1);
            wanted[..i].fill(true);
            reset = isolated;
        }
        row.mask_enabled = layer.mask_enabled || inspect == Some(i);
        if row.mask_enabled {
            // Project validation limits each stack to 12 effects.
            if layer.mask_effects.len() > u64::BITS as usize {
                return Err("材质蒙版效果超过执行计划的容量");
            }
            for (effect_index, effect) in layer.mask_effects.iter().enumerate() {
                if !effect.enabled || effect.opacity == 0.0 {
                    continue;
                }
                row.effects |= 1 << effect_index;
                if wanted[i] && effect.kind == "anchor" {
                    if let Some(source) = index_of(effect.source.as_deref()) {
                        wanted[source] = true;
                        output[source].anchors |= match effect.channel.as_deref() {
                            Some("coverage") => 1,
                            Some("luminance") => 2,
                            Some(key) => 4 << anchor_index(key).ok_or("材质蒙版锚点通道无效")?,
                            _ => return Err("材质蒙版锚点通道无效"),
                        };
                    }
                }
            }
        }
        output[i] = row;
    }

    let mut folder_visible = vec![None; layers.len()];
    for (i, (layer, row)) in layers.iter().zip(output).enumerate() {
        let below = backdrop.is_some_and(|end|i<end);
        let parent = parents[i];
        let parent_visible = parent
            .and_then(|index| folder_visible[index])
            .unwrap_or(isolated.is_none() || below);
        let visible = isolated == Some(i)
            || (isolated.is_none() || below || solo[i]) && parent_visible && layer.visible;
        row.scope_from = parent
            .filter(|&id| isolated != Some(i) && parent_visible && id < i)
            .map_or(-1, |id| id as isize);
        let inspection = inspect == Some(i);
        if layer.kind == "group" {
            folder_visible[i] = Some(visible && layer.opacity > 0.0);
            row.action = if inspection {
                INSPECT_GROUP
            } else if (inspect.is_none() || below) && visible && layer.opacity > 0.0 {
                GROUP
            } else {
                SKIP
            };
            continue;
        }

        let input_only = (inspect.is_some() && !below || isolated.is_some() && !visible) && !inspection;
        row.action = if inspection {
            INSPECT_MASK
        } else if input_only {
            if row.anchors == 0 || !layer.visible || layer.opacity == 0.0 {
                continue;
            }
            ANCHOR_INPUT
        } else {
            if !visible || layer.opacity == 0.0 {
                continue;
            }
            DRAW
        };
        for (value, channel) in row.channels.iter_mut().zip(CHANNELS.iter()) {
            *value = layer.channel_amount(channel.name);
        }
        if !inspection && !row.channels.iter().any(|&value| value > 0.0) {
            row.action = SKIP;
        }
    }
    Ok(Backdrop { needed: backdrop.is_some(), reset_before: reset })
}

/// # Safety
/// The JSON, output rows and error buffer must be valid for their declared
/// lengths and disjoint. The caller zeroes the error buffer and output rows.
#[no_mangle]
pub unsafe extern "C" fn arachne_plan_material_stack_v1(
    input: *const u8,
    size: usize,
    output: *mut PlannedLayer,
    count: usize,
    error: *mut u8,
    capacity: usize,
) -> bool {
    let source = unsafe { from_raw_parts(input, size) };
    let rows = unsafe { from_raw_parts_mut(output, count) };
    rows.fill_with(PlannedLayer::default);
    let result = serde_json::from_slice(source)
        .map_err(|error| error.to_string())
        .and_then(|stack| plan(stack, rows).map_err(str::to_owned));
    if let Err(message) = result {
        let limit = message.len().min(capacity.saturating_sub(1));
        unsafe { from_raw_parts_mut(error, limit) }.copy_from_slice(&message.as_bytes()[..limit]);
        return false;
    }
    true
}
