//! Read only the registered GLB fields needed for render flags and texture slots.

use super::{glb_scene::{Root, ScenePlan}, render_visibility};
use indexmap::{IndexMap, IndexSet};
use serde::{de::IgnoredAny, Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashSet};

#[derive(Deserialize)]
struct Scene {
    #[serde(default)]
    scene: usize,
    scenes: Option<Vec<Root>>,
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
    mesh: Option<usize>,
    #[serde(default)]
    children: Vec<usize>,
}

impl Scene {
    // Match the registered scene without decoding mesh buffers or parsing the
    // entire model again. Keep GLB node indices stable for recorded operations.
    fn active_nodes(&self) -> Result<Vec<bool>, &'static str> {
        // A legacy metadata-only inventory may contain a flat node list.
        let Some(scenes) = &self.scenes else {
            return Ok(vec![true; self.nodes.len()]);
        };
        let mut active = vec![false; self.nodes.len()];
        let mut pending = scenes.get(self.scene).ok_or("GLB 场景无效")?.nodes.clone();
        while let Some(id) = pending.pop() {
            let node = self.nodes.get(id).ok_or("GLB 场景引用了无效节点")?;
            if active[id] {
                return Err("GLB 场景层级存在循环或重复节点");
            }
            active[id] = true;
            pending.extend(&node.children);
        }
        Ok(active)
    }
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
    #[serde(rename = "alphaMode")]
    alpha_mode: Option<String>,
    #[serde(rename = "normalTexture")]
    normal_texture: Option<Value>,
    #[serde(rename = "occlusionTexture")]
    occlusion_texture: Option<Value>,
    #[serde(default, rename = "emissiveFactor")]
    emissive_factor: [f64; 3],
    #[serde(rename = "emissiveTexture")]
    emissive_texture: Option<Value>,
    #[serde(default)]
    extensions: Extensions,
    #[serde(default, rename = "pbrMetallicRoughness")]
    pbr: Pbr,
}

#[derive(Default, Deserialize)]
struct Extensions {
    #[serde(default, rename = "KHR_materials_emissive_strength")]
    emission: Value,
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
    base_color_texture: Option<Value>,
    metallic_roughness_texture: Option<Value>,
}

// An absent texture is a scalar factor. A present texture defaults to UV0,
// except when KHR_texture_transform supplies its own coordinate set.
fn texture_coordinate(info: &Value) -> u64 {
    info["extensions"]["KHR_texture_transform"]["texCoord"].as_u64()
        .or_else(|| info["texCoord"].as_u64()).unwrap_or(0)
}

pub(super) fn hidden_materials(
    description: &[u8],
    defaults: &Value,
    overrides: &Value,
    included: Option<&HashSet<String>>,
) -> Result<BTreeSet<String>, &'static str> {
    let scene: Scene = serde_json::from_slice(description).map_err(|_| "GLB 场景描述无效")?;
    let plan = ScenePlan::parse(description, false)?;
    let mut hidden_nodes = HashSet::new();
    for node in plan.nodes {
        let hidden_parent = node.parent >= 0 && hidden_nodes.contains(&(node.parent as usize));
        let hidden_here = scene.nodes[node.id].name.as_deref().is_some_and(|name| {
            overrides.get(name).or_else(|| defaults.get(name)).and_then(Value::as_bool) == Some(false)
        });
        let object = &scene.nodes[node.id];
        let outside_layer = object.mesh.is_some() && included.is_some_and(|names| {
            object.name.as_ref().map_or_else(
                || !names.contains(&format!("Node {}", node.id)),
                |name| !names.contains(name),
            )
        });
        if hidden_parent || hidden_here || outside_layer {
            hidden_nodes.insert(node.id);
        }
    }
    let mut hidden = BTreeSet::new();
    let mut visible = HashSet::new();
    let mut plan_has_visible_geometry = false;
    for part in plan.primitives {
        plan_has_visible_geometry |= !hidden_nodes.contains(&part.node);
        if let Some(name) = scene.materials.get(part.material as usize).and_then(|material| material.name.as_deref()) {
            if hidden_nodes.contains(&part.node) {
                hidden.insert(name.to_owned());
            } else {
                visible.insert(name);
            }
        }
    }
    if included.is_some() && !plan_has_visible_geometry {
        return Err("所选视图层没有可见网格");
    }
    hidden.retain(|name| !visible.contains(name.as_str()));
    Ok(hidden)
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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Summary<'a> {
    source_sha256: &'a str,
    pub(crate) texture_slots: IndexMap<String, Value>,
    #[serde(skip_serializing_if = "BTreeSet::is_empty")]
    pub(crate) unused_texture_slots: BTreeSet<String>,
    visibility: render_visibility::Flags,
    object_slots: Vec<ObjectSlots>,
    pub(crate) materials: Vec<String>,
    pub(crate) transmission_materials: Vec<Option<String>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ObjectSlots {
    node_index: usize,
    name: Option<String>,
    slots: Vec<String>,
}

