//! Register an editable GLB while retaining its original geometry and UVs.

use crate::document_png::encode;
use crate::glb_history::Retention;
use crate::glb_texture_maps::registration_maps;
use crate::glb_topology::write_model_topology;
use crate::mesh_vectors::{cross, difference, dot, unit, Point};
use crate::model_transform::{compose, replay_steps, Matrix, Step};
use crate::registered_glb::{with_registered_geometry, with_registration_source, RegisteredGlb, RegistrationSource};
use crate::registration_surface::{accepts_uv, drawable_uv, normal_basis, paint_uv, transform};
use indexmap::IndexMap;
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, value::{to_raw_value, RawValue}};
use crate::render_png::png_size_matches;
use crate::file_hash::{digest_hex, sha256_reader};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
pub(crate) type Object = IndexMap<String, Box<RawValue>>;
pub(crate) const NAME_CHARS: usize = 220;
const LAYOUT_CHANGED: &str = "物体层级、网格或材质槽已改变。请从同一源稿导出并保持原有名称和顺序";
const EDIT_TARGET: &str = "GLB 建模命令或目标索引无效";

#[derive(Deserialize)]
pub(crate) struct MaterialFork {
    pub(crate) source: String,
    name: String,
    nodes: HashSet<String>,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Config {
    pub(crate) input: PathBuf,
    pub(crate) out: PathBuf,
    material: Option<Selection>,
    #[serde(default)]
    pub(crate) material_forks: Vec<MaterialFork>,
    pub(crate) previous_model: Option<PathBuf>,
    #[serde(skip)]
    pub(crate) authored_topology: bool,
    #[serde(skip)]
    pub(crate) reproject: bool,
    pub(crate) retention: Option<Retention>,
    pub(crate) target_material: Option<String>,
    #[serde(skip)]
    pub(crate) target_tiles: HashSet<u16>,
    #[serde(skip)]
    pub(crate) primary_channels: Vec<String>,
    #[serde(skip)]
    pub(crate) unused_texture_sets: std::collections::BTreeSet<String>,
    texture_import: Option<TextureImport>,
    #[serde(skip)]
    repeat_uv: bool,
    #[serde(default)]
    pub(crate) position_replay: Vec<Step>,
    #[serde(default)]
    pub(crate) marked_materials: Vec<String>,
    #[serde(default)]
    pub(crate) transmission_materials: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TextureImport {
    pub(crate) out: PathBuf,
    pub(crate) layer_id: String,
}

#[derive(Serialize)]
pub struct ImportedPaint {
    assets: IndexMap<String, ImportedImage>,
    layer: serde_json::Value,
}

#[derive(Serialize)]
struct ImportedImage {
    id: String,
    sha256: String,
    file: String,
    name: String,
    width: u32,
    height: u32,
}

#[derive(Deserialize)]
#[serde(untagged)]
pub(crate) enum Selection {
    Index(usize),
    Default(String),
    Named { name: String },
}

pub(crate) fn field<T: DeserializeOwned>(object: &Object, name: &str) -> Result<Option<T>> {
    Ok(object.get(name).map(|raw| serde_json::from_str(raw.get())).transpose()?)
}

pub(crate) fn set(object: &mut Object, name: &str, value: impl Serialize) -> Result<()> {
    object.insert(name.to_owned(), to_raw_value(&value)?);
    Ok(())
}

pub(crate) fn names(items: &mut [Object], prefix: &str, material: bool) -> Result<Vec<String>> {
    // Names are never freed during registration. Remember the first untried
    // suffix for each label, including generated ones that later occur verbatim.
    let mut used = HashMap::with_capacity(items.len());
    let mut names = Vec::with_capacity(items.len());
    for (i, item) in items.iter_mut().enumerate() {
        let value = field::<String>(item, "name").ok().flatten().unwrap_or_default();
        let stripped: String = value.chars().filter(|&c| c >= ' ' && c != '\x7f').collect();
        let base: String = stripped.trim().chars().take(NAME_CHARS).collect();
        let base = if base.is_empty() || matches!(base.as_str(), "constructor" | "prototype" | "__proto__") {
            format!("{prefix} {}", i + 1)
        } else { base };
        let candidate = if let Some(&start) = used.get(&base) {
            let mut suffix: usize = start;
            loop {
                let name = format!("{base} ({suffix})");
                suffix += 1;
                if !used.contains_key(&name) {
                    used.insert(base, suffix);
                    break name;
                }
            }
        } else { base };
        used.insert(candidate.clone(), 2);
        set(item, "name", &candidate)?;
        if material {
            let mut extras: Object = field(item, "extras")?.unwrap_or_default();
            set(&mut extras, "sourceMaterial", &candidate)?;
            set(item, "extras", extras)?;
        }
        names.push(candidate);
    }
    Ok(names)
}

#[cfg(test)]
#[test]
fn repeated_names_skip_occupied_suffixes_and_preserve_source_materials() {
    let mut items: Vec<Object> = ["架", "架 (2)", " 架 ", "架 (2)", "架 (5)", "架", "架", "架 (3)"]
        .iter().map(|name| serde_json::from_value(json!({"name":name})).unwrap()).collect();
    let labels = names(&mut items, "材质", true).unwrap();
    assert_eq!(labels, ["架", "架 (2)", "架 (3)", "架 (2) (2)", "架 (5)", "架 (4)", "架 (6)", "架 (3) (2)"]);
    for (item, label) in items.iter().zip(labels) {
        let extras: Object = field(item, "extras").unwrap().unwrap();
        assert_eq!(field::<String>(&extras, "sourceMaterial").unwrap(), Some(label));
    }
}

struct SceneMetadata {
    document: Object,
    materials: Vec<Object>,
    names: Vec<String>,
    node_names: Vec<String>,
    requested_slots: Vec<isize>,
}

impl SceneMetadata {
    fn prepare(model: &RegisteredGlb<'_>, selection: Option<&Selection>) -> Result<Self> {
        let mut document: Object = serde_json::from_slice(model.metadata)?;
        let mut nodes: Vec<Object> = field(&document, "nodes")?.ok_or("GLB 场景结构无效")?;
        let node_names = names(&mut nodes, "物体", false)?;
        set(&mut document, "nodes", nodes)?;
        let mut materials: Vec<Object> = field(&document, "materials")?.unwrap_or_default();
        // Match before fallback insertion, trimming, truncation and uniquifying.
        // A synthetic "Paint (2)" is never evidence of a matching source name.
        let mut requested_slots = Vec::new();
        if let Some(Selection::Named { name }) = selection {
            for (index, item) in materials.iter().enumerate() {
                if field::<String>(item, "name").ok().flatten().as_ref() == Some(name) {
                    requested_slots.push(index as isize);
                }
            }
        }
        if model.plan.fallback >= 0 {
            materials.push(Object::new());
            let mut meshes: Vec<Object> = field(&document, "meshes")?.ok_or("GLB 场景结构无效")?;
            for mesh in &mut meshes {
                let mut primitives: Vec<Object> = field(mesh, "primitives")?.ok_or("GLB 场景结构无效")?;
                for primitive in &mut primitives {
                    if !primitive.contains_key("material") {
                        set(primitive, "material", model.plan.fallback)?;
                    }
                }
                set(mesh, "primitives", primitives)?;
            }
            set(&mut document, "meshes", meshes)?;
        }
        let names = names(&mut materials, "材质", true)?;
        set(&mut document, "materials", &materials)?;
        Ok(Self { document, materials, names, node_names, requested_slots })
    }

    fn label(&self, index: isize) -> &str {
        self.names.get(index as usize).map_or("(none)", String::as_str)
    }

    fn node_name(&self, index: usize) -> &str { &self.node_names[index] }
}

pub(crate) struct Hierarchy {
    locals: Vec<Matrix>,
    parents: Vec<isize>,
    ids: Vec<usize>,
    pub(crate) rows: HashMap<usize, usize>,
}

impl Hierarchy {
    pub(crate) fn from_model(model: &RegisteredGlb<'_>) -> Self {
        let nodes = &model.plan.nodes;
        let rows: HashMap<_, _> = nodes.iter().enumerate().map(|(row, node)| (node.id, row)).collect();
        let parents = nodes.iter().map(|node| rows.get(&(node.parent as usize)).map_or(-1, |&row| row as isize)).collect();
        Self { locals: nodes.iter().map(|node| node.local).collect(), parents,
            ids: nodes.iter().map(|node| node.id).collect(), rows }
    }

    pub(crate) fn worlds(&self) -> Result<Vec<Matrix>> {
        let mut worlds = vec![[[0.; 4]; 4]; self.locals.len()];
        if !compose(&self.locals, &self.parents, &mut worlds) { return Err("GLB 物体层级顺序无效".into()); }
        Ok(worlds)
    }

    pub(crate) fn local(&self, id: usize) -> Matrix { self.locals[self.rows[&id]] }
}

struct Summary {
    uv: String,
    eligible: Vec<isize>,
    outside: HashSet<isize>,
    vertex_count: usize,
    minimum: Point,
    maximum: Point,
}

// During an update, the primary stack may no longer touch 1001. Only
// accept this fallback when every drawable triangle fits entirely inside
// a configured page. This is not permission to repeat arbitrary UVs.
fn registered_page(uv: [[f64; 2]; 3], tiles: &HashSet<u16>) -> bool {
    crate::registration_surface::paint_page(uv).is_some_and(|page| tiles.contains(&page))
}

fn summarize(model: &RegisteredGlb<'_>, metadata: &[u8], mut target: Option<isize>, tiles: &HashSet<u16>) -> Result<Summary> {
    let hierarchy = Hierarchy::from_model(model);
    let worlds = hierarchy.worlds()?;
    let mut digest = Sha256::new();
    let repeat = crate::glb_texture_maps::repeat_axes(metadata)?;
    let mut eligible = Vec::new();
    let mut outside = HashSet::new();
    let mut known = HashSet::new();
    let mut vertex_count = 0;
    let (mut minimum, mut maximum) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    for binding in &model.plan.primitives {
        let part = model.primitive(binding)?;
        part.hash_uv(binding.node, &mut digest);
        vertex_count += part.positions.shape.count;
        let world = &worlds[hierarchy.rows[&binding.node]];
        let world = [world[0], world[1], world[2]];
        if part.normals.is_some() && normal_basis(&world).is_none() {
            return Err("GLB 物体变换无法用于法线计算".into());
        }
        let mut usable = known.contains(&binding.material);
        let mut order = part.vertex_order();
        while let (Some(a), Some(b), Some(c)) = (order.next(), order.next(), order.next()) {
            let ids = [a, b, c];
            let [a, b, c] = ids.map(|i| transform(part.positions.vector::<3>(i), &world));
            for point in [a, b, c] {
                for i in 0..3 {
                    if !point[i].is_finite() { return Err("GLB 物体变换包含无效数值".into()); }
                    minimum[i] = minimum[i].min(point[i]);
                    maximum[i] = maximum[i].max(point[i]);
                }
            }
            if !usable {
                if let Some(uv) = &part.uv {
                    let uv = ids.map(|i| paint_uv(uv.vector::<2>(i)));
                    let axes = repeat.get(binding.material as usize).copied().unwrap_or_default();
                    if drawable_uv(unit(cross(difference(b, a), difference(c, a))), uv) {
                        usable = accepts_uv(uv, axes);
                        if !usable {
                            outside.insert(binding.material);
                            if target == Some(binding.material) && !registered_page(uv, tiles) {
                                target = None;
                            }
                        }
                    }
                }
            }
        }
        if usable && known.insert(binding.material) { eligible.push(binding.material); }
    }
    if let Some(slot) = target {
        if !known.contains(&slot) && outside.contains(&slot) { eligible.push(slot); }
    }
    if model.plan.primitives.is_empty() {
        minimum = [-0.5; 3];
        maximum = [0.5; 3];
    }
    Ok(Summary { uv: digest_hex(digest.finalize()), eligible, outside, vertex_count, minimum, maximum })
}

pub(crate) struct Replay {
    pub(crate) hierarchy: Hierarchy,
    node_rows: Vec<usize>,
    pub(crate) vertices: Vec<Vec<Point>>,
    pub(crate) changed: Vec<bool>,
}

impl Replay {
    pub(crate) fn new(model: &RegisteredGlb<'_>) -> Result<Self> {
        let hierarchy = Hierarchy::from_model(model);
        let mut node_rows = Vec::with_capacity(model.plan.primitives.len());
        let mut vertices = Vec::with_capacity(model.plan.primitives.len());
        for binding in &model.plan.primitives {
            let rows = model.primitive(binding)?.positions;
            node_rows.push(hierarchy.rows[&binding.node]);
            vertices.push((0..rows.shape.count).map(|i| rows.vector::<3>(i)).collect());
        }
        let changed = vec![false; vertices.len()];
        Ok(Self { hierarchy, node_rows, vertices, changed })
    }

    pub(crate) fn apply(&mut self, steps: impl IntoIterator<Item = Step>) -> Result<()> {
        let hierarchy = &mut self.hierarchy;
        replay_steps(steps, &mut hierarchy.locals, &hierarchy.parents, &hierarchy.ids,
            &self.node_rows, &mut self.vertices, &mut self.changed)
            .map_err(|status| if status == 2 { "GLB 建模变换无法求解" } else { EDIT_TARGET })?;
        Ok(())
    }
}

// The primary slot may carry an unlit color texture. Only guard a switch
// from a lit surface when it would discard authored lighting inputs.
fn check_primary_shading(config: &Config, old: &Object, metadata: &SceneMetadata) -> Result<()> {
    let Some(name) = config.target_material.as_ref() else { return Ok(()); };
    if config.primary_channels.is_empty() || field::<String>(old, "name")?.as_ref() != Some(name) {
        return Ok(());
    }
    let Some(index) = metadata.names.iter().position(|label| label == name) else { return Ok(()); };
    let unlit = |slot: &Object| -> Result<bool> {
        Ok(field::<Object>(slot, "extensions")?
            .is_some_and(|ext| ext.contains_key("KHR_materials_unlit")))
    };
    if !unlit(&metadata.materials[index])? || unlit(old)? { return Ok(()); }
    let channels: Vec<_> = [
        ("metallic", "金属度"), ("roughness", "粗糙度"), ("normal", "法线"),
        ("height", "高度"), ("emission", "自发光"), ("ao", "环境遮蔽"), ("transmission", "透射"),
    ].into_iter().filter_map(|(key, label)| {
        config.primary_channels.iter().any(|k| k == key).then_some(label)
    }).collect();
    if !channels.is_empty() {
        return Err(format!("主材质「{}」改为无光照后，{}将不再生效。请关闭无光照后重新导出 GLB",
            display_label(name), channels.join("、")).into());
    }
    Ok(())
}

// Standalone GLB exports from other DCCs have no record of the user's
// repeat-UV choice. Match it by normalized material name, never by index.
// An explicit opt-out or a source image with its own sampler takes priority.
fn prepare_metadata(
    config: &Config, model: &RegisteredGlb<'_>, metadata: &mut SceneMetadata, previous: Option<&RegisteredGlb<'_>>,
) -> Result<(Vec<u8>, Summary)> {
    let original = previous.filter(|_| !config.authored_topology)
        .map(|old| serde_json::from_slice::<Object>(old.metadata)).transpose()?;
    let mut repeating = HashSet::new();
    if let Some(doc) = &original {
        for slot in field::<Vec<Object>>(doc, "materials")?.unwrap_or_default() {
            check_primary_shading(config, &slot, metadata)?;
            if let Some(extras) = field::<Object>(&slot, "extras")? {
                if field::<serde_json::Value>(&extras, "arachneRepeatUV")? == Some(json!(true)) {
                    if let Some(name) = field::<String>(&slot, "name")? { repeating.insert(name); }
                }
            }
        }
    }
    if config.repeat_uv || !repeating.is_empty() {
        for (name, slot) in metadata.names.iter().zip(&mut metadata.materials) {
            if !config.repeat_uv && !repeating.contains(name) { continue; }
            let pbr: Object = field(slot, "pbrMetallicRoughness")?.unwrap_or_default();
            if pbr.contains_key("baseColorTexture") { continue; }
            let mut extras: Object = field(slot, "extras")?.unwrap_or_default();
            if !config.repeat_uv && extras.contains_key("arachneRepeatUV") { continue; }
            set(&mut extras, "arachneRepeatUV", true)?;
            set(slot, "extras", extras)?;
        }
        set(&mut metadata.document, "materials", &metadata.materials)?;
    }
    let normalized = serde_json::to_vec(&metadata.document)?;
    let target = config.target_material.as_ref().filter(|_| !config.target_tiles.is_empty())
        .and_then(|label| metadata.names.iter().position(|n| n == label)).map(|i| i as isize);
    let summary = summarize(model, &normalized, target, &config.target_tiles)?;
    if let (Some(previous), Some(doc)) = (previous, original) {
        verify_layout(config, previous, model, metadata, &summary.uv, &doc)?;
    }
    if previous.is_some() { verify_materials(config, metadata)?; }
    Ok((normalized, summary))
}

fn verify_materials(config: &Config, metadata: &SceneMetadata) -> Result<()> {
    for (name, material) in metadata.names.iter().zip(&metadata.materials) {
        if config.transmission_materials.contains(name)
            && !field::<Object>(material, "extensions")?.unwrap_or_default().contains_key("KHR_materials_transmission")
        {
            return Err(format!("「{name}」已调整透射，请保留源材质的透射通道或先恢复材质参数").into());
        }
        if config.marked_materials.contains(name)
            && field::<Object>(material, "pbrMetallicRoughness")?.unwrap_or_default().contains_key("baseColorTexture")
        {
            return Err(format!("「{name}」已使用附属材质标记，请保留纯色底材或先移除标记").into());
        }
    }
    Ok(())
}

// Keep both names visible in the short registration error receipt, even for
// long imported identifiers. Do not let a model name split the error line.
pub(crate) fn display_label(name: &str) -> String {
    let mut chars = name.chars().filter(|c| !c.is_control() && !matches!(*c, '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}'));
    let mut label: String = chars.by_ref().take(48).collect();
    if chars.next().is_some() { label.push('…'); }
    label
}

fn verify_layout(
    config: &Config, previous: &RegisteredGlb<'_>, model: &RegisteredGlb<'_>, metadata: &SceneMetadata, uv: &str, old_doc: &Object,
) -> Result<()> {
    let names: Vec<Object> = field(old_doc, "nodes")?.ok_or(LAYOUT_CHANGED)?;
    if !config.reproject && crate::model_update::reorder::blender(&metadata.document) {
        crate::model_update::reorder::check_parents(previous, model, &names, &metadata.document)?;
    }
    if previous.plan.nodes.len() != model.plan.nodes.len()
        || previous.plan.primitives.len() != model.plan.primitives.len()
    {
        return Err(LAYOUT_CHANGED.into());
    }
    for (old, new) in previous.plan.nodes.iter().zip(&model.plan.nodes) {
        let old_name = field::<String>(&names[old.id], "name")?.filter(|name| !name.is_empty())
            .unwrap_or_else(|| format!("Node {}", old.id));
        if (old.id, old.parent) != (new.id, new.parent) {
            return Err(LAYOUT_CHANGED.into());
        }
        if old_name != metadata.node_name(new.id) {
            if !config.reproject && metadata.node_names.contains(&old_name) && crate::model_update::reorder::blender(&metadata.document) {
                return Err("物体顺序已改变。请先预检 Blender 回传模型".into());
            }
            return Err(format!("物体 #{} 为「{}」，应为「{}」。请恢复原物体名称和顺序后再更新",
                new.id, display_label(metadata.node_name(new.id)), display_label(&old_name)).into());
        }
    }
    let forks: HashSet<_> = config.material_forks.iter().flat_map(|fork| {
        fork.nodes.iter().map(move |node| (fork.source.as_str(), fork.name.as_str(), node.as_str()))
    }).collect();
    for (old, new) in previous.plan.primitives.iter().zip(&model.plan.primitives) {
        let original = previous.material_label(old.material);
        let assigned = metadata.label(new.material);
        let derived = !forks.is_empty() && forks.contains(&(original, assigned, metadata.node_name(new.node)));
        if (old.node, old.primitive) != (new.node, new.primitive) || !derived && old.mesh != new.mesh {
            return Err(LAYOUT_CHANGED.into());
        }
        if !derived && original != assigned {
            let at = format!("{} 图元 #{}", display_label(metadata.node_name(new.node)), new.primitive);
            if !metadata.names.iter().any(|name| name == original) {
                return Err(format!("缺少原材质「{}」。{at} 当前使用「{}」，请恢复原材质名后再更新",
                    display_label(original), display_label(assigned)).into());
            }
            if !config.reproject && crate::model_update::reorder::blender(&metadata.document)
                && model.plan.primitives.iter().any(|p|p.node==new.node && metadata.label(p.material)==original) {
                return Err("材质槽顺序已改变。请先预检 Blender 回传模型".into());
            }
            return Err(format!("{at} 当前使用「{}」，请重新指定原材质「{}」后再更新",
                display_label(assigned), display_label(original)).into());
        }
    }
    // Material mismatches cannot be repaired by a topology retry. Diagnose
    // them before suggesting reprojection for a vertex-count change.
    if !config.reproject {
        for (old, new) in previous.plan.primitives.iter().zip(&model.plan.primitives) {
            if previous.primitive(old)?.positions.shape.count != model.primitive(new)?.positions.shape.count {
                return Err(LAYOUT_CHANGED.into());
            }
        }
    }
    if !config.reproject && previous.uv_digest()? != uv {
        return Err("三角形索引或原 UV 已改变。请保留拓扑与 UV 后再更新，或另建工程".into());
    }
    if !config.position_replay.is_empty() {
        let (mut a, mut b) = (Replay::new(previous)?, Replay::new(model)?);
        for step in &config.position_replay {
            if step.kind.as_deref() == Some("vertexPositions") {
                for target in &step.targets {
                    let mesh = target.mesh.ok_or(EDIT_TARGET)?;
                    let (old, new) = (a.vertices.get(mesh).ok_or(EDIT_TARGET)?, b.vertices.get(mesh).ok_or(EDIT_TARGET)?);
                    for &id in target.vertices.as_ref().ok_or(EDIT_TARGET)? {
                        if old.get(id).ok_or(EDIT_TARGET)? != new.get(id).ok_or(EDIT_TARGET)? {
                            let name = metadata.node_name(model.plan.primitives[mesh].node);
                            return Err(format!("源稿与工作台同时修改了「{name}」的同一组顶点，请先协调两处顶点修改").into());
                        }
                    }
                }
            }
            a.apply([step.clone()])?;
            b.apply([step.clone()])?;
        }
    }
    Ok(())
}

fn choose_material(config: &Config, metadata: &SceneMetadata, summary: &Summary, model: &RegisteredGlb<'_>) -> Result<isize> {
    let fallback = model.plan.fallback;
    // Keep a detached paint stack on its original material. Never transfer
    // strokes to the next object just because the last user was removed.
    if config.authored_topology {
        if let Some(i) = metadata.names.iter().position(|n| Some(n) == config.target_material.as_ref()) {
            if model.detached_material(&metadata.names[i]) {
                return Ok(i as isize);
            }
            let slot = i as isize;
            if summary.outside.contains(&slot) && !summary.eligible.contains(&slot) {
                return Err("原涂装材质已无有效 UV 面。移出 1001 前，请在纹理集添加目标 UDIM 瓦片，并确保每个面都落在已配置的瓦片内".into());
            }
        }
    }
    let outside_error = "UV 超出 0–1。无底色贴图的重复纹理可启用「超界 UV 平铺」或 --repeat-uv。已有贴图请检查采样器，UDIM 请勿平铺";
    if summary.eligible.is_empty() {
        return Err(if summary.outside.is_empty() {
            "未找到可绘制的 UV，请检查 TEXCOORD_0 是否缺失或已退化"
        } else { outside_error }.into());
    }
    if config.previous_model.is_some() {
        return summary.eligible.iter().copied().find(|&i| Some(metadata.label(i)) == config.target_material.as_deref())
            .ok_or_else(|| "原涂装材质已无有效 UV 面，不能更新工程模型".into());
    }
    let selected = match &config.material {
        None => return Ok(summary.eligible[0]),
        Some(Selection::Index(i)) if *i < metadata.materials.len() => *i as isize,
        Some(Selection::Default(label)) if label == "default" && fallback >= 0 => fallback,
        Some(Selection::Named { name }) => match metadata.requested_slots.as_slice() {
            [index] => *index,
            [] => return Err(format!("未找到原名为「{}」的材质，请检查名称或用 --material 指定从 0 起的编号", display_label(name)).into()),
            slots => {
                let eligible = summary.eligible.iter().copied().collect::<HashSet<_>>();
                let choices: Vec<_> = slots.iter().filter(|slot| eligible.contains(slot)).take(8)
                    .map(ToString::to_string).collect();
                let hint = if choices.is_empty() {
                    "这些槽都没有可绘制的 UV，请先检查模型".to_string()
                } else {
                    format!("请用 --material 指定可绘制槽的编号（{}）", choices.join("、"))
                };
                return Err(format!("材质「{}」对应 {} 个同名槽，{hint}", display_label(name), slots.len()).into());
            }
        },
        _ => return Err("所选 GLB 材质不存在".into()),
    };
    if summary.eligible.contains(&selected) { Ok(selected) }
    else if summary.outside.contains(&selected) { Err(outside_error.into()) }
    else { Err("所选材质没有有效 TEXCOORD_0 或 UV 超出 0–1".into()) }
}

#[derive(Serialize)]
pub(crate) struct Base {
    color: String,
    pub(crate) metallic: f64,
    pub(crate) roughness: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    alpha: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    emission: Option<String>,
}

fn base_material(metadata: &SceneMetadata, index: isize) -> Result<(Base, [u8; 3])> {
    let empty = Object::new();
    material_base(metadata.materials.get(index as usize).unwrap_or(&empty))
}

fn encoded_color([r, g, b]: [f64; 3]) -> (String, [u8; 3]) {
    let rgb = [r, g, b].map(|v| {
        let encoded = if v <= 0.0031308 { v * 12.92 } else { 1.055 * v.powf(1.0 / 2.4) - 0.055 };
        (encoded * 255.0).round_ties_even() as u8
    });
    let color = format!("#{:02x}{:02x}{:02x}", rgb[0], rgb[1], rgb[2]);
    (color, rgb)
}

// The editable emission channel stores sRGB bytes. Keep HDR on the source
// material and let texture extraction handle factors for textured emission.
pub(crate) fn constant_emission(factor: [f64; 3], strength: Option<f64>) -> Option<String> {
    let rgb = factor.map(|v| v * strength.unwrap_or(1.0));
    (rgb.iter().all(|v| (0.0..=1.0).contains(v)) && rgb.iter().any(|&v| v > 0.0))
        .then(|| encoded_color(rgb).0)
}

pub(crate) fn material_base(material: &Object) -> Result<(Base, [u8; 3])> {
    let pbr: Object = field(material, "pbrMetallicRoughness")?.unwrap_or_default();
    let values: [f64; 4] = field(&pbr, "baseColorFactor")?.unwrap_or([1.; 4]);
    let [r, g, b, a] = values.map(|value| value.clamp(0.0, 1.0));
    let (color, rgb) = encoded_color([r, g, b]);
    let emission = if !material.contains_key("emissiveTexture") {
        let factor = field(material, "emissiveFactor")?.unwrap_or_default();
        let extensions: serde_json::Value = field(material, "extensions")?.unwrap_or_default();
        let strength = extensions["KHR_materials_emissive_strength"]["emissiveStrength"].as_f64();
        constant_emission(factor, strength)
    } else { None };
    let metallic = field(&pbr, "metallicFactor")?.unwrap_or(1.0);
    let roughness = field(&pbr, "roughnessFactor")?.unwrap_or(1.0);
    if ![metallic, roughness].iter().all(|v| (0.0..=1.0).contains(v)) {
        return Err("GLB 基础材质参数无效".into());
    }
    let mode: Option<String> = field(material, "alphaMode")?;
    Ok((Base { color, metallic, roughness, emission, alpha: (a < 1.0 && mode.is_some_and(|v| v != "OPAQUE")).then_some(a) }, rgb))
}

fn write_json(path: &Path, value: impl Serialize) -> Result<()> {
    serde_json::to_writer(File::create(path)?, &value)?;
    Ok(())
}

pub(crate) fn import_paint(
    out: &Path,
    layer_id: &str,
    channels: &[&str],
    base: impl Serialize,
    material: Option<&str>,
) -> Result<ImportedPaint> {
    let mut maps = IndexMap::new();
    let mut assets = IndexMap::new();
    let mut enabled = IndexMap::from([("color", false), ("metallic", false), ("roughness", false)]);
    for &channel in channels {
        let label = crate::material_channels::channel(channel)
            .ok_or("源贴图通道无效")?
            .label;
        let source = out.join(format!("{channel}.png"));
        let mut input = BufReader::new(File::open(&source)?);
        if input.get_ref().metadata()?.len() > 64 * 1024 * 1024 {
            return Err("源贴图转换后超过 64 MiB".into());
        }
        let mut header = [0; 24];
        input.read_exact(&mut header)?;
        let width = u32::from_be_bytes(header[16..20].try_into()?);
        let height = u32::from_be_bytes(header[20..24].try_into()?);
        if width == 0 || height == 0 || !png_size_matches(&header, [width, height]) {
            return Err("源贴图 PNG 尺寸无效".into());
        }
        let id = sha256_reader(header.as_slice().chain(input))?;
        maps.insert(channel, id.clone());
        enabled.insert(channel, true);
        if !assets.contains_key(&id) {
            let file = format!("paint-{id}.png");
            fs::rename(source, out.join(&file))?;
            let name = if let Some(material) = material {
                let mut used = 0;
                format!("{material} · {label}").trim().chars().take_while(|c| {
                    used += c.len_utf16();
                    used <= 100
                }).collect()
            } else {
                format!("源材质_{label}.png")
            };
            assets.insert(id.clone(), ImportedImage {
                id: id.clone(), sha256: id, file, name, width, height,
            });
        }
    }
    Ok(ImportedPaint {
        assets,
        layer: json!({
            "id":layer_id,"kind":"fill","name":"源材质贴图","visible":true,"opacity":1,
            "blend":"normal","channels":enabled,"values":base,"maps":maps,
            "x":0.5,"y":0.5,"scale":1,"rotation":0,"mask":null
        }),
    })
}

pub fn register_glb(config_file: &Path) -> Result<Option<ImportedPaint>> {
    let config: Config = serde_json::from_reader(BufReader::new(File::open(config_file)?))?;
    Ok(register(config)?.paint)
}

pub(crate) fn register_demo_glb(input: &Path, out: &Path) -> Result<()> {
    register(Config { input: input.to_owned(), out: out.to_owned(), ..Config::default() })?;
    Ok(())
}

pub(crate) fn register_import(
    input: PathBuf,
    out: PathBuf,
    material: Option<Selection>,
    texture_import: Option<TextureImport>,
    repeat_uv: bool,
) -> Result<Option<ImportedPaint>> {
    Ok(register(Config { input, out, material, texture_import, repeat_uv, ..Config::default() })?.paint)
}

pub(crate) struct Registration {
    pub(crate) metadata: Vec<u8>,
    pub(crate) sha: String,
    paint: Option<ImportedPaint>,
}

pub(crate) fn register(config: Config) -> Result<Registration> {
    let path = config.input.clone();
    with_registration_source(&path, |input| register_source(config, input))
}

fn register_source(config: Config, mut input: RegistrationSource<'_>) -> Result<Registration> {
    let model = &input.model;
    if !config.unused_texture_sets.is_empty() {
        // Registration assigns missing names and suffixes duplicate ones.
        // Neither is evidence that an unassigned stack still has its slot.
        let raw = crate::render_scene_info::inspect(model.metadata, b"{}", "")?;
        if let Some(name) = config.unused_texture_sets.difference(&raw.unused_texture_slots).next() {
            return Err(format!(
                "请为未指派的材质「{}」保留唯一同名的空槽，或先在原工程重新指定材质再换模",
                display_label(name)
            ).into());
        }
    }
    let mut metadata = SceneMetadata::prepare(model, config.material.as_ref())?;
    let (normalized, summary) = if let Some(path) = &config.previous_model {
        // Paint reprojection already checks the full source digest. Direct
        // source updates do not otherwise read unreferenced projection files.
        let verify = config.retention.as_ref().filter(|_| !config.reproject && !config.authored_topology)
            .and_then(|retention| retention.direct_verification());
        with_registered_geometry(path, verify, |old| prepare_metadata(&config, model, &mut metadata, Some(old)))?
    } else {
        prepare_metadata(&config, model, &mut metadata, None)?
    };
    let selected = choose_material(&config, &metadata, &summary, model)?;
    let (base, rgb) = base_material(&metadata, selected)?;
    let output = config.out.join("model.glb");
    let (sha, input_sha) = input.write_normalized(&output, &normalized)?;
    let model = &input.model;
    write_model_topology(model, &sha, &config.out.join("topology.json"))?;
    let mut definition = json!({
        "source_sha256":sha, "input_sha256":input_sha,
        "uv_before":summary.uv, "uv_after":summary.uv, "uv_unchanged":true,
        "mesh_count":model.plan.primitives.len(), "vertex_count":summary.vertex_count,
        "material":metadata.label(selected), "base":base
    });
    if let Some(slot) = metadata.materials.get(selected as usize) {
        if let Some(extras) = field::<serde_json::Value>(slot, "extras")? {
            if extras["arachneGeneratedUV"] == true { definition["generatedUV"] = json!(true); }
        }
    }
    if let Some(retention) = &config.retention {
        let previous = config.previous_model.as_deref().ok_or("历史投影模型清单无效")?;
        let history = retention.stage(previous, &config.out, &sha, &input_sha)?;
        if !history.is_empty() {
            definition["history"] = serde_json::to_value(history)?;
        }
    }
    let base_image = config.out.join("base.png");
    // A UV0 colour texture writes the complete registration base below.
    let mut flat_base = config.previous_model.is_none();
    let paint = if let Some(textures) = &config.texture_import {
        let channels = registration_maps(&normalized, &mut input.binary, selected, &textures.out, &base_image)?;
        if channels.is_empty() {
            None
        } else {
            flat_base &= !channels.contains(&"color");
            definition["importedMaps"] = json!(channels);
            let imported = import_paint(&textures.out, &textures.layer_id, &channels, &base, None)?;
            // A seed layer is editable. Preserve a small reference to its
            // original maps and transforms so export can avoid rasterizing
            // an untouched GLB slot into a square intermediate.
            definition["importedLayer"] = imported.layer.clone();
            Some(imported)
        }
    } else {
        None
    };
    if flat_base {
        let mut info = png::Info::with_size(4096, 4096);
        info.color_type = png::ColorType::Rgb;
        let row = rgb.repeat(4096);
        fs::write(&base_image, encode(info, false, |_| &row)?)?;
    }
    write_json(&config.out.join("metadata.json"), definition)?;
    let center: Point = std::array::from_fn(|i| (summary.minimum[i] + summary.maximum[i]) / 2.0);
    let diagonal = difference(summary.maximum, summary.minimum);
    let span = (1.12 * dot(diagonal, diagonal).sqrt()).max(0.001);
    write_json(&config.out.join("registration.json"), json!({
        "cameras":{"center":center,"views":{"top":{"right":[1,0,0],"up":[0,1,0],"dir":[0,0,1],
            "span":span,"cam_loc":[center[0],center[1],center[2]+span*2.0]}}},
        "settings":{"designs":{"top":{"flip_u":false,"flip_v":false}}, "mode":"baseline",
            "angle_margin":0.08,"min_projection_cos":0.2,"grazing_cos":0.2,"projection_exclude_objects":[],
            "projection_exclude_regions":[],"projection_exclude_materials":[],"guide":{"facing_power":3}}
    }))?;
    Ok(Registration { metadata: normalized, sha, paint })
}

#[cfg(test)]
mod udim_registration {
    use super::*;

    #[test]
    fn require_configured_page_even_at_shared_udim_edges() {
        let tiles = HashSet::from([1012, 1999]);
        assert!(registered_page([[1., 1.], [1., 2.], [2., 2.]], &tiles));
        assert!(registered_page([[8., 99.], [9., 100.], [9., 99.]], &tiles));
        assert!(!registered_page([[0., 1.], [0., 2.], [1., 2.]], &tiles));
        assert!(!registered_page([[1., 1.], [1., 2.], [2.01, 2.]], &tiles));
        assert!(!registered_page([[9., 99.], [10., 100.], [10., 99.]], &tiles));
        assert!(!registered_page([[1., 1.], [1., 2.], [2., 2.]], &HashSet::new()));
    }
}
