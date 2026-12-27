//! Convert embedded GLB material maps to the paint stack's UV0 PNG assets.

use crate::glb_image::Image;
use crate::glb_registration::{import_paint, ImportedPaint};
use crate::registered_glb::{with_registered_resources, GlbBinary};
use indexmap::IndexMap;
use png::{ColorType, DeflateCompression, Encoder, Filter};
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use std::fs::{self, File};
use std::io::{BufReader, BufWriter, Write};
use std::path::{Path, PathBuf};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const UV_ERROR: &str = "所选材质的源贴图使用其他 UV 通道。请转换到 TEXCOORD_0，或关闭「保留源贴图」";
const REF_ERROR: &str = "GLB 引用超出范围";
const VALUE_ERROR: &str = "GLB 源材质贴图含有无效数值";
const MAP_SIDE: usize = 4096;

mod base;
mod dimensions;
mod direct;
pub use dimensions::embedded_map_sizes;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Config {
    input: PathBuf,
    name: String,
    #[serde(flatten)]
    options: Options,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Options {
    out: PathBuf,
    #[serde(default)]
    overrides: Overrides,
    #[serde(default)]
    all_channels: bool,
    base_path: Option<PathBuf>,
}

#[derive(Deserialize)]
struct SlotConfig {
    input: PathBuf,
    out: PathBuf,
    slots: Vec<Slot>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Slot {
    name: String,
    layer_id: String,
    #[serde(default)]
    overrides: Overrides,
}

#[derive(Serialize)]
#[serde(untagged)]
pub enum SlotMaps {
    Editable { directory: usize, paint: ImportedPaint },
    Retained { #[serde(rename = "sourceOnly")] source_only: bool },
}

#[derive(Default, Deserialize)]
struct Overrides {
    color: Option<String>,
    metallic: Option<f64>,
    roughness: Option<f64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Document<'a> {
    #[serde(borrow)]
    materials: Vec<&'a RawValue>,
    #[serde(default, borrow)]
    meshes: Vec<&'a RawValue>,
    #[serde(default)]
    textures: Vec<Texture>,
    #[serde(default)]
    images: Vec<EmbeddedImage>,
    #[serde(default)]
    buffer_views: Vec<View>,
    #[serde(default)]
    samplers: Vec<Sampler>,
}

#[derive(Deserialize)]
struct Named {
    name: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Material {
    #[serde(default)]
    pbr_metallic_roughness: Pbr,
    #[serde(default)]
    emissive_factor: [f32; 3],
    emissive_texture: Option<TextureInfo>,
    normal_texture: Option<TextureInfo>,
    occlusion_texture: Option<TextureInfo>,
    alpha_mode: Option<String>,
    #[serde(default)]
    extensions: MaterialExtensions,
}

#[derive(Default, Deserialize)]
struct MaterialExtensions {
    #[serde(rename = "KHR_materials_emissive_strength")]
    emissive_strength: Option<Emission>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Emission {
    #[serde(default = "one")]
    emissive_strength: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Pbr {
    #[serde(default = "white")]
    base_color_factor: [f32; 4],
    #[serde(default = "one")]
    metallic_factor: f64,
    #[serde(default = "one")]
    roughness_factor: f64,
    base_color_texture: Option<TextureInfo>,
    metallic_roughness_texture: Option<TextureInfo>,
}

impl Default for Pbr {
    fn default() -> Self {
        Self { base_color_factor: white(), metallic_factor: 1.0, roughness_factor: 1.0,
            base_color_texture: None, metallic_roughness_texture: None }
    }
}

fn white() -> [f32; 4] { [1.0; 4] }
fn one() -> f64 { 1.0 }

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TextureInfo {
    index: usize,
    #[serde(default)]
    tex_coord: usize,
    #[serde(default = "one")]
    scale: f64,
    #[serde(default = "one")]
    strength: f64,
    #[serde(default)]
    extensions: InfoExtensions,
}

#[derive(Default, Deserialize)]
struct InfoExtensions {
    #[serde(rename = "KHR_texture_transform")]
    transform: Option<Transform>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Transform {
    #[serde(default)]
    offset: [f64; 2],
    #[serde(default = "unit")]
    scale: [f64; 2],
    #[serde(default)]
    rotation: f64,
    tex_coord: Option<usize>,
}

fn unit() -> [f64; 2] { [1.0; 2] }

impl Default for Transform {
    fn default() -> Self {
        Self { offset: [0.0; 2], scale: unit(), rotation: 0.0, tex_coord: None }
    }
}

#[derive(Deserialize)]
struct Texture {
    source: Option<usize>,
    sampler: Option<usize>,
    #[serde(default)]
    extensions: TextureExtensions,
}

#[derive(Default, Deserialize)]
pub(crate) struct TextureExtensions {
    #[serde(rename = "EXT_texture_webp")]
    webp: Option<Webp>,
}

impl TextureExtensions {
    // The core source is the fallback for readers without WebP support.
    pub(crate) fn image_source(&self, fallback: Option<usize>) -> Option<usize> {
        self.webp.as_ref().map(|ext| ext.source).or(fallback)
    }
}

#[derive(Deserialize)]
struct Webp { source: usize }

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EmbeddedImage { buffer_view: usize }

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct View {
    #[serde(default)]
    buffer: usize,
    #[serde(default)]
    byte_offset: usize,
    byte_length: usize,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Sampler {
    #[serde(default = "repeat")]
    wrap_s: u32,
    #[serde(default = "repeat")]
    wrap_t: u32,
    mag_filter: Option<u32>,
}

fn repeat() -> u32 { 10497 }

#[test]
fn repeat_respects_explicit_axis_clamping_and_untextured_materials() {
    let source = br#"{"materials":[{},{"pbrMetallicRoughness":{"baseColorTexture":{"index":0}}},
        {"pbrMetallicRoughness":{"baseColorTexture":{"index":1}}}],
        "textures":[{},{"sampler":0}],"samplers":[{"wrapS":33071}]}"#;
    assert_eq!(repeat_axes(source).unwrap(), [[false,false],[true,true],[false,true]]);
}

// A material without a source image may instead be authored as UDIM.
// Only the sampler for the imported UV0 image authorizes periodic coverage.
pub(crate) fn repeat_axes(metadata: &[u8]) -> Result<Vec<[bool; 2]>> {
    #[derive(Deserialize, Default)]
    struct Maps {
        #[serde(default)]
        materials: Vec<serde_json::Value>,
        #[serde(default)]
        textures: Vec<serde_json::Value>,
        #[serde(default)]
        samplers: Vec<Sampler>,
    }
    let doc: Maps = serde_json::from_slice(metadata)?;
    Ok(doc.materials.iter().map(|m| {
        let info = &m["pbrMetallicRoughness"]["baseColorTexture"];
        // A repeat opt-in applies only to slots without a source sampler.
        if info.is_null() && m["extras"]["arachneRepeatUV"] == true { return [true; 2]; }
        let Some(texture) = info["index"].as_u64().and_then(|i| doc.textures.get(i as usize)) else {
            return [false; 2];
        };
        let set = info["extensions"]["KHR_texture_transform"]["texCoord"].as_u64()
            .or_else(|| info["texCoord"].as_u64()).unwrap_or(0);
        if set != 0 { return [false; 2]; }
        let sampler = match texture["sampler"].as_u64() {
            None => Sampler::default(),
            Some(i) => match doc.samplers.get(i as usize) {
                Some(s) => *s,
                None => return [false; 2],
            }
        };
        [sampler.wrap_s == repeat(), sampler.wrap_t == repeat()]
    }).collect())
}

impl Default for Sampler {
    fn default() -> Self {
        Self { wrap_s: repeat(), wrap_t: repeat(), mag_filter: None }
    }
}

impl Document<'_> {
    fn image_range(&self, texture: &Texture) -> Result<std::ops::Range<usize>> {
        let index = texture.extensions.image_source(texture.source)
            .ok_or("所选材质含有无法读取的压缩贴图。请导出为 PNG／JPEG，或关闭「保留源贴图」")?;
        let image = self.images.get(index).ok_or(REF_ERROR)?;
        let view = self.buffer_views.get(image.buffer_view).ok_or(REF_ERROR)?;
        let start = view.byte_offset;
        let end = start.checked_add(view.byte_length).filter(|_| view.buffer == 0)
            .ok_or("GLB 内嵌贴图数据越界")?;
        Ok(start..end)
    }
}

#[derive(Clone, Copy)]
enum Layer {
    Color([f32; 3]),
    Alpha(f32),
    Metallic(f64),
    Roughness(f64),
    Normal(f64),
    Ao(f64),
    Emission([f32; 3], f64),
}

impl Layer {
    fn name(self) -> &'static str {
        match self {
            Self::Color(_) => "color",
            Self::Alpha(_) => "alpha",
            Self::Metallic(_) => "metallic",
            Self::Roughness(_) => "roughness",
            Self::Normal(_) => "normal",
            Self::Ao(_) => "ao",
            Self::Emission(..) => "emission",
        }
    }

    fn rgb(self) -> bool {
        matches!(self, Self::Color(_) | Self::Normal(_) | Self::Emission(..))
    }

    fn direct(self, [r, g, b, a]: [f32; 4]) -> Result<[u8; 3]> {
        let values = match self {
            Self::Color(f) => rgb([r, g, b], f, |pixel, factor| encode32(pixel * factor)),
            Self::Emission(f, strength) => rgb([r, g, b], f, |pixel, factor| encode32(pixel * factor * strength as f32)),
            Self::Alpha(f) => [a * f; 3],
            Self::Metallic(f) => [b * f as f32; 3],
            Self::Roughness(f) => [g * f as f32; 3],
            Self::Ao(f) => [1.0 + f as f32 * (r - 1.0); 3],
            Self::Normal(f) => {
                let f = f as f32;
                let [x, y, z] = [(r * 2.0 - 1.0) * f, (g * 2.0 - 1.0) * f, b * 2.0 - 1.0];
                let length = (x * x + y * y + z * z).sqrt();
                if !length.is_finite() { return Err(VALUE_ERROR.into()); }
                let normal = if length > 1e-8 { [x / length, y / length, z / length] } else { [0.0, 0.0, 1.0] };
                return pack64(normal.map(|v| f64::from(v) * 0.5 + 0.5));
            }
        };
        if !values.iter().all(|v| v.is_finite()) { return Err(VALUE_ERROR.into()); }
        Ok(values.map(|v| (v.clamp(0.0, 1.0) * 255.0).round_ties_even() as u8))
    }

    fn filtered(self, [r, g, b, a]: [f64; 4]) -> Result<[u8; 3]> {
        let values = match self {
            Self::Color(f) => rgb([r, g, b], f, |pixel, factor| encode64(pixel * f64::from(factor))),
            Self::Emission(f, strength) => rgb([r, g, b], f, |pixel, factor| encode64(pixel * f64::from(factor) * strength)),
            Self::Alpha(f) => [a * f64::from(f); 3],
            Self::Metallic(f) => [b * f; 3],
            Self::Roughness(f) => [g * f; 3],
            Self::Ao(f) => [1.0 + f * (r - 1.0); 3],
            Self::Normal(f) => {
                let [x, y, z] = [(r * 2.0 - 1.0) * f, (g * 2.0 - 1.0) * f, b * 2.0 - 1.0];
                let length = (x * x + y * y + z * z).sqrt();
                if !length.is_finite() { return Err(VALUE_ERROR.into()); }
                let normal = if length > 1e-8 { [x / length, y / length, z / length] } else { [0.0, 0.0, 1.0] };
                normal.map(|v| v * 0.5 + 0.5)
            }
        };
        pack64(values)
    }
}

// Reuse the same normal convention and tie rounding when a delivery atlas
// must bake source scale into unpainted cells next to authored normals.
pub(crate) fn scaled_normal(pixel: [u8; 4], scale: f64) -> Result<[u8; 3]> {
    Layer::Normal(scale).direct(pixel.map(|v| f32::from(v) / 255.))
}

fn rgb<T: Copy>(pixels: [T; 3], factors: [f32; 3], apply: impl Fn(T, f32) -> T) -> [T; 3] {
    std::array::from_fn(|i| apply(pixels[i], factors[i]))
}

fn pack64(values: [f64; 3]) -> Result<[u8; 3]> {
    if !values.iter().all(|v| v.is_finite()) { return Err(VALUE_ERROR.into()); }
    Ok(values.map(|v| (v.clamp(0.0, 1.0) * 255.0).round_ties_even() as u8))
}

fn decode32(v: f32) -> f32 { if v <= 0.04045 { v / 12.92 } else { ((v + 0.055) / 1.055).powf(2.4) } }
fn encode32(v: f32) -> f32 {
    let v = v.clamp(0.0, 1.0);
    if v <= 0.0031308 { v * 12.92 } else { 1.055 * v.powf(1.0 / 2.4) - 0.055 }
}
fn encode64(v: f64) -> f64 {
    let v = v.clamp(0.0, 1.0);
    if v <= 0.0031308 { v * 12.92 } else { 1.055 * v.powf(1.0 / 2.4) - 0.055 }
}

fn wrap(index: i64, size: usize, mode: u32) -> usize {
    let size = size as i64;
    (match mode {
        10497 => index.rem_euclid(size),
        33648 => {
            let at = index.rem_euclid(2 * size);
            at.min(2 * size - 1 - at)
        }
        _ => index.clamp(0, size - 1),
    }) as usize
}

struct MapWriter {
    layer: Layer,
    png: png::StreamWriter<'static, BufWriter<File>>,
    row: Vec<u8>,
}

impl MapWriter {
    fn new(layer: Layer, size: [usize; 2], output: &Path) -> Result<Self> {
        let file = File::create(output.join(format!("{}.png", layer.name())))?;
        let mut encoder = Encoder::new(BufWriter::new(file), size[0] as u32, size[1] as u32);
        encoder.set_color(if layer.rgb() { ColorType::Rgb } else { ColorType::Grayscale });
        encoder.set_filter(Filter::Adaptive);
        encoder.set_deflate_compression(DeflateCompression::Level(3));
        let png = encoder.write_header()?.into_stream_writer()?;
        Ok(Self { layer, png, row: Vec::with_capacity(size[0] * if layer.rgb() { 3 } else { 1 }) })
    }

    fn push(&mut self, pixels: [u8; 3]) { self.row.extend_from_slice(&pixels[..if self.layer.rgb() { 3 } else { 1 }]); }
    fn flush_row(&mut self) -> Result<()> { self.png.write_all(&self.row)?; self.row.clear(); Ok(()) }
}

fn maps_for_texture(
    doc: &Document<'_>, bin: &mut GlbBinary, info: &TextureInfo, layers: &[Layer], color: bool, out: &Path,
) -> Result<()> {
    let fallback = Transform::default();
    let transform = info.extensions.transform.as_ref().unwrap_or(&fallback);
    if transform.tex_coord.unwrap_or(info.tex_coord) != 0 { return Err(UV_ERROR.into()); }
    if !transform.offset.into_iter().chain(transform.scale).chain([transform.rotation]).all(|x| x.abs() < 1e6) {
        return Err("GLB 源贴图的 UV 变换无效".into());
    }
    let texture = doc.textures.get(info.index).ok_or(REF_ERROR)?;
    let sampler = texture.sampler.map(|index| doc.samplers.get(index).copied().ok_or(REF_ERROR))
        .transpose()?.unwrap_or_default();
    if ![sampler.wrap_s, sampler.wrap_t].iter().all(|mode| [10497, 33648, 33071].contains(mode)) {
        return Err("GLB 源贴图的采样器无效".into());
    }
    let bytes = bin.read_image(doc.image_range(texture)?)?;
    if transform.identity() && direct::write_png(&bytes, layers, out)? {
        return Ok(());
    }
    let image = Image::decode(&bytes)?;
    drop(bytes);
    let [width, height] = image.size;
    let size = dimensions::converted_size(transform, image.size);
    if transform.identity() && size == image.size {
        return direct::write_image(&image, layers, out);
    }
    fs::create_dir_all(out)?;
    let mut writers = layers.iter().map(|&layer| MapWriter::new(layer, size, out)).collect::<Result<Vec<_>>>()?;
    let lut: [f32; 256] = std::array::from_fn(|byte| decode32(byte as f32 / 255.0));
    let value = |x, y| {
        let [r, g, b, a] = image.pixel(x, y);
        if color { [lut[r as usize], lut[g as usize], lut[b as usize], f32::from(a) / 255.0] }
        else { [r, g, b, a].map(|v| f32::from(v) / 255.0) }
    };
    let c = transform.rotation.cos() as f32;
    let s = transform.rotation.sin() as f32;
    let [su, sv] = transform.scale.map(|v| v as f32);
    let [du, dv] = transform.offset.map(|v| v as f32);
    let [out_w, out_h] = size;
    let columns: Vec<_> = (0..out_w).map(|i| ((i as f32 + 0.5) / out_w as f32) * su).collect();
    for y in 0..out_h {
        let v = ((y as f32 + 0.5) / out_h as f32) * sv;
        for &u in &columns {
            let tx = (c * u - s * v + du) * width as f32 - 0.5;
            let ty = (s * u + c * v + dv) * height as f32 - 0.5;
            let wrap_x = |x| wrap(x, width, sampler.wrap_s);
            let wrap_y = |y| wrap(y, height, sampler.wrap_t);
            if sampler.mag_filter == Some(9728) {
                let value = value(wrap_x((tx + 0.5).floor() as i64), wrap_y((ty + 0.5).floor() as i64));
                for writer in &mut writers { writer.push(writer.layer.direct(value)?); }
            } else {
                let (ix, iy) = (tx.floor() as i64, ty.floor() as i64);
                let (fx, fy) = (f64::from(tx) - ix as f64, f64::from(ty) - iy as f64);
                let (x0, x1, y0, y1) = (wrap_x(ix), wrap_x(ix + 1), wrap_y(iy), wrap_y(iy + 1));
                let [a, b, c, d] = [value(x0,y0), value(x1,y0), value(x0,y1), value(x1,y1)];
                let value = std::array::from_fn(|i| {
                    (f64::from(a[i]) * (1.0 - fx) + f64::from(b[i]) * fx) * (1.0 - fy)
                        + (f64::from(c[i]) * (1.0 - fx) + f64::from(d[i]) * fx) * fy
                });
                for writer in &mut writers { writer.push(writer.layer.filtered(value)?); }
            }
        }
        for writer in &mut writers { writer.flush_row()?; }
    }
    for writer in writers { writer.png.finish()?; }
    Ok(())
}

fn color_override(value: &str) -> Result<[f32; 3]> {
    let hex = value.strip_prefix('#').filter(|v| v.len() == 6 && v.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or("GLB 源材质颜色无效")?;
    Ok([0, 2, 4].map(|i| {
        let v = f64::from(u8::from_str_radix(&hex[i..i + 2], 16).unwrap()) / 255.0;
        (if v <= 0.04045 { v / 12.92 } else { ((v + 0.055) / 1.055).powf(2.4) }) as f32
    }))
}

pub fn extract_glb_texture_maps(path: &Path) -> Result<Vec<&'static str>> {
    let config: Config = serde_json::from_reader(BufReader::new(File::open(path)?))?;
    with_registered_resources(&config.input, |metadata, plan, binary| {
        let doc: Document<'_> = serde_json::from_slice(metadata)?;
        let Some(named) = find_material(&doc, &config.name) else {
            if config.options.all_channels && config.name == "(none)" &&
                plan.primitives.iter().any(|part| part.material < 0)
            {
                return Ok(Vec::new());
            }
            return Err("找不到指定的 GLB 源材质".into());
        };
        convert_maps(&doc, binary, named, config.options)
    })
}

fn find_material<'a>(doc: &Document<'a>, name: &str) -> Option<&'a RawValue> {
    doc.materials.iter().copied().find(|raw| serde_json::from_str::<Named>(raw.get())
        .is_ok_and(|material| material.name.as_deref() == Some(name)))
}

pub fn seed_glb_slot_maps(config_file: &Path) -> Result<IndexMap<String, SlotMaps>> {
    let config: SlotConfig = serde_json::from_reader(BufReader::new(File::open(config_file)?))?;
    with_registered_resources(&config.input, |metadata, _, binary| {
        let doc: Document<'_> = serde_json::from_slice(metadata)?;
        let mut result = IndexMap::new();
        for (directory, slot) in config.slots.into_iter().enumerate() {
            let material = find_material(&doc, &slot.name).ok_or("找不到指定的 GLB 源材质")?;
            let out = config.out.join(directory.to_string());
            let channels = convert_maps(&doc, binary, material, Options {
                out: out.clone(), overrides: slot.overrides, all_channels: true, base_path: None,
            })?;
            // Normal, AO and emission maps on a secondary UV set are retained on
            // the source mesh. There is no UV0 bitmap to seed in this case.
            if channels.is_empty() {
                let original: Material = serde_json::from_str(material.get())?;
                original.check_retained(doc.textures.len())?;
                result.insert(slot.name, SlotMaps::Retained { source_only: true });
                continue;
            }
            // The host supplies the effective base from the edited project revision.
            let paint = import_paint(&out, &slot.layer_id, &channels, (), Some(&slot.name))?;
            result.insert(slot.name, SlotMaps::Editable { directory, paint });
        }
        Ok(result)
    })
}

pub(crate) fn registration_maps(
    metadata: &[u8],
    binary: &mut GlbBinary,
    index: isize,
    output: &Path,
    base: &Path,
) -> Result<Vec<&'static str>> {
    let Ok(index) = usize::try_from(index) else { return Ok(Vec::new()) };
    let doc: Document<'_> = serde_json::from_slice(metadata)?;
    let material = doc.materials.get(index).ok_or("找不到指定的 GLB 源材质")?;
    convert_maps(&doc, binary, material, Options {
        out: output.to_owned(), overrides: Overrides::default(), all_channels: true,
        base_path: Some(base.to_owned()),
    })
}

impl Material {
    fn check_retained(&self, textures: usize) -> Result<()> {
        // UV1 inputs stay attached to the registered material. The delivery
        // and viewport bindings suppress unedited UV0 defaults for these maps.
        let pbr = &self.pbr_metallic_roughness;
        let retained = [&self.normal_texture, &self.occlusion_texture, &self.emissive_texture,
            &pbr.base_color_texture, &pbr.metallic_roughness_texture];
        if retained.iter().all(|info| info.is_none())
            || retained.into_iter().flatten().any(|info| info.index >= textures) {
            return Err(REF_ERROR.into());
        }
        Ok(())
    }

    fn paint_emission(&self) -> Option<(&TextureInfo, f64)> {
        let info = self.emissive_texture.as_ref()?;
        let strength = self.extensions.emissive_strength.as_ref().map_or(1.0, |ext| ext.emissive_strength);
        let peak = self.emissive_factor.into_iter().reduce(f32::max).unwrap();
        (f64::from(peak) * strength <= 1.0).then_some((info, strength))
    }
}

fn convert_maps(doc: &Document<'_>, binary: &mut GlbBinary, material: &RawValue, config: Options) -> Result<Vec<&'static str>> {
    let slot = doc.materials.iter().position(|raw| std::ptr::eq(*raw, material));
    let material: Material = serde_json::from_str(material.get())?;
    let [r, g, b, a] = material.pbr_metallic_roughness.base_color_factor;
    let color = config.overrides.color.as_deref().map(color_override).transpose()?.unwrap_or([r, g, b]);
    let metallic = config.overrides.metallic.unwrap_or(material.pbr_metallic_roughness.metallic_factor);
    let roughness = config.overrides.roughness.unwrap_or(material.pbr_metallic_roughness.roughness_factor);
    let mut output = Vec::new();
    let mut convert = |info: Option<&TextureInfo>, layers: &[Layer], color| -> Result<()> {
        if let Some(info) = info {
            // The paint stack targets UV0. Keep secondary maps on their original
            // glTF material instead of silently baking their pixels onto UV0.
            let set = info.extensions.transform.as_ref().and_then(|v| v.tex_coord).unwrap_or(info.tex_coord);
            if set != 0 {
                if info.index >= doc.textures.len() { return Err(REF_ERROR.into()); }
                let key = format!("TEXCOORD_{set}");
                let mut found = false;
                for raw in &doc.meshes {
                    let mesh: serde_json::Value = serde_json::from_str(raw.get())?;
                    for part in mesh["primitives"].as_array().into_iter().flatten() {
                        if part["material"].as_u64().map(|v|v as usize) == slot {
                            if !part["attributes"][&key].is_u64() { return Err(UV_ERROR.into()); }
                            found = true;
                        }
                    }
                }
                if !found { return Err(UV_ERROR.into()); }
                return Ok(());
            }
            maps_for_texture(doc, binary, info, layers, color, &config.out)?;
            output.extend(layers.iter().map(|layer| layer.name()));
        }
        Ok(())
    };
    let rgba = [Layer::Color(color), Layer::Alpha(a)];
    let alpha = material.alpha_mode.as_deref().is_some_and(|mode| mode != "OPAQUE");
    convert(material.pbr_metallic_roughness.base_color_texture.as_ref(), &rgba[..if alpha { 2 } else { 1 }], true)?;
    convert(material.pbr_metallic_roughness.metallic_roughness_texture.as_ref(),
        &[Layer::Metallic(metallic), Layer::Roughness(roughness)], false)?;
    if config.all_channels {
        if let Some(info) = &material.normal_texture { convert(Some(info), &[Layer::Normal(info.scale)], false)?; }
        if let Some(info) = &material.occlusion_texture { convert(Some(info), &[Layer::Ao(info.strength)], false)?; }
        if let Some((info, strength)) = material.paint_emission() {
            convert(Some(info), &[Layer::Emission(material.emissive_factor, strength)], true)?;
        }
    }
    if let Some(base) = config.base_path.filter(|_| output.contains(&"color")) {
        base::write(&config.out.join("color.png"), &base)?;
    }
    Ok(output)
}
