//! Read only the registered GLB fields needed for render flags and texture slots.

use super::render_visibility;
use serde::{de::IgnoredAny, Deserialize};
use serde_json::{json, Map, Value};
use std::collections::HashSet;

#[derive(Deserialize)]
struct Scene {
    #[serde(default)]
    nodes: Vec<Node>,
    #[serde(default)]
    meshes: Vec<Mesh>,
    #[serde(default)]
    materials: Vec<Material>,
}

#[derive(Deserialize)]
struct Node {
    name: Option<String>,
    mesh: Option<IgnoredAny>,
}

#[derive(Deserialize)]
struct Mesh {
    primitives: Vec<Primitive>,
}

#[derive(Deserialize)]
struct Primitive {
    material: Option<usize>,
    attributes: Attributes,
}

#[derive(Deserialize)]
struct Attributes {
    #[serde(rename = "TEXCOORD_0")]
    uv: Option<IgnoredAny>,
}

#[derive(Deserialize)]
struct Material {
    name: Option<String>,
    #[serde(default)]
    extensions: Extensions,
    #[serde(default, rename = "pbrMetallicRoughness")]
    pbr: Pbr,
}

#[derive(Default, Deserialize)]
struct Extensions {
    #[serde(rename = "KHR_materials_unlit")]
    unlit: Option<IgnoredAny>,
    #[serde(rename = "KHR_materials_transmission")]
    transmission: Option<IgnoredAny>,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Pbr {
    base_color_factor: Option<[f64; 4]>,
    roughness_factor: Option<f64>,
    metallic_factor: Option<f64>,
    base_color_texture: Option<IgnoredAny>,
    metallic_roughness_texture: Option<IgnoredAny>,
}

fn color([r, g, b, _alpha]: [f64; 4]) -> String {
    let [r, g, b] = [r, g, b].map(|linear| {
        let encoded = if linear <= 0.0031308 {
            linear * 12.92
        } else {
            1.055 * linear.powf(1.0 / 2.4) - 0.055
        };
        (255.0 * encoded).round() as u8
    });
    format!("#{r:02x}{g:02x}{b:02x}")
}

pub(super) fn inspect(description: &[u8], saved_flags: &[u8]) -> Result<Value, &'static str> {
    let scene: Scene = serde_json::from_slice(description).map_err(|_| "GLB 场景描述无效")?;
    let flags: Value = serde_json::from_slice(saved_flags).map_err(|_| "物体渲染显隐无效")?;
    let visibility: Map<_, _> = scene
        .nodes
        .into_iter()
        .filter_map(|node| {
            let name = node.name.filter(|name| !name.is_empty())?;
            node.mesh?;
            let visible = flags.get(&name) != Some(&Value::Bool(false));
            Some((name, Value::Bool(visible)))
        })
        .collect();
    let visibility = render_visibility::checked(visibility)?;
    let materials: Vec<_> = scene
        .materials
        .iter()
        .filter(|material| material.extensions.unlit.is_none())
        .filter_map(|material| material.name.as_deref())
        .filter(|name| !name.is_empty())
        .collect();
    let transmission_materials: Vec<_> = scene
        .materials
        .iter()
        .filter(|material| material.extensions.transmission.is_some())
        .map(|material| material.name.as_deref())
        .collect();
    let uv_materials: HashSet<_> = scene
        .meshes
        .iter()
        .flat_map(|mesh| &mesh.primitives)
        .filter(|primitive| primitive.attributes.uv.is_some())
        .filter_map(|primitive| primitive.material)
        .collect();
    let lit_names: HashSet<_> = materials.iter().copied().collect();
    let texture_slots: Map<_, _> = scene.materials.iter().enumerate().filter_map(|(index, material)| {
        let name = material.name.as_ref()?;
        if !uv_materials.contains(&index) || !lit_names.contains(name.as_str()) {
            return None;
        }
        let pbr = &material.pbr;
        Some((name.clone(), json!({
            "base": {
                "color": color(pbr.base_color_factor.unwrap_or([1.0; 4])),
                "roughness": pbr.roughness_factor.unwrap_or(1.0),
                "metallic": pbr.metallic_factor.unwrap_or(1.0),
            },
            "textured": pbr.base_color_texture.is_some() || pbr.metallic_roughness_texture.is_some(),
        })))
    }).collect();
    Ok(
        json!({ "textureSlots": texture_slots, "visibility": visibility,
        "materials": materials, "transmissionMaterials": transmission_materials }),
    )
}

#[no_mangle]
pub extern "C" fn registered_glb_json_size(header: &[u8; 20], model_file_size: f64) -> f64 {
    if &header[..4] != b"glTF" || header[4..8] != [2, 0, 0, 0] || &header[16..] != b"JSON" {
        return -1.0;
    }
    let length = u32::from_le_bytes(header[12..16].try_into().unwrap());
    if model_file_size != 0.0 {
        let total = u32::from_le_bytes(header[8..12].try_into().unwrap());
        if f64::from(total) != model_file_size || length % 4 != 0 || f64::from(length) > model_file_size - 28.0 {
            return -1.0;
        }
    }
    f64::from(length)
}