pub(super) fn inspect<'a>(
    description: &[u8],
    saved_flags: &[u8],
    source_sha256: &'a str,
) -> Result<Summary<'a>, &'static str> {
    let scene: Scene = serde_json::from_slice(description).map_err(|_| "GLB 场景描述无效")?;
    let flags: Value = serde_json::from_slice(saved_flags).map_err(|_| "物体渲染显隐无效")?;
    let active = scene.active_nodes()?;
    let mut object_slots = Vec::new();
    for (node_index, node) in scene.nodes.iter().enumerate() {
        if !active[node_index] { continue; }
        let Some(index) = node.mesh else { continue };
        let mesh = scene.meshes.get(index).ok_or("GLB 物体引用了无效网格")?;
        let mut slots = IndexSet::new();
        for primitive in &mesh.primitives {
            if let Some(index) = primitive.material {
                let material = scene.materials.get(index).ok_or("GLB 网格引用了无效材质")?;
                if let Some(name) = &material.name {
                    slots.insert(name.clone());
                }
            }
        }
        object_slots.push(ObjectSlots { node_index, name: node.name.clone(), slots: slots.into_iter().collect() });
    }
    let visibility = object_slots
        .iter()
        .filter_map(|object| {
            let name = object.name.clone().filter(|name| !name.is_empty())?;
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
        .map(str::to_owned)
        .collect();
    let transmission_materials: Vec<_> = scene
        .materials
        .iter()
        .filter(|material| material.extensions.transmission.is_some())
        .map(|material| material.name.clone())
        .collect();
    // Reassigning the last face leaves the old material and its editable
    // stack in the project. An unused slot differs from a mesh without UVs:
    // only the former can safely retain a dormant stack on restore.
    let mut usage = vec![None; scene.materials.len()];
    // A material fork appends mesh metadata and redirects its nodes, leaving
    // the previous mesh intact for independent readback. Never bake orphan
    // meshes. Keep references in other scenes, and the legacy mesh-only view.
    let mut referenced = vec![scene.nodes.is_empty() && scene.scenes.is_none(); scene.meshes.len()];
    for index in scene.nodes.iter().filter_map(|node| node.mesh) {
        if let Some(flag) = referenced.get_mut(index) {
            *flag = true;
        }
    }
    for part in scene.meshes.iter().zip(referenced)
        .filter(|(_, used)| *used).flat_map(|(mesh, _)| &mesh.primitives) {
        if let Some(used) = part.material.and_then(|index| usage.get_mut(index)) {
            *used = Some(used.unwrap_or(false) || part.attributes.uv.is_some());
        }
    }
    let mut unused_texture_slots = BTreeSet::new();
    if usage.contains(&None) {
        let mut seen = HashSet::new();
        for (material, used) in scene.materials.iter().zip(&usage) {
            let Some(name) = material.name.as_ref().filter(|name| !name.is_empty()) else { continue };
            if !seen.insert(name) {
                unused_texture_slots.remove(name);
            } else if used.is_none() && material.extensions.unlit.is_none() {
                unused_texture_slots.insert(name.clone());
            }
        }
    }
    let lit_names: HashSet<_> = materials.iter().map(String::as_str).collect();
    let texture_slots = scene.materials.iter().enumerate().filter_map(|(index, material)| {
        let name = material.name.as_ref()?;
        if usage[index] != Some(true) || !lit_names.contains(name.as_str()) {
            return None;
        }
        let pbr = &material.pbr;
        let factor = pbr.base_color_factor.unwrap_or([1.0; 4]);
        let mut base = json!({
            "color": color(factor),
            "roughness": pbr.roughness_factor.unwrap_or(1.0),
            "metallic": pbr.metallic_factor.unwrap_or(1.0),
        });
        if factor[3] < 1.0 && matches!(material.alpha_mode.as_deref(), Some("BLEND" | "MASK")) {
            base["alpha"] = json!(factor[3].max(0.0));
        }
        let strength = material.extensions.emission["emissiveStrength"].as_f64();
        if material.emissive_texture.is_none() {
            if let Some(rgb) = crate::glb_registration::constant_emission(material.emissive_factor, strength) {
                base["emission"] = json!(rgb);
            }
        }
        let mut slot = json!({
            "base": base,
            "textured": pbr.base_color_texture.is_some() || pbr.metallic_roughness_texture.is_some()
                || material.normal_texture.is_some() || material.occlusion_texture.is_some()
                || material.emissive_texture.is_some(),
        });
        let color = pbr.base_color_texture.as_ref().map(texture_coordinate);
        let packed = pbr.metallic_roughness_texture.as_ref().map(texture_coordinate);
        // The UV0 byte stack cannot seed HDR emission or a secondary
        // sampler. A disabled layer must reveal these original GLB inputs.
        let secondary = |info: &Option<Value>| info.as_ref().is_some_and(|v| texture_coordinate(v) != 0);
        let hdr = material.emissive_factor.iter().any(|v| *v * strength.unwrap_or(1.0) > 1.0);
        let mut retained = Vec::new();
        if secondary(&material.normal_texture) { retained.push("normal"); }
        if secondary(&material.occlusion_texture) { retained.push("ao"); }
        if secondary(&material.emissive_texture) || hdr { retained.push("emission"); }
        if color.unwrap_or(0) != 0 || packed.unwrap_or(0) != 0 || !retained.is_empty() {
            slot["secondaryUv"] = json!({ "color": color, "packed": packed });
            if !retained.is_empty() {
                slot["secondaryUv"]["retained"] = json!(retained);
            }
        }
        Some((name.clone(), slot))
    }).collect();
    Ok(Summary {
        source_sha256,
        texture_slots,
        unused_texture_slots,
        visibility,
        object_slots,
        materials,
        transmission_materials,
    })
}

#[test]
fn secondary_uv_respects_transform_overrides_and_distinguishes_constants() {
    let info = |set, override_uv| json!({
        "index":0, "texCoord":set,
        "extensions":{"KHR_texture_transform":{"texCoord":override_uv}}
    });
    let gltf = json!({
        "materials":[
            {"name":"A","pbrMetallicRoughness":{"baseColorTexture":info(0,1)}},
            {"name":"B","pbrMetallicRoughness":{"baseColorTexture":info(1,0),
                "metallicRoughnessTexture":{"index":0,"texCoord":2}}},
            {"name":"C","pbrMetallicRoughness":{"baseColorTexture":info(1,0)}}
        ],
        "meshes":[{"primitives":(0..3).map(|i| json!({
            "attributes":{"TEXCOORD_0":0},"material":i
        })).collect::<Vec<_>>()}]
    });
    let scene = inspect(&serde_json::to_vec(&gltf).unwrap(), b"{}", "").unwrap();
    assert_eq!(scene.texture_slots["A"]["secondaryUv"], json!({"color":1,"packed":null}));
    assert_eq!(scene.texture_slots["B"]["secondaryUv"], json!({"color":0,"packed":2}));
    assert!(scene.texture_slots["C"].get("secondaryUv").is_none());
}

#[test]
fn slot_alpha_respects_the_imported_blend_mode() {
    for mode in ["BLEND", "MASK", "OPAQUE"] {
        let gltf = json!({
            "materials":[{"name":"Pane","alphaMode":mode,
                          "pbrMetallicRoughness":{"baseColorFactor":[1,1,1,0.25]}}],
            "meshes":[{"primitives":[{"attributes":{"TEXCOORD_0":0},"material":0}]}]
        });
        let scene = inspect(&serde_json::to_vec(&gltf).unwrap(), b"{}", "").unwrap();
        let alpha = scene.texture_slots["Pane"]["base"]["alpha"].as_f64();
        assert_eq!(alpha, (mode != "OPAQUE").then_some(0.25));
    }
}

#[test]
fn primary_and_secondary_slots_encode_constant_emission_only_once() {
    for (strength, textured, expected) in [
        (2.0, false, Some("#bc5900")),
        (2.0, true, None),
        (8.0, false, None),
        (8.0, true, None),
        (0.0, false, None),
    ] {
        let mut material = json!({
            "name":"Lamp","emissiveFactor":[0.25,0.05,0],
            "extensions":{"KHR_materials_emissive_strength":{"emissiveStrength":strength}},
        });
        if textured { material["emissiveTexture"] = json!({"index":0}); }
        let raw = serde_json::from_str(&material.to_string()).unwrap();
        let (primary, _) = crate::glb_registration::material_base(&raw).unwrap();
        assert_eq!(json!(primary)["emission"].as_str(), expected);
        let gltf = json!({
            "materials":[material],
            "meshes":[{"primitives":[{"attributes":{"TEXCOORD_0":0},"material":0}]}]
        });
        let slots = inspect(&serde_json::to_vec(&gltf).unwrap(), b"{}", "").unwrap().texture_slots;
        assert_eq!(slots["Lamp"]["base"]["emission"].as_str(), expected);
        assert_eq!(slots["Lamp"]["secondaryUv"]["retained"] == json!(["emission"]), strength > 4.0);
    }
}

#[test]
fn unused_slots_exclude_ambiguous_unlit_and_unmapped_materials() {
    let gltf = json!({
        "materials":[{"name":"Assigned"},{"name":"No UV"},{"name":"Spare"},
            {"name":"Unlit","extensions":{"KHR_materials_unlit":{}}},
            {"name":"Duplicate"},{"name":"Duplicate"},{"name":""},{}],
        "meshes":[{"primitives":[
            {"attributes":{"TEXCOORD_0":0},"material":0},
            {"attributes":{},"material":0},{"attributes":{},"material":1}
        ]}]
    });
    let scene = inspect(&serde_json::to_vec(&gltf).unwrap(), b"{}", "").unwrap();
    assert_eq!(scene.texture_slots.keys().collect::<Vec<_>>(), ["Assigned"]);
    assert_eq!(scene.unused_texture_slots, BTreeSet::from(["Spare".to_owned()]));
}

#[test]
fn detached_mesh_metadata_cannot_make_a_slot_paintable() {
    let gltf = json!({
        "scene":0,"scenes":[{"nodes":[0]},{"nodes":[1]}],
        "nodes":[{"mesh":0},{"mesh":1}],
        "materials":[{"name":"In use"},{"name":"Other scene"},{"name":"Detached"},{"name":"No UV"}],
        "meshes":[
            {"primitives":[{"attributes":{"TEXCOORD_0":0},"material":0},{"attributes":{},"material":3}]},
            {"primitives":[{"attributes":{"TEXCOORD_0":0},"material":1}]},
            {"primitives":[{"attributes":{"TEXCOORD_0":0},"material":2},{"attributes":{"TEXCOORD_0":0},"material":3}]}
        ]
    });
    let scene = inspect(&serde_json::to_vec(&gltf).unwrap(), b"{}", "").unwrap();
    assert_eq!(scene.texture_slots.keys().collect::<Vec<_>>(), ["In use", "Other scene"]);
    assert_eq!(scene.unused_texture_slots, BTreeSet::from(["Detached".to_owned()]));
}
