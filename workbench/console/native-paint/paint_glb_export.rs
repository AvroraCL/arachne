//! Export edits to a registered GLB, with optional baked textures for delivery.

use crate::bicubic_resize::{bilinear_gray, bilinear_rgb_pixels};
use crate::document_png::{encode_filtered_scanlines, luma_byte, open_png, read_png_rgba};
use crate::glb_binary::write_glb;
use crate::glb_writer::{glb_lengths, write_glb_chunks};
use crate::glb_image::Image;
use crate::glb_mesh_export::append_vectors;
use crate::glb_registration::{field, set, Object, Replay};
use crate::glb_topology::{group_positions_agree, Document};
use crate::model_transform::Step;
use crate::registered_asset_files::AssetFiles;
use crate::registered_glb::RegisteredGlb;
use crate::render_material_plan::{active_channels, directory, present_channels, Report};
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::{json, value::to_raw_value};
use crate::file_hash::{digest_hex, HashWriter};
use sha2::{Digest, Sha256};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs::{self, File};
use std::io::{self, BufWriter, Cursor};
use std::path::{Path, PathBuf};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const SIZE: [usize; 2] = [4096, 4096];
const INVALID: &str = "GLB 场景结构无效";
const REFERENCE: &str = "GLB 内嵌贴图引用无效";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SceneExport {
    model: Model,
    revision: u64,
    out: PathBuf,
    modeling: Option<Modeling>,
    #[serde(default)]
    source_materials: HashMap<String, Override>,
    #[serde(default)]
    marks: HashMap<String, PathBuf>,
    asset_files: Option<AssetFiles>,
    #[serde(default, rename = "verifyNativeUV")]
    verify_native_uv: bool,
}

