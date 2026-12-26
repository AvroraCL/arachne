//! Project a PNG into a secondary material's original UV space.

use crate::color_pixels::{unit_byte, LINEAR_BYTES, SRGB_BYTES};
use crate::document_png::{encode, png_asset_rgba};
use crate::glb_surface_cache::{load_surface, Modeling, SurfaceSettings, ATLAS};
use crate::mesh_vectors::{difference, dot, Point};
use crate::model_transform::Step;
use crate::projector::{MixedVisibility, ProjectionLimits};
use crate::registered_glb::RegisteredGlb;
use crate::registration_atlas::rasterize;
use crate::sampling::sample_clamped_document_rgba;
use crate::transfer::select_transfer;
use serde::Deserialize;
use serde_json::value::RawValue;
use std::{fs, path::{Path, PathBuf}};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Deserialize)]
struct Config {
    model: PathBuf,
    steps: Vec<Step>,
    name: String,
    projector: Projector,
    image: PathBuf,
    output: PathBuf,
}

#[derive(Deserialize)]
struct Projector {
    center: Point,
    normal: [f32; 3],
    up: [f32; 3],
    size: f32,
    depth: f32,
    rotation: f64,
    #[serde(flatten)]
    limits: ProjectionLimits,
}

fn cross(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

fn unit(vector: [f32; 3]) -> Result<[f32; 3]> {
    let length = vector.into_iter().map(|value| value * value).sum::<f32>().sqrt();
    if length <= 1e-8 || !length.is_finite() { return Err("三维投影变换无效".into()); }
    Ok(vector.map(|value| value / length))
}

impl Projector {
    fn basis(&self, [width, height]: [usize; 2]) -> Result<[[f32; 3]; 3]> {
        if !self.center.iter().all(|value| value.is_finite()) ||
            !(0.02..=40.0).contains(&self.size) || !(0.005..=15.0).contains(&self.depth) ||
            !(-36000.0..=36000.0).contains(&self.rotation) {
            return Err("三维投影变换无效".into());
        }
        let normal = unit(self.normal)?;
        let right = unit(cross(self.up, normal))?;
        let up = cross(normal, right);
        let (sin, cos) = self.rotation.to_radians().sin_cos();
        let (sin, cos) = (sin as f32, cos as f32);
        let largest = width.max(height) as f32;
        let dx = self.size * width as f32 / largest;
        let dy = self.size * height as f32 / largest;
        Ok([std::array::from_fn(|i| (right[i] * cos + up[i] * sin) / dx),
            std::array::from_fn(|i| -(up[i] * cos - right[i] * sin) / dy), normal])
    }
}

pub fn project_source_material_mark(config: &Path) -> Result<()> {
    project_mark(config).map(drop)
}

pub fn prepare_source_material_mark(config: &Path) -> Result<crate::asset_png::Asset> {
    let output = project_mark(config)?;
    let folder = config.parent().ok_or("标记贴图暂存路径无效")?;
    crate::asset_png::stage_project_png(&output, folder)
}

fn project_mark(config: &Path) -> Result<PathBuf> {
    #[derive(Deserialize)]
    struct Scene { materials: Vec<Material> }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Material {
        name: Option<String>,
        #[serde(default)]
        pbr_metallic_roughness: Pbr,
    }
    #[derive(Default, Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Pbr { base_color_texture: Option<Box<RawValue>> }

    let Config { model, steps, name, projector, image, output } = serde_json::from_slice(&fs::read(config)?)?;
    let data = fs::read(model)?;
    let model = RegisteredGlb::parse(&data)?;
    let scene: Scene = serde_json::from_slice(model.metadata)?;
    let slot = scene.materials.iter().find(|material| material.name.as_deref() == Some(&name))
        .ok_or("模型中没有此附属材质")?;
    if slot.pbr_metallic_roughness.base_color_texture.is_some() {
        return Err("附属材质标记当前支持纯色底材".into());
    }
    let (size, pixels) = png_asset_rgba(&fs::read(image)?, false)?;
    let basis = projector.basis(size)?;
    let window = projector.limits.window(projector.depth).ok_or("三维投影范围无效")?;
    let modeling = (!steps.is_empty()).then_some(Modeling { steps });
    let (surface, labels) = load_surface(&model, modeling, &SurfaceSettings::default())?;
    let material = *labels.get(name.as_str()).ok_or("目标材质没有可烘焙的 UV 像素")?;
    let selected: Vec<_> = surface.materials.iter().enumerate()
        .filter_map(|(face, &slot)| (slot == material).then_some(face as i32)).collect();
    let atlas = rasterize(&surface.positions, &surface.uv, &surface.protected, &selected, ATLAS, None)?;

    let normal = basis[2].map(f64::from);
    let facing: Vec<_> = surface.normals.iter().map(|&face| dot(face, normal) > window.cutoff).collect();
    let center = projector.center.map(|value| value as f32);
    let radius = projector.size + window.reach();
    let mut samples = Vec::new();
    for (id, &owner) in atlas.owner.iter().enumerate() {
        if owner < 0 || !facing[owner as usize] || atlas.collision[id] != 0 || atlas.protected[id] != 0 {
            continue;
        }
        let [x, y, z] = std::array::from_fn(|i| atlas.xyz[id][i] - center[i]);
        if x.abs() > radius || y.abs() > radius || z.abs() > radius { continue; }
        // The registered atlas keeps f32 texel centers while geometry used
        // for occlusion retains its original f64 precision.
        let point = basis.map(|[a, b, c]| x * a + y * b + z * c);
        if window.inside(point) { samples.push((id, point)); }
    }
    drop(atlas);
    if samples.is_empty() { return Err("标记没有命中可见且 UV 独立的材质表面".into()); }
    let basis = basis.map(|axis| axis.map(f64::from));
    let center = center.map(f64::from);
    let triangles = surface.positions.iter().map(|triangle| triangle.map(|point| {
        let offset = difference(point, center);
        basis.map(|axis| dot(offset, axis))
    }));
    let visibility = MixedVisibility::new(triangles, samples.len());
    let srgb = &*SRGB_BYTES;
    let encode_rgb = select_transfer::<true>(1);
    let mut png = vec![[0u8; 4]; ATLAS * ATLAS];
    let (mut visible, mut has_coverage) = (false, false);
    for (id, [x, y, z]) in samples {
        if !visibility.visible_until([x, y, z], f64::from(window.ceiling)) { continue; }
        visible = true;
        let (rgb, alpha) = sample_clamped_document_rgba(&pixels, size, [x + 0.5, y + 0.5], srgb, &LINEAR_BYTES);
        let [r, g, b] = encode_rgb(rgb, [0.; 3], false).map(unit_byte);
        let a = unit_byte(alpha);
        has_coverage |= a != 0;
        let row = ATLAS - 1 - id / ATLAS;
        png[row * ATLAS + id % ATLAS] = [r, g, b, a];
    }
    if !visible { return Err("标记没有命中可见且 UV 独立的材质表面".into()); }
    if !has_coverage { return Err("标记的可见部分全透明".into()); }
    let mut info = png::Info::with_size(ATLAS as u32, ATLAS as u32);
    info.color_type = png::ColorType::Rgba;
    fs::write(&output, encode(info, false, |y| png[y * ATLAS..(y + 1) * ATLAS].as_flattened())?)?;
    Ok(output)
}
