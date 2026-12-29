//! Export edits to a registered GLB, with optional baked textures for delivery.

mod samplers;
#[path = "udim_delivery.rs"]
mod udim_delivery;
use crate::bicubic_resize::{bilinear_gray, bilinear_rgb_pixels};
use crate::color_pixels::{unit_byte, SRGB_BYTES, SRGB_QUANTIZATION};
use crate::document_png::{encode_filtered_scanlines, luma_byte, open_png, read_png_rgba};
use crate::file_hash::{digest_hex, HashWriter};
use crate::glb_binary::write_glb;
use crate::glb_image::Image;
use crate::glb_mesh_export::{append_normals, append_vectors, translation_only};
use crate::glb_registration::{field, set, Object, Replay};
use crate::glb_texture_maps::TextureExtensions;
use crate::glb_topology::{group_positions_agree, Document};
use crate::glb_writer::{glb_lengths, write_glb_chunks};
use crate::model_transform::Step;
use crate::registered_asset_files::AssetFiles;
use crate::registered_glb::RegisteredGlb;
use crate::render_material_plan::{active_channels, directory, present_channels, Report};
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::{json, value::to_raw_value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs::{self, File};
use std::io::{self, BufWriter, Cursor};
use std::path::{Path, PathBuf};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const PROOF_SIDE: usize = 4096;
const INVALID: &str = "GLB 场景结构无效";
const REFERENCE: &str = "GLB 内嵌贴图引用无效";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GlassSurface {
    #[serde(default)]
    principled: bool,
    #[serde(default)]
    coat: f64,
    #[serde(default)]
    coat_roughness: f64,
    #[serde(default)]
    sheen: f64,
    #[serde(default)]
    sheen_roughness: f64,
    #[serde(default)]
    transmission: f64,
    ior: f64,
    ior_map: bool,
    anisotropy: f64,
    anisotropy_rotation: f64,
    film_thickness: f64,
    film_ior: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SceneExport {
    model: Model,
    revision: u64,
    texture_size: Option<usize>,
    out: PathBuf,
    modeling: Option<Modeling>,
    #[serde(default)]
    source_materials: HashMap<String, Override>,
    #[serde(default)]
    glass_surfaces: HashMap<String, GlassSurface>,
    #[serde(default)]
    marks: HashMap<String, PathBuf>,
    asset_files: Option<AssetFiles>,
    #[serde(default)]
    texture_layout: HashMap<String, udim_delivery::Layout>,
    #[serde(default)]
    render_udim_tiles: bool,
    render_material: Option<String>,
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
    #[serde(default)]
    high_resolution: HashMap<String, serde_json::Value>,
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
    #[serde(skip_serializing_if = "Vec::is_empty")]
    udim_atlases: Vec<udim_delivery::Atlas>,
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
    #[serde(skip)]
    has_coverage_plan: bool,
    #[serde(skip)]
    high_resolution: Option<serde_json::Value>,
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
            has_coverage_plan: report.active_channels.is_some()
                && present_channels(report).any(|(name, ..)| name == "alpha"),
            high_resolution: None,
            maps: present_channels(report)
                .map(|(name, file, sha256, _)| {
                    (
                        name.into(),
                        Map {
                            file: folder.join(file),
                            sha256: sha256.into(),
                        },
                    )
                })
                .collect(),
            active_channels: channels.iter().copied().map(str::to_owned).collect(),
        }
    }

    fn enabled(&self, channel: &str) -> bool {
        self.active_channels.contains(channel)
    }

    fn size(&self) -> [usize; 2] {
        [if self.high_resolution.is_some() { 8192 } else { PROOF_SIDE }; 2]
    }

    fn bytes(&self, channel: &str) -> Result<Vec<u8>> {
        // Only active PBR channels are re-evaluated, one at a time, using the
        // same verified inputs and paged UV path as standalone 8K texture export.
        if let Some(config) = &self.high_resolution {
            let mut input = config.clone();
            input["channel"] = json!(channel);
            let mut bytes = Vec::new();
            crate::material_bake_job::export_texture_value(input, &mut bytes)?;
            return Ok(bytes);
        }
        let map = self
            .maps
            .get(channel)
            .ok_or_else(|| format!("GLB 导出缺少贴图：{channel}"))?;
        checked(&map.file, &map.sha256)
    }

    fn converted<T>(&self, channel: &str, pixel: impl Fn([u8; 4]) -> T) -> Result<Vec<T>> {
        self.decode(&self.bytes(channel)?, pixel)
    }

    fn decode<T>(&self, bytes: &[u8], pixel: impl Fn([u8; 4]) -> T) -> Result<Vec<T>> {
        let mut png = open_png(Cursor::new(bytes))?;
        if [png.info().width as usize, png.info().height as usize] != self.size() {
            return Err("GLB 贴图分辨率与烘焙任务不一致".into());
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
    side: usize,
    generated: HashMap<[u8; 32], usize>,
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
        let extensions: TextureExtensions = field(texture, "extensions")?.unwrap_or_default();
        let source = extensions.image_source(field(texture, "source")?).ok_or(REFERENCE)?;
        let image = self.images.get(source).ok_or(REFERENCE)?;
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
        let original = self.binary.len();
        align(&mut self.binary);
        let offset = self.binary.len();
        write(&mut self.binary)?;
        let length = self.binary.len() - offset;
        let digest: [u8; 32] = Sha256::digest(&self.binary[offset..]).into();
        if let Some(index) = self.generated.get(&digest) {
            self.binary.truncate(original);
            return Ok(json!({"index":index}));
        }
        self.generated.insert(digest, self.textures.len());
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

    // Box filtering for integer reductions. Average color in linear light,
    // weighted by opacity so transparent edges cannot bleed into the result.
    fn baked(
        &mut self,
        name: &str,
        alpha: bool,
        srgb: bool,
        pixel: impl Fn(usize) -> [u8; 4],
    ) -> Result<serde_json::Value> {
        let side = self.side;
        let source = PROOF_SIDE.max(side);
        let step = source / side;
        self.png(name, [side; 2], alpha, |i| {
            if step == 1 {
                return pixel(i);
            }
            let start = (i / side * source + i % side) * step;
            let mut sum = [0.0; 3];
            let mut weight = 0.0;
            for y in 0..step {
                for x in 0..step {
                    let p = pixel(start + y * source + x);
                    let a = if alpha { p[3] as f32 / 255.0 } else { 1.0 };
                    weight += a;
                    for k in 0..3 {
                        sum[k] += a * if srgb {
                            SRGB_BYTES[p[k] as usize]
                        } else {
                            p[k] as f32 / 255.0
                        };
                    }
                }
            }
            if weight == 0.0 {
                return [0; 4];
            }
            let mut rgb = sum.map(|v| v / weight);
            if name == "normal" {
                let n = rgb.map(|v| v * 2.0 - 1.0);
                let length = n.iter().map(|v| v * v).sum::<f32>().sqrt();
                if length > 0.0 {
                    rgb = n.map(|v| 0.5 + 0.5 * v / length);
                }
            }
            let [r, g, b] = rgb.map(|v| {
                if srgb {
                    SRGB_QUANTIZATION.byte(v)
                } else {
                    unit_byte(v)
                }
            });
            [r, g, b, unit_byte(weight / (step * step) as f32)]
        })
    }

    fn png(
        &mut self,
        name: &str,
        [width, height]: [usize; 2],
        alpha: bool,
        pixel: impl Fn(usize) -> [u8; 4],
    ) -> Result<serde_json::Value> {
        let channels = if alpha { 4 } else { 3 };
        self.png_rows(name, [width, height], alpha, |y, row| {
            row.clear();
            for x in 0..width {
                row.extend_from_slice(&pixel(y * width + x)[..channels]);
            }
            Ok(())
        })
    }

    // Only one scanline is retained. A producer may reuse a previous row
    // verbatim, e.g. a band containing only solid-color UDIM tiles.
    fn png_rows(
        &mut self,
        name: &str,
        [width, height]: [usize; 2],
        alpha: bool,
        mut fill: impl FnMut(usize, &mut Vec<u8>) -> std::io::Result<()>,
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
                    fill(y, &mut row)?;
                    if row.len() != width * channels {
                        return Err(std::io::Error::other("贴图扫描线长度无效"));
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

fn uniform_pixel([w, h]: [usize; 2], pixel: impl Fn(usize) -> [u8; 4]) -> Option<[u8; 4]> {
    let first = pixel(0);
    (1..w * h)
        .all(|i| pixel(i) == first)
        .then_some(first)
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
    // A full project bake with inactive opacity replaces the base image
    // without its former alpha, just as in the viewport. Do not resurrect
    // the deleted source layer. A standalone RGB patch or a legacy report
    // without a coverage plan still leaves the original alpha unchanged.
    let mut alpha = if paint_color
        && !paint_alpha
        && !stack.has_coverage_plan
        && mode.as_deref().is_some_and(|v| v != "OPAQUE")
    {
        original
            .as_ref()
            .map(|info| -> Result<_> {
                let image = textures.retained(info)?;
                Ok(bilinear_gray(image.size, stack.size(), |x, y| image.pixel(x, y)[3]))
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
                Ok(bilinear_rgb_pixels(image.size, stack.size(), |x, y| {
                    let [r, g, b, _] = image.pixel(x, y);
                    [r, g, b]
                }))
            })
            .transpose()?
    };
    if paint_alpha {
        let baked = stack.gray("alpha")?;
        // White paint removes the need for a texture alpha channel, not
        // vertex opacity. COLOR_0.a still uses the material's mode and cutoff.
        if baked.iter().any(|&value| value < 255) {
            alpha = Some(baked);
        }
        if mode.as_deref() != Some("MASK") {
            if alpha.is_some() {
                set(material, "alphaMode", "BLEND")?;
            }
            material.shift_remove("alphaCutoff");
        }
        factor[3] = 1.0;
    }
    let pixel = |i: usize| {
        let [r, g, b] = color.as_ref().map_or([255; 3], |pixels| pixels[i]);
        [r, g, b, alpha.as_ref().map_or(255, |pixels| pixels[i])]
    };
    if let Some([r, g, b, a]) = uniform_pixel(stack.size(), &pixel) {
        for (value, code) in factor.iter_mut().zip([r, g, b]) {
            *value *= f64::from(SRGB_BYTES[code as usize]);
        }
        factor[3] *= f64::from(a) / 255.0;
        pbr.shift_remove("baseColorTexture");
    } else {
        set(
            pbr,
            "baseColorTexture",
            textures.baked("Base color", alpha.is_some(), true, pixel)?,
        )?;
    }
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
                Ok(bilinear_gray(image.size, stack.size(), |x, y| {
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
    let pixel = |i: usize| {
        let keep = preserved.as_ref().map_or(255, |pixels| pixels[i]);
        [
            255,
            roughness.as_ref().map_or(keep, |pixels| pixels[i]),
            metallic.as_ref().map_or(keep, |pixels| pixels[i]),
            255,
        ]
    };
    if let Some([_, g, b, _]) = uniform_pixel(stack.size(), &pixel) {
        for (key, painted, code) in [("metallicFactor", metal, b), ("roughnessFactor", rough, g)] {
            let multiplier = if painted {
                1.0
            } else {
                field::<f64>(pbr, key)?.unwrap_or(1.0)
            };
            set(pbr, key, multiplier * f64::from(code) / 255.0)?;
        }
        pbr.shift_remove("metallicRoughnessTexture");
        return Ok(());
    }
    set(
        pbr,
        "metallicRoughnessTexture",
        textures.baked("Metallic roughness", false, false, pixel)?,
    )?;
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
    let mut emission = [1.0; 3];
    for (channel, key) in [
        ("normal", "normalTexture"),
        ("ao", "occlusionTexture"),
        ("emission", "emissiveTexture"),
    ] {
        if stack.enabled(channel) {
            let bytes = stack.bytes(channel)?;
            let pixels = stack.decode(&bytes, |[r, g, b, _]| [r, g, b, 255])?;
            if let Some([r, g, b, _]) = uniform_pixel(stack.size(), |i| pixels[i]) {
                if channel == "emission" {
                    emission = [r, g, b].map(|v| SRGB_BYTES[v as usize]);
                    material.shift_remove(key);
                    continue;
                }
                if (channel == "ao" && r == 255)
                    || (channel == "normal" && [r, g, b] == [128, 128, 255])
                {
                    material.shift_remove(key);
                    continue;
                }
                // Non-neutral AO and normal have no corresponding glTF factors.
                set(
                    material,
                    key,
                    textures.png(channel, [1, 1], false, |_| pixels[0])?,
                )?;
                continue;
            }
            let texture = if textures.side == stack.size()[0] {
                textures.append(channel, |output| {
                    output.extend(&bytes);
                    Ok(())
                })?
            } else {
                textures.baked(channel, false, channel == "emission", |i| pixels[i])?
            };
            set(material, key, texture)?;
        }
    }
    if stack.enabled("emission") {
        set(material, "emissiveFactor", emission)?;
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
    mut accessor: Object,
) -> Result<usize> {
    views.push(object(
        json!({"buffer":0,"byteOffset":offset,"byteLength":count*12,"target":34962}),
    )?);
    set(&mut accessor, "bufferView", views.len() - 1)?;
    set(&mut accessor, "componentType", 5126)?;
    set(&mut accessor, "count", count)?;
    set(&mut accessor, "type", "VEC3")?;
    accessors.push(accessor);
    Ok(accessors.len() - 1)
}

fn accessor_metadata(source: &Object) -> Object {
    // Repacked vectors have new storage and bounds. Copy author metadata verbatim.
    source.iter().filter(|(key, _)| matches!(key.as_str(), "name" | "extras"))
        .map(|(key, value)| (key.clone(), value.clone())).collect()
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
    // Reuse a shared POSITION only for the same instance and identical edits.
    // Normals are still accumulated per primitive from its own triangle list.
    let mut positions = HashMap::new();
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
        let variants = positions.entry((part.node, part.position)).or_insert_with(Vec::new);
        let mesh = &mut meshes[mesh_index];
        let mut primitives: Vec<Object> = required(mesh, "primitives")?;
        let primitive = &mut primitives[part.primitive];
        let mut attributes: Object = required(primitive, "attributes")?;
        // Morph normals and tangents are deltas from the authored base frame.
        // Replacing that frame would change every pose, even for a translation.
        let morph_frame = field::<Vec<Object>>(primitive, "targets")?
            .is_some_and(|targets| targets.iter().any(|target|
                target.contains_key("NORMAL") || target.contains_key("TANGENT")));
        let keep_frame = part.normal >= 0 && (morph_frame || translation_only(&part_info.positions, points));
        let faces = (!keep_frame).then(|| part_info.triangle_indices());
        let position = if let Some(&(_, index)) = variants.iter().find(|&&(prior, _)| prior == points) {
            if let Some(faces) = &faces {
                append_normals(points, faces, &mut textures.binary)?;
            }
            index
        } else {
            let (min, max) = append_vectors(points, faces.as_deref(), &mut textures.binary)?;
            let mut fields = accessor_metadata(&accessors[part.position]);
            set(&mut fields, "min", min)?;
            set(&mut fields, "max", max)?;
            if topology.vertex_groups(part.position, points.len())?
                .is_some_and(|ids| !group_positions_agree(points, &ids))
            {
                let mut extras: Object = required(&fields, "extras")?;
                extras.shift_remove("arachneVertexGroups");
                if extras.is_empty() {
                    fields.shift_remove("extras");
                } else {
                    set(&mut fields, "extras", extras)?;
                }
            }
            let index = vectors(&mut accessors, &mut textures.views, offset, points.len(), fields)?;
            variants.push((points, index));
            index
        };
        set(&mut attributes, "POSITION", position)?;
        if !keep_frame {
            let fields = accessors.get(part.normal as usize).map(accessor_metadata).unwrap_or_default();
            let normal = vectors(
                &mut accessors,
                &mut textures.views,
                textures.binary.len() - 12 * points.len(),
                points.len(),
                fields,
            )?;
            set(&mut attributes, "NORMAL", normal)?;
            attributes.shift_remove("TANGENT");
        }
        set(primitive, "attributes", attributes)?;
        set(mesh, "primitives", primitives)?;
    }
    set(scene, "nodes", nodes)?;
    set(scene, "accessors", accessors)?;
    Ok(())
}

pub fn export_paint_glb(config: &Path) -> Result<()> {
    let config: PaintExport = serde_json::from_slice(&fs::read(config)?)?;
    export_scene(config.scene, Some(config.layers), write_glb).map(|_| ())
}

pub fn export_model_glb(config: &Path) -> Result<()> {
    let config: SceneExport = serde_json::from_slice(&fs::read(config)?)?;
    export_scene(config, None, write_glb).map(|_| ())
}

/// Export already-verified bake reports without an intermediate per-channel config.
pub fn export_baked_glb(config: &Path) -> Result<BakedGlbSummary> {
    let mut config: BakedPaintExport = serde_json::from_slice(&fs::read(config)?)?;
    let active = active_channels(&config.bake);
    let mut primary = Stack::from_report(&config.bake, &config.texture_root, &active);
    primary.high_resolution = config.high_resolution.remove(&config.material);
    let texture_sets = config
        .texture_set_bakes
        .into_iter()
        .map(|(name, bake)| {
            let folder = config.texture_root.join(directory(&name));
            let mut stack = Stack::from_report(&bake.report, &folder, &active_channels(&bake.report));
            stack.high_resolution = config.high_resolution.remove(&name);
            (name, stack)
        })
        .collect();
    let paint = PaintLayers {
        material: config.material,
        primary,
        texture_sets,
    };
    let (sha256, udim_atlases) = export_scene(config.scene, Some(paint), write_delivered_glb)?;
    Ok(BakedGlbSummary {
        sha256,
        udim_atlases,
        active_channels: active.into_iter().map(str::to_owned).collect(),
    })
}

fn export_scene<T>(
    mut config: SceneExport,
    paint: Option<PaintLayers>,
    write: impl FnOnce(&Path, &[u8], &[u8]) -> io::Result<T>,
) -> Result<(T, Vec<udim_delivery::Atlas>)> {
    if let Some(name) = &config.render_material {
        // A material override belongs only to an internal view-layer copy.
        // Never flatten the source or a user's regular GLB export.
        if !config.render_udim_tiles || paint.is_none()
            || !config.texture_layout.get(name).is_some_and(|l| l.active())
        {
            return Err("视图层 UDIM 材质覆盖缺少瓦片或临时渲染输入".into());
        }
        config.texture_layout.retain(|id, _| id == name);
        config.source_materials.retain(|id, _| id == name);
        config.glass_surfaces.retain(|id, _| id == name);
    }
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
    let side = config.texture_size.unwrap_or(4096);
    if !matches!(side, 512 | 1024 | 2048 | 4096 | 8192) {
        return Err("GLB 贴图尺寸无效".into());
    }
    let mut textures = Textures {
        side,
        generated: HashMap::new(),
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
    let atlas_source = config.texture_layout.values().any(|l| l.active()).then_some(data);

    let mut materials: Vec<Object> = field(&scene, "materials")?.unwrap_or_default();
    if let Some(assets) = &config.asset_files {
        for settings in config.source_materials.values() {
            if let Some(mark) = &settings.mark {
                config
                    .marks
                    .insert(mark.coverage.clone(), assets.mark(&mark.coverage)?);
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
        if let Some(name) = &config.render_material {
            stacks.retain(|id, _| id == name);
            if stacks.is_empty() {
                return Err(format!("缺少视图层材质烘焙结果：{name}").into());
            }
        }
        for (name, stack) in &stacks {
            if (side == 8192) != stack.high_resolution.is_some() {
                return Err(format!("材质 {name} 缺少匹配的原生烘焙输入").into());
            }
        }
        apply_paint_layers(stacks, &mut materials, &meshes, &mut textures)?;
        if !config.glass_surfaces.is_empty() {
            apply_glass_surfaces(&mut scene, &mut materials, &config.glass_surfaces)?;
        }
    }

    let tiled = atlas_source.is_some();
    let atlases = if let Some(data) = atlas_source {
        // The source UV digest was checked above. Only the output copy is remapped.
        let mut model = RegisteredGlb::parse(&data)?;
        if let Some(name) = &config.render_material {
            let slot = paint_material_slot(&materials, name)?;
            udim_delivery::override_slot(&mut model, &mut meshes, slot)?;
        }
        udim_delivery::apply(
            &config.texture_layout, config.render_udim_tiles, config.asset_files.as_ref(), &model,
            &mut scene, &mut meshes, &mut materials, &mut textures,
        )?
    } else {
        Vec::new()
    };
    samplers::restore(&mut scene, &mut materials, &mut textures, &config.texture_layout)?;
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
        if !tiled && result.uv_digest()? != expected {
            return Err("GLB 导出改变了原 UV 或拓扑顺序".into());
        }
    }
    Ok((write(&config.out, &metadata, &textures.binary)?, atlases))
}

fn write_delivered_glb(path: &Path, metadata: &[u8], binary: &[u8]) -> io::Result<String> {
    let lengths = glb_lengths(metadata, binary.len())?;
    let mut file = HashWriter::new(BufWriter::new(File::create_new(path)?));
    write_glb_chunks(&mut file, metadata, binary, lengths)?;
    file.finish()
}

fn apply_glass_surfaces(
    scene: &mut Object,
    materials: &mut [Object],
    surfaces: &HashMap<String, GlassSurface>,
) -> Result<()> {
    let mut used: Vec<String> = field(scene, "extensionsUsed")?.unwrap_or_default();
    for key in ["KHR_materials_transmission", "KHR_materials_ior"] {
        if !used.iter().any(|name| name == key) {
            used.push(key.to_owned());
        }
    }
    for material in materials {
        let Some(name) = field::<String>(material, "name")? else { continue };
        let Some(glass) = surfaces.get(&name) else { continue };
        let ior = glass.ior;
        if glass.ior_map {
            return Err(format!("{name} 使用折射率贴图，GLB 仅支持固定折射率").into());
        }
        if !(1.0..=1000.0).contains(&ior) {
            return Err(format!("{name} 折射率小于 1，GLB 无法保留该折射效果").into());
        }
        let mut ext: Object = field(material, "extensions")?.unwrap_or_default();
        ext.shift_remove("KHR_materials_unlit");
        let transmission = if glass.principled { glass.transmission } else { 1. };
        set(&mut ext, "KHR_materials_transmission", json!({"transmissionFactor":transmission}))?;
        // Both physical variants replace the imported coat and sheen. Only
        // the Principled surface can add either of them back.
        ext.shift_remove("KHR_materials_clearcoat");
        ext.shift_remove("KHR_materials_sheen");
        if glass.principled {
            for (key, enabled, value) in [
                ("KHR_materials_clearcoat",glass.coat>0.,json!({"clearcoatFactor":glass.coat,"clearcoatRoughnessFactor":glass.coat_roughness})),
                ("KHR_materials_sheen",glass.sheen>0.,json!({"sheenColorFactor":[glass.sheen,glass.sheen,glass.sheen],"sheenRoughnessFactor":glass.sheen_roughness}))
            ] {
                if enabled {
                    set(&mut ext,key,value)?;
                    if !used.iter().any(|s|s==key) {used.push(key.to_owned());}
                }
            }
        }
        set(&mut ext, "KHR_materials_ior", json!({"ior":ior}))?;
        let anisotropy = "KHR_materials_anisotropy";
        let film = "KHR_materials_iridescence";
        ext.shift_remove(anisotropy);
        ext.shift_remove(film);
        if glass.anisotropy != 0.0 {
            let turns = glass.anisotropy_rotation + if glass.anisotropy < 0.0 { 0.25 } else { 0.0 };
            set(&mut ext, anisotropy, json!({
                "anisotropyStrength":glass.anisotropy.abs(),
                "anisotropyRotation":turns * std::f64::consts::TAU
            }))?;
            if !used.iter().any(|s| s == anisotropy) { used.push(anisotropy.into()); }
        }
        if glass.film_thickness > 0.0 {
            set(&mut ext, film, json!({
                "iridescenceFactor":1.0, "iridescenceIor":glass.film_ior,
                "iridescenceThicknessMinimum":glass.film_thickness,
                "iridescenceThicknessMaximum":glass.film_thickness
            }))?;
            if !used.iter().any(|s| s == film) { used.push(film.into()); }
        }
        set(material, "extensions", ext)?;
        if glass.principled {continue;}
        set(material, "alphaMode", "OPAQUE")?;
        material.shift_remove("alphaCutoff");
        material.shift_remove("emissiveTexture");
        material.shift_remove("emissiveFactor");
    }
    set(scene, "extensionsUsed", used)?;
    Ok(())
}

fn paint_material_slot(materials: &[Object], name: &str) -> Result<usize> {
    let mut matches = materials.iter().enumerate().filter_map(|(i, material)| {
        (field::<String>(material, "name").ok().flatten().as_deref() == Some(name)).then_some(i)
    });
    match (matches.next(), matches.next()) {
        (Some(index), None) => Ok(index),
        _ => Err(format!("无法唯一定位登记涂装材质：{name}").into()),
    }
}

fn apply_paint_layers(
    stacks: IndexMap<String, Stack>,
    materials: &mut [Object],
    meshes: &[Object],
    textures: &mut Textures,
) -> Result<()> {
    for (name, stack) in stacks {
        let index = paint_material_slot(materials, &name)?;
        let mut present = false;
        for mesh in meshes {
            for part in required::<Vec<Object>>(mesh, "primitives")? {
                if field::<usize>(&part, "material")? == Some(index) {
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
        paint_material(&mut materials[index], textures, &stack)?;
    }
    Ok(())
}

#[cfg(test)]
mod delivery_tests {
    use super::*;

    #[test]
    fn only_an_explicit_coverage_plan_can_discard_an_inactive_image_alpha() -> Result<()> {
        let report = |data: serde_json::Value| -> Result<bool> {
            let report: Report = serde_json::from_value(data)?;
            Ok(Stack::from_report(&report, Path::new("."), &active_channels(&report))
                .has_coverage_plan)
        };
        let files = json!({"f_16xl_BaseColor.png": "color", "f_16xl_alpha.png": "alpha"});
        assert!(report(json!({"activeChannels": ["color"], "files": files}))?);
        assert!(!report(json!({"files": files}))?);
        assert!(!report(json!({
            "activeChannels": ["color"], "files": {"f_16xl_BaseColor.png": "color"}
        }))?);
        let patch: Stack = serde_json::from_value(json!({
            "activeChannels": ["color"], "maps": {}
        }))?;
        assert!(!patch.has_coverage_plan);
        Ok(())
    }

    #[test]
    fn glass_replaces_imported_coat_and_sheen_only_on_edited_slots() {
        let mut scene = Object::new();
        let ext = json!({
            "KHR_materials_clearcoat":{"clearcoatFactor":0.6},
            "KHR_materials_sheen":{"sheenColorFactor":[1,0.5,0],"sheenRoughnessFactor":0.75}
        });
        let mut materials = ["Glass", "Other"].map(|name| {
            let mut mat = Object::new();
            set(&mut mat, "name", name).unwrap();
            set(&mut mat, "extensions", &ext).unwrap();
            mat
        });
        let surfaces = serde_json::from_value(json!({
            "Glass":{"ior":2.2,"iorMap":false,"anisotropy":-0.5,"anisotropyRotation":0.125,
                     "filmThickness":450,"filmIor":1.45}
        })).unwrap();
        apply_glass_surfaces(&mut scene, &mut materials, &surfaces).unwrap();
        let glass = field::<serde_json::Value>(&materials[0], "extensions").unwrap().unwrap();
        assert!(glass.get("KHR_materials_clearcoat").is_none());
        assert!(glass.get("KHR_materials_sheen").is_none());
        assert_eq!(glass["KHR_materials_iridescence"]["iridescenceThicknessMaximum"], 450.0);
        assert_eq!(glass["KHR_materials_anisotropy"]["anisotropyStrength"], 0.5);
        assert_eq!(field(&materials[1], "extensions").unwrap(), Some(ext));
    }

    #[test]
    fn duplicate_generated_maps_share_an_index_without_leaving_bytes() {
        let mut textures = Textures {
            binary: vec![7, 8, 9],
            views: vec![],
            images: vec![],
            textures: vec![],
            generated: HashMap::new(),
            side: 4096,
        };
        let red = |_| [255, 0, 0, 255];
        let first = textures.png("A", [2, 2], false, red).unwrap();
        let before = textures.binary.clone();
        let second = textures.png("B", [2, 2], false, red).unwrap();
        assert_eq!(first, second);
        assert_eq!(textures.binary, before);
        let changed = textures
            .png("C", [2, 2], false, |i| [255, i as u8, 0, 255])
            .unwrap();
        assert_ne!(first, changed);
        assert_eq!(textures.images.len(), 2);
        assert_eq!(textures.views.len(), 2);
        assert_eq!(textures.textures.len(), 2);
    }
}