#[derive(Deserialize)]
struct PaintExport {
    #[serde(flatten)]
    scene: SceneExport,
    #[serde(flatten)]
    layers: PaintLayers,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BakedPaintExport {
    #[serde(flatten)]
    scene: SceneExport,
    material: String,
    texture_root: PathBuf,
    bake: Report,
    texture_set_bakes: IndexMap<String, BakedSet>,
}

#[derive(Deserialize)]
struct BakedSet {
    report: Report,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BakedGlbSummary {
    sha256: String,
    active_channels: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PaintLayers {
    material: String,
    #[serde(flatten)]
    primary: Stack,
    #[serde(default)]
    texture_sets: IndexMap<String, Stack>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Model {
    file: PathBuf,
    sha256: String,
    uv_sha256: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Modeling {
    model_sha256: String,
    steps: Vec<Step>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Stack {
    maps: HashMap<String, Map>,
    active_channels: HashSet<String>,
}

#[derive(Deserialize)]
struct Map {
    file: PathBuf,
    sha256: String,
}

#[derive(Deserialize)]
struct Override {
    color: Option<String>,
    metallic: Option<f64>,
    roughness: Option<f64>,
    transmission: Option<f64>,
    mark: Option<Mark>,
}

#[derive(Deserialize)]
struct Mark {
    coverage: String,
}

fn checked(file: &Path, digest: &str) -> Result<Vec<u8>> {
    let bytes = fs::read(file)?;
    if digest_hex(Sha256::digest(&bytes)) != digest {
        return Err("GLB 导出的模型或贴图指纹变化".into());
    }
    Ok(bytes)
}

impl Stack {
    fn from_report(report: &Report, folder: &Path, channels: &[&str]) -> Self {
        Self {
            maps: present_channels(report)
                .map(|(name, file, sha256, _)| {
                    (name.into(), Map { file: folder.join(file), sha256: sha256.into() })
                })
                .collect(),
            active_channels: channels.iter().copied().map(str::to_owned).collect(),
        }
    }

    fn enabled(&self, channel: &str) -> bool {
        self.active_channels.contains(channel)
    }

    fn bytes(&self, channel: &str) -> Result<Vec<u8>> {
        let map = self
            .maps
            .get(channel)
            .ok_or_else(|| format!("GLB 导出缺少贴图：{channel}"))?;
        checked(&map.file, &map.sha256)
    }

    fn converted<T>(&self, channel: &str, pixel: impl Fn([u8; 4]) -> T) -> Result<Vec<T>> {
        let mut png = open_png(Cursor::new(self.bytes(channel)?))?;
        if [png.info().width as usize, png.info().height as usize] != SIZE {
            return Err("GLB 导出要求当前修订的 4K PNG".into());
        }
        Ok(read_png_rgba(&mut png, true)?
            .into_iter()
            .map(pixel)
            .collect())
    }

    fn gray(&self, channel: &str) -> Result<Vec<u8>> {
        self.converted(channel, |[r, g, b, _]| luma_byte([r, g, b]))
    }
}

fn required<T: serde::de::DeserializeOwned>(object: &Object, name: &str) -> Result<T> {
    field(object, name)?.ok_or_else(|| INVALID.into())
}

fn align(binary: &mut Vec<u8>) {
    binary.resize(binary.len().next_multiple_of(4), 0);
}

struct Textures {
    binary: Vec<u8>,
    views: Vec<Object>,
    images: Vec<Object>,
    textures: Vec<Object>,
}

impl Textures {
    fn retained(&self, info: &Object) -> Result<Image> {
        let extensions: Object = field(info, "extensions")?.unwrap_or_default();
        if field::<usize>(info, "texCoord")?.unwrap_or(0) != 0
            || extensions.contains_key("KHR_texture_transform")
        {
            return Err("独立替换通道时，原组合贴图须使用未变换的 TEXCOORD_0".into());
        }
        let index: usize = required(info, "index")?;
        let texture = self.textures.get(index).ok_or(REFERENCE)?;
        let image = self
            .images
            .get(required::<usize>(texture, "source")?)
            .ok_or(REFERENCE)?;
        let view = self
            .views
            .get(required::<usize>(image, "bufferView")?)
            .ok_or(REFERENCE)?;
        let start: usize = field(view, "byteOffset")?.unwrap_or(0);
        let length: usize = required(view, "byteLength")?;
        let buffer = field::<usize>(view, "buffer")?.unwrap_or(0);
        let data = start
            .checked_add(length)
            .and_then(|end| self.binary.get(start..end))
            .filter(|_| buffer == 0)
            .ok_or(REFERENCE)?;
        Image::decode(data)
    }

    fn append(
        &mut self,
        name: &str,
        write: impl FnOnce(&mut Vec<u8>) -> Result<()>,
    ) -> Result<serde_json::Value> {
        align(&mut self.binary);
        let offset = self.binary.len();
        write(&mut self.binary)?;
        let length = self.binary.len() - offset;
        align(&mut self.binary);
        self.views.push(object(
            json!({"buffer":0,"byteOffset":offset,"byteLength":length}),
        )?);
        self.images.push(object(
            json!({"name":name,"bufferView":self.views.len()-1,"mimeType":"image/png"}),
        )?);
        self.textures
            .push(object(json!({"source":self.images.len()-1}))?);
        Ok(json!({"index": self.textures.len()-1}))
    }

    fn png(
        &mut self,
        name: &str,
        [width, height]: [usize; 2],
        alpha: bool,
        pixel: impl Fn(usize) -> [u8; 4],
    ) -> Result<serde_json::Value> {
        let mut info = png::Info::with_size(width as u32, height as u32);
        info.color_type = if alpha {
            png::ColorType::Rgba
        } else {
            png::ColorType::Rgb
        };
        let channels = if alpha { 4 } else { 3 };
        let mut row = Vec::with_capacity(width * channels);
        self.append(name, |output| {
            encode_filtered_scanlines(info, output, png::Filter::Up, |stream| {
                for y in 0..height {
                    row.clear();
                    for x in 0..width {
                        row.extend_from_slice(&pixel(y * width + x)[..channels]);
                    }
                    stream.write_all(&row)?;
                }
                Ok(())
            })?;
            Ok(())
        })
    }
}

fn object(value: serde_json::Value) -> Result<Object> {
    Ok(serde_json::from_str(to_raw_value(&value)?.get())?)
}

fn replace_color(
    material: &mut Object,
    pbr: &mut Object,
    textures: &mut Textures,
    stack: &Stack,
) -> Result<()> {
    let (paint_color, paint_alpha) = (stack.enabled("color"), stack.enabled("alpha"));
    if !paint_color && !paint_alpha {
        return Ok(());
    }
    let original: Option<Object> = field(pbr, "baseColorTexture")?;
    let mut factor: [f64; 4] = field(pbr, "baseColorFactor")?.unwrap_or([1.0; 4]);
    let mode: Option<String> = field(material, "alphaMode")?;
    let mut alpha = if paint_color && !paint_alpha && mode.as_deref().is_some_and(|v| v != "OPAQUE")
    {
        original
            .as_ref()
            .map(|info| -> Result<_> {
                let image = textures.retained(info)?;
                Ok(bilinear_gray(image.size, SIZE, |x, y| image.pixel(x, y)[3]))
            })
            .transpose()?
    } else {
        None
    };
    let color = if paint_color {
        factor[..3].fill(1.0);
        Some(stack.converted("color", |[r, g, b, _]| [r, g, b])?)
    } else {
        original
            .as_ref()
            .map(|info| -> Result<_> {
                let image = textures.retained(info)?;
                Ok(bilinear_rgb_pixels(image.size, SIZE, |x, y| {
                    let [r, g, b, _] = image.pixel(x, y);
                    [r, g, b]
                }))
            })
            .transpose()?
    };
    if paint_alpha {
        let baked = stack.gray("alpha")?;
        if baked.iter().any(|&value| value < 255) {
            alpha = Some(baked);
            if mode.as_deref() != Some("MASK") {
                set(material, "alphaMode", "BLEND")?;
            }
        } else {
            material.shift_remove("alphaMode");
        }
        if field::<String>(material, "alphaMode")?.as_deref() != Some("MASK") {
            material.shift_remove("alphaCutoff");
        }
        factor[3] = 1.0;
    }
    let texture = textures.png("Base color", SIZE, alpha.is_some(), |i| {
        let [r, g, b] = color.as_ref().map_or([255; 3], |pixels| pixels[i]);
        [r, g, b, alpha.as_ref().map_or(255, |pixels| pixels[i])]
    })?;
    set(pbr, "baseColorTexture", texture)?;
    set(pbr, "baseColorFactor", factor)
}

fn replace_metallic_roughness(
    pbr: &mut Object,
    textures: &mut Textures,
    stack: &Stack,
) -> Result<()> {
    let (metal, rough) = (stack.enabled("metallic"), stack.enabled("roughness"));
    if !metal && !rough {
        return Ok(());
    }
    let preserved = if metal != rough {
        field::<Object>(pbr, "metallicRoughnessTexture")?
            .as_ref()
            .map(|info| -> Result<_> {
                let image = textures.retained(info)?;
                let missing = if metal { 1 } else { 2 };
                Ok(bilinear_gray(image.size, SIZE, |x, y| {
                    image.pixel(x, y)[missing]
                }))
            })
            .transpose()?
    } else {
        None
    };
    let metallic = if metal {
        Some(stack.gray("metallic")?)
    } else {
        None
    };
    let roughness = if rough {
        Some(stack.gray("roughness")?)
    } else {
        None
    };
    let texture = textures.png("Metallic roughness", SIZE, false, |i| {
        let keep = preserved.as_ref().map_or(255, |pixels| pixels[i]);
        [
            255,
            roughness.as_ref().map_or(keep, |pixels| pixels[i]),
            metallic.as_ref().map_or(keep, |pixels| pixels[i]),
            255,
        ]
    })?;
    set(pbr, "metallicRoughnessTexture", texture)?;
    if metal {
        set(pbr, "metallicFactor", 1)?;
    }
    if rough {
        set(pbr, "roughnessFactor", 1)?;
    }
    Ok(())
}

fn paint_material(material: &mut Object, textures: &mut Textures, stack: &Stack) -> Result<()> {
    let mut pbr = field(material, "pbrMetallicRoughness")?.unwrap_or_default();
    replace_color(material, &mut pbr, textures, stack)?;
    replace_metallic_roughness(&mut pbr, textures, stack)?;
    set(material, "pbrMetallicRoughness", pbr)?;
    for (channel, key) in [
        ("normal", "normalTexture"),
        ("ao", "occlusionTexture"),
        ("emission", "emissiveTexture"),
    ] {
        if stack.enabled(channel) {
            let bytes = stack.bytes(channel)?;
            let texture = textures.append(channel, |output| {
                output.extend(&bytes);
                Ok(())
            })?;
            set(material, key, texture)?;
        }
    }
    if stack.enabled("emission") {
        set(material, "emissiveFactor", [1; 3])?;
        if let Some(mut ext) = field::<Object>(material, "extensions")? {
            ext.shift_remove("KHR_materials_emissive_strength");
            set(material, "extensions", ext)?;
        }
    }
    Ok(())
}

fn override_material(
    original: &mut Object,
    settings: &Override,
    marks: &HashMap<String, PathBuf>,
    textures: &mut Textures,
) -> Result<()> {
    let mut pbr: Object = field(original, "pbrMetallicRoughness")?.unwrap_or_default();
    let mut factor: [f64; 4] = field(&pbr, "baseColorFactor")?.unwrap_or([1.0; 4]);
    if let Some(value) = &settings.color {
        let hex = value
            .strip_prefix('#')
            .filter(|v| v.len() == 6 && v.is_ascii())
            .ok_or("GLB 材质颜色无效")?;
        for (i, channel) in factor[..3].iter_mut().enumerate() {
            let code = f64::from(u8::from_str_radix(&hex[2 * i..2 * i + 2], 16)?) / 255.0;
            *channel = if code <= 0.04045 {
                code / 12.92
            } else {
                ((code + 0.055) / 1.055).powf(2.4)
            };
        }
    }
    if let Some(mark) = &settings.mark {
        let file = marks.get(&mark.coverage).ok_or("GLB 导出缺少投影标记")?;
        let image = Image::decode(&checked(file, &mark.coverage)?)?;
        let bg = [factor[0], factor[1], factor[2]].map(|v| {
            let code = if v <= 0.0031308 {
                v * 12.92
            } else {
                1.055 * v.powf(1.0 / 2.4) - 0.055
            };
            (code * 255.0).round_ties_even() as u8
        });
        let texture = textures.png("Projected mark", image.size, false, |i| {
            let [r, g, b, a] = image.pixel(i % image.size[0], i / image.size[0]);
            let a = u32::from(a);
            let [r, g, b] = std::array::from_fn(|ch| {
                ((u32::from([r, g, b][ch]) * a + u32::from(bg[ch]) * (255 - a) + 127) / 255) as u8
            });
            [r, g, b, 255]
        })?;
        factor[..3].fill(1.0);
        set(&mut pbr, "baseColorTexture", texture)?;
    }
    if settings.color.is_some() || settings.mark.is_some() {
        set(&mut pbr, "baseColorFactor", factor)?;
    }
    for (value, key) in [
        (settings.metallic, "metallicFactor"),
        (settings.roughness, "roughnessFactor"),
    ] {
        if let Some(value) = value {
            set(&mut pbr, key, value)?;
        }
    }
    set(original, "pbrMetallicRoughness", pbr)?;
    if let Some(transmission) = settings.transmission {
        let mut extensions: Object = required(original, "extensions")?;
        let mut channel: Object = required(&extensions, "KHR_materials_transmission")?;
        set(&mut channel, "transmissionFactor", transmission)?;
        set(&mut extensions, "KHR_materials_transmission", channel)?;
        set(original, "extensions", extensions)?;
    }
    Ok(())
}

fn vectors(
    accessors: &mut Vec<Object>,
    views: &mut Vec<Object>,
    offset: usize,
    count: usize,
    position: Option<Object>,
) -> Result<usize> {
    views.push(object(
        json!({"buffer":0,"byteOffset":offset,"byteLength":count*12,"target":34962}),
    )?);
    let mut accessor = position.unwrap_or_default();
    set(&mut accessor, "bufferView", views.len() - 1)?;
    set(&mut accessor, "componentType", 5126)?;
    set(&mut accessor, "count", count)?;
    set(&mut accessor, "type", "VEC3")?;
    accessors.push(accessor);
    Ok(accessors.len() - 1)
}

fn apply_modeling(
    model: &RegisteredGlb<'_>,
    steps: Vec<Step>,
    scene: &mut Object,
    meshes: &mut Vec<Object>,
    textures: &mut Textures,
) -> Result<()> {
    let changed_nodes: BTreeSet<_> = steps
        .iter()
        .flat_map(|step| &step.targets)
        .filter_map(|target| target.id)
        .collect();
    let mut replay = Replay::new(model)?;
    replay.apply(steps)?;
    let topology: Document<'_> = serde_json::from_slice(model.metadata)?;
    let mut nodes: Vec<Object> = required(scene, "nodes")?;
    let mut accessors: Vec<Object> = required(scene, "accessors")?;
    for id in changed_nodes {
        let local = replay.hierarchy.local(id);
        let matrix: [f64; 16] = std::array::from_fn(|i| local[i % 4][i / 4]);
        for name in ["translation", "rotation", "scale"] {
            nodes[id].shift_remove(name);
        }
        set(&mut nodes[id], "matrix", matrix)?;
    }

    let mut clones = HashMap::new();
    for (part, (&changed, points)) in model
        .plan
        .primitives
        .iter()
        .zip(replay.changed.iter().zip(&replay.vertices))
    {
        if !changed {
            continue;
        }
        let mesh_index = *clones.entry(part.node).or_insert_with(|| {
            let index = meshes.len();
            meshes.push(meshes[part.mesh].clone());
            index
        });
        set(&mut nodes[part.node], "mesh", mesh_index)?;
        let part_info = model.primitive(part)?;
        align(&mut textures.binary);
        let offset = textures.binary.len();
        let (min, max) =
            append_vectors(points, &part_info.triangle_indices(), &mut textures.binary)?;
        let groups = topology.vertex_groups(part.position, points.len())?;
        let mut fields = object(json!({"min":min,"max":max}))?;
        if let Some(groups) = groups.filter(|ids| group_positions_agree(points, ids)) {
            set(&mut fields, "extras", json!({"arachneVertexGroups":groups}))?;
        }
        let position = vectors(
            &mut accessors,
            &mut textures.views,
            offset,
            points.len(),
            Some(fields),
        )?;
        let normal = vectors(
            &mut accessors,
            &mut textures.views,
            offset + 12 * points.len(),
            points.len(),
            None,
        )?;
        let mesh = &mut meshes[mesh_index];
        let mut primitives: Vec<Object> = required(mesh, "primitives")?;
        let mut attributes: Object = required(&primitives[part.primitive], "attributes")?;
        set(&mut attributes, "POSITION", position)?;
        set(&mut attributes, "NORMAL", normal)?;
        attributes.shift_remove("TANGENT");
        set(&mut primitives[part.primitive], "attributes", attributes)?;
        set(mesh, "primitives", primitives)?;
    }
    set(scene, "nodes", nodes)?;
    set(scene, "accessors", accessors)?;
    Ok(())
}

pub fn export_paint_glb(config: &Path) -> Result<()> {
    let config: PaintExport = serde_json::from_slice(&fs::read(config)?)?;
    export_scene(config.scene, Some(config.layers), write_glb)
}

pub fn export_model_glb(config: &Path) -> Result<()> {
    let config: SceneExport = serde_json::from_slice(&fs::read(config)?)?;
    export_scene(config, None, write_glb)
}

/// Export already-verified bake reports without an intermediate per-channel config.
pub fn export_baked_glb(config: &Path) -> Result<BakedGlbSummary> {
    let config: BakedPaintExport = serde_json::from_slice(&fs::read(config)?)?;
    let active = active_channels(&config.bake);
    let primary = Stack::from_report(&config.bake, &config.texture_root, &active);
    let texture_sets = config
        .texture_set_bakes
        .into_iter()
        .map(|(name, bake)| {
            let folder = config.texture_root.join(directory(&name));
            let stack = Stack::from_report(&bake.report, &folder, &active_channels(&bake.report));
            (name, stack)
        })
        .collect();
    let paint = PaintLayers { material: config.material, primary, texture_sets };
    let sha256 = export_scene(config.scene, Some(paint), write_delivered_glb)?;
    Ok(BakedGlbSummary {
        sha256,
        active_channels: active.into_iter().map(str::to_owned).collect(),
    })
}

fn export_scene<T>(
    mut config: SceneExport,
    paint: Option<PaintLayers>,
    write: impl FnOnce(&Path, &[u8], &[u8]) -> io::Result<T>,
) -> Result<T> {
    let data = checked(&config.model.file, &config.model.sha256)?;
    let model = RegisteredGlb::parse(&data)?;
    let check_uv = config.verify_native_uv
        || config
            .modeling
            .as_ref()
            .is_some_and(|value| !value.steps.is_empty());
    let digest = check_uv.then(|| model.uv_digest()).transpose()?;
    if config.verify_native_uv && digest.as_ref() != Some(&config.model.uv_sha256) {
        return Err("原 GLB UV 与登记指纹不一致".into());
    }
    let mut scene: Object = serde_json::from_slice(model.metadata)?;
    let mut textures = Textures {
        binary: model.binary.to_vec(),
        views: required(&scene, "bufferViews")?,
        images: field(&scene, "images")?.unwrap_or_default(),
        textures: field(&scene, "textures")?.unwrap_or_default(),
    };
    let mut meshes: Vec<Object> = required(&scene, "meshes")?;
    if let Some(modeling) = config.modeling.filter(|item| !item.steps.is_empty()) {
        if modeling.model_sha256 != config.model.sha256 {
            return Err("工程建模绑定与登记模型不一致".into());
        }
        apply_modeling(
            &model,
            modeling.steps,
            &mut scene,
            &mut meshes,
            &mut textures,
        )?;
    }
    drop(data);

    let mut materials: Vec<Object> = field(&scene, "materials")?.unwrap_or_default();
    if let Some(assets) = config.asset_files {
        for settings in config.source_materials.values() {
            if let Some(mark) = &settings.mark {
                config.marks.insert(mark.coverage.clone(), assets.mark(&mark.coverage)?);
            }
        }
    }
    if !config.source_materials.is_empty() {
        for material in &mut materials {
            let name = field::<String>(material, "name")?;
            let extras: Option<serde_json::Value> = field(material, "extras")?;
            let label = extras
                .as_ref()
                .and_then(|extra| extra.get("sourceMaterial")?.as_str())
                .filter(|name| !name.is_empty())
                .or(name.as_deref());
            if let Some(settings) = label.and_then(|name| config.source_materials.get(name)) {
                override_material(material, settings, &config.marks, &mut textures)?;
            }
        }
    }
    if let Some(paint) = paint {
        let mut stacks = IndexMap::from([(paint.material, paint.primary)]);
        stacks.extend(paint.texture_sets);
        apply_paint_layers(stacks, &mut materials, &meshes, &mut textures)?;
    }

    let mut asset: Object = required(&scene, "asset")?;
    let mut extras: Object = field(&asset, "extras")?.unwrap_or_default();
    set(
        &mut extras,
        "arachne",
        json!({
            "revision":config.revision,"sourceGlbSha256":config.model.sha256,"uvSha256":config.model.uv_sha256
        }),
    )?;
    set(&mut asset, "extras", extras)?;
    set(&mut scene, "asset", asset)?;
    let mut buffers: Vec<Object> = required(&scene, "buffers")?;
    set(&mut buffers[0], "byteLength", textures.binary.len())?;
    set(&mut scene, "buffers", buffers)?;
    set(&mut scene, "bufferViews", textures.views)?;
    set(&mut scene, "meshes", meshes)?;
    if !materials.is_empty() || scene.contains_key("materials") {
        set(&mut scene, "materials", materials)?;
    }
    if !textures.images.is_empty() || scene.contains_key("images") {
        set(&mut scene, "images", textures.images)?;
    }
    if !textures.textures.is_empty() || scene.contains_key("textures") {
        set(&mut scene, "textures", textures.textures)?;
    }
    let metadata = serde_json::to_vec(&scene)?;
    if let Some(expected) = digest {
        let result = RegisteredGlb::parse_chunks(&metadata, &textures.binary, false, true)?;
        if result.uv_digest()? != expected {
            return Err("GLB 导出改变了原 UV 或拓扑顺序".into());
        }
    }
    Ok(write(&config.out, &metadata, &textures.binary)?)
}

fn write_delivered_glb(path: &Path, metadata: &[u8], binary: &[u8]) -> io::Result<String> {
    let lengths = glb_lengths(metadata, binary.len())?;
    let mut file = HashWriter::new(BufWriter::new(File::create_new(path)?));
    write_glb_chunks(&mut file, metadata, binary, lengths)?;
    file.finish()
}

fn apply_paint_layers(
    stacks: IndexMap<String, Stack>,
    materials: &mut [Object],
    meshes: &[Object],
    textures: &mut Textures,
) -> Result<()> {
    for (name, stack) in stacks {
        let matching: Vec<_> = materials
            .iter()
            .enumerate()
            .filter_map(|(i, material)| {
                field::<String>(material, "name")
                    .ok()
                    .flatten()
                    .filter(|m| m == &name)
                    .map(|_| i)
            })
            .collect();
        let [index] = matching.as_slice() else {
            return Err(format!("无法唯一定位登记涂装材质：{name}").into());
        };
        let mut present = false;
        for mesh in meshes {
            for part in required::<Vec<Object>>(mesh, "primitives")? {
                if field::<usize>(&part, "material")? == Some(*index) {
                    present = true;
                    if !required::<Object>(&part, "attributes")?.contains_key("TEXCOORD_0") {
                        return Err(format!("登记涂装材质缺少原 UV：{name}").into());
                    }
                }
            }
        }
        if !present {
            return Err(format!("登记涂装材质缺少原 UV：{name}").into());
        }
        paint_material(&mut materials[*index], textures, &stack)?;
    }
    Ok(())
}
