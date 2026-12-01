//! Plan Cycles lighting edits from Blender's observed lights and world nodes.

use crate::camera_framing::aim_negative_z;
use crate::render_lighting::{profile, rotate};
use crate::transfer::decode_srgb64;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;

const INVALID: &str = "Cycles 布光预设无效";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Settings {
    pub(crate) preset: String,
    pub(crate) light_strength: f64,
    pub(crate) environment_strength: f64,
    environment_color: String,
    rotation: f64,
}

pub(crate) struct ExistingLight {
    pub(crate) data: u64,
    pub(crate) energy: f64,
    pub(crate) hidden: bool,
}

pub(crate) struct Background {
    pub(crate) linked: bool,
    pub(crate) strength: f64,
}

pub(crate) enum World {
    Flat { color: [f32; 3] },
    Nodes { backgrounds: Vec<Background> },
}

pub(crate) enum WorldEdit {
    Enable { node: Value },
    Set { index: usize, strength: f64 },
    Multiply { index: usize, node: Value },
}

#[derive(Serialize)]
pub(crate) struct LightReport {
    pub(crate) name: String,
    #[serde(rename = "type")]
    pub(crate) kind: String,
    pub(crate) energy: f64,
}

fn background_node(color: [f64; 4], strength: f64) -> Value {
    json!({"kind": "ShaderNodeBackground", "inputs": [["Color", color], ["Strength", strength]]})
}

fn world_edits(world: Option<World>, gain: f64) -> (usize, Vec<WorldEdit>) {
    let mut edits = Vec::new();
    let backgrounds = match world {
        None => 0,
        Some(World::Flat { color }) => {
            if gain != 1.0 {
                edits.push(WorldEdit::Enable {
                    node: background_node(
                        [
                            f64::from(color[0]),
                            f64::from(color[1]),
                            f64::from(color[2]),
                            1.0,
                        ],
                        gain,
                    ),
                });
            }
            1
        }
        Some(World::Nodes { backgrounds }) => {
            let count = backgrounds.len();
            if gain != 1.0 {
                edits.extend(
                    backgrounds
                        .into_iter()
                        .enumerate()
                        .map(|(index, background)| {
                            if background.linked {
                                WorldEdit::Multiply {
                                    index,
                                    node: json!({
                                        "kind": "ShaderNodeMath",
                                        "label": "阿拉克涅环境强度",
                                        "attributes": [["operation", "MULTIPLY"]],
                                        "inputs": [[1, gain]],
                                    }),
                                }
                            } else {
                                WorldEdit::Set {
                                    index,
                                    strength: background.strength * gain,
                                }
                            }
                        }),
                );
            }
            count
        }
    };
    (backgrounds, edits)
}

pub(crate) struct SourcePlan {
    pub(crate) energies: Vec<(usize, f64)>,
    pub(crate) visible: Vec<usize>,
    pub(crate) backgrounds: usize,
    pub(crate) world_edits: Vec<WorldEdit>,
}

pub(crate) fn source(
    lights: Vec<ExistingLight>,
    world: Option<World>,
    light_gain: f64,
    environment_gain: f64,
) -> SourcePlan {
    let (backgrounds, world_edits) = world_edits(world, environment_gain);
    let mut seen = HashSet::new();
    let mut energies = Vec::new();
    let mut visible = Vec::new();
    for (index, light) in lights.into_iter().enumerate() {
        // Linked light objects share the same Blender datablock.
        if seen.insert(light.data) {
            energies.push((index, light.energy * light_gain));
        }
        if !light.hidden {
            visible.push(index);
        }
    }
    SourcePlan {
        energies,
        visible,
        backgrounds,
        world_edits,
    }
}

pub(crate) fn preset(
    settings: &Settings,
    center: [f32; 3],
    diagonal: f64,
) -> Result<Value, &'static str> {
    let profile = profile(&settings.preset).ok_or(INVALID)?;
    let hex = settings
        .environment_color
        .strip_prefix('#')
        .filter(|hex| hex.len() == 6 && hex.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .ok_or(INVALID)?;
    let [_, r, g, b] = u32::from_str_radix(hex, 16)
        .map_err(|_| INVALID)?
        .to_be_bytes();
    let radius = (diagonal / 2.0).max(1e-5);
    let angle = settings.rotation.to_radians().sin_cos();
    let lights = [
        "Arachne Cycles Key",
        "Arachne Cycles Fill",
        "Arachne Cycles Rim",
    ]
    .into_iter()
    .enumerate()
    .map(|(index, name)| {
        let rotated = rotate(profile.positions[index], angle);
        // Match Blender's single-precision vector operations.
        let position: [f32; 3] =
            std::array::from_fn(|axis| center[axis] + rotated[axis] as f32 * radius as f32);
        let outward = std::array::from_fn(|axis| position[axis] - center[axis]);
        json!({
            "name": name, "position": position,
            "orientation": aim_negative_z(outward),
            "type": "AREA",
            "attributes": [
                ["energy", profile.intensities[1][index] * radius * radius * settings.light_strength],
                ["shape", "DISK"],
                ["size", profile.sizes[index] * radius],
            ],
        })
    })
    .collect::<Vec<_>>();
    let color = [r, g, b].map(|component| decode_srgb64(f64::from(component) / 255.0));
    Ok(json!({
        "lights": lights,
        "world": {
            "name": "Arachne Cycles World",
            "nodes": [
                background_node([color[0], color[1], color[2], 1.0], settings.environment_strength),
                {"kind": "ShaderNodeOutputWorld"},
            ],
            "links": [[[0, "Background"], [1, "Surface"]]],
        },
    }))
}

pub(crate) fn report(settings: Value, backgrounds: usize, mut lights: Vec<LightReport>) -> Value {
    lights.sort_by(|a, b| a.name.cmp(&b.name));
    json!({"options": settings, "worldBackgrounds": backgrounds, "lights": lights})
}
