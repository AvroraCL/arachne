//! Bake mesh maps from the registered UV samples used by material painting.

use crate::document_png::encode;
use crate::glb_surface_cache::{member, ATLAS};
use crate::material_mask::{bake_mesh_atlases, crease_angles};
use crate::mesh_ids::{object_id_palette, vertex_id_palette};
use crate::projector::bake_ao_atlas;
use crate::registration_cache::CacheReader;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{fs, path::{Path, PathBuf}};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
type Point = [f32; 3];
type Triangle = [Point; 3];
const FACE_MISMATCH: &str = "三维表面与原 UV 登记的三角形不一致";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Config {
    source: Source,
    resolution: usize,
    id_source: IdSource,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum IdSource { Material, Object, Vertex }

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Source {
    cache_run: PathBuf,
    bundle: PathBuf,
    material: String,
    format: Option<String>,
    review_source: Option<PathBuf>,
}

#[derive(Deserialize)]
struct Report {
    uv_unchanged: bool,
    materials: Vec<Material>,
}

#[derive(Deserialize)]
struct Material { name: String, file: String }

pub(crate) struct BakeUv {
    pub(crate) side: usize,
    pub(crate) ids: Vec<i32>,
    pub(crate) owners: Vec<i32>,
    pub(crate) points: Vec<Point>,
}

impl BakeUv {
    pub(crate) fn png_index(&self, id: usize) -> usize {
        (self.side - 1 - id / self.side) * self.side + id % self.side
    }

    fn read(source: &Source, side: usize) -> Result<Self> {
        let report: Report = serde_json::from_slice(&fs::read(source.cache_run.join("geometry_report.json"))?)?;
        if !report.uv_unchanged { return Err("登记缓存未通过原 UV 校验".into()); }
        let slot = report.materials.iter().find(|slot| slot.name == source.material)
            .ok_or("登记缓存缺少当前材质的原 UV")?;
        let mapping = source.cache_run.join("mapping").join(format!("{}.npz", member(&slot.file)?));
        let mut cache = CacheReader::open(&mapping)?;
        let step = ATLAS / side;
        let grid = [Some(ATLAS); 2];
        let owners = cache.array::<i32>("owner", &grid, step)?;
        let protected = cache.array::<u8>("protected", &grid, step)?;
        let overlap = cache.array::<u8>("collision", &grid, step)?;
        let ids: Vec<_> = owners.iter().zip(protected).zip(overlap).enumerate()
            .filter_map(|(id, ((&face, protected), overlap))|
                (face >= 0 && protected == 0 && overlap == 0).then_some(id as i32)).collect();
        if ids.is_empty() { return Err("当前分辨率没有可烘焙的有效 UV 像素".into()); }
        let points = cache.array("xyz", &[Some(ATLAS), Some(ATLAS), Some(3)], step)?;
        Ok(Self { side, ids, owners, points })
    }
}

struct BakeGeometry {
    triangles: Vec<Triangle>,
    receivers: Vec<Triangle>,
    normals: Vec<Point>,
    nodes: Vec<i32>,
    polygons: Vec<i32>,
    low: Point,
    extent: f64,
}

impl BakeGeometry {
    fn read(source: &Source, atlas: &BakeUv) -> Result<Self> {
        let mut surface = CacheReader::open(&source.bundle.join("surfaces.npz"))?;
        let valid = surface.array::<u8>("uv_valid", &[None], 1)?;
        let count = Some(valid.len());
        let positions = surface.array::<[[f64; 3]; 3]>("positions", &[count, Some(3), Some(3)], 1)?;
        let triangles: Vec<Triangle> = positions.into_iter().map(|triangle| triangle.map(|point|
            point.map(|value| value as f32))).collect();
        let select = |items: Vec<i32>| items.into_iter().zip(&valid)
            .filter_map(|(value, &flag)| (flag != 0).then_some(value)).collect();
        let nodes = select(surface.array("object_ids", &[count], 1)?);
        let polygons = select(surface.array("polygon_ids", &[count], 1)?);
        let normals = surface.array::<[f64; 3]>("polygon_normals", &[count, Some(3)], 1)?.into_iter().zip(&valid)
            .filter_map(|(normal, &flag)| (flag != 0).then(|| normal.map(|value| value as f32))).collect();
        let receivers: Vec<_> = triangles.iter().zip(valid)
            .filter_map(|(&triangle, flag)| (flag != 0).then_some(triangle)).collect();
        let mut faces = CacheReader::open(&source.cache_run.join("mapping/faces.npz"))?;
        let centers = faces.array::<Point>("centers", &[Some(receivers.len()), Some(3)], 1)?;
        let aligned = receivers.iter().zip(centers).all(|(triangle, center)| {
            center.iter().enumerate().all(|(i, &target)| {
                let mean = (triangle[0][i] + triangle[1][i] + triangle[2][i]) / 3.0;
                (mean - target).abs() <= 2e-5 + 1e-5 * target.abs()
            })
        });
        if !aligned || atlas.ids.iter().any(|&id| atlas.owners[id as usize] as usize >= receivers.len()) {
            return Err(FACE_MISMATCH.into());
        }
        let (mut low, mut high) = ([f32::INFINITY; 3], [f32::NEG_INFINITY; 3]);
        for point in triangles.as_flattened() {
            for i in 0..3 {
                low[i] = low[i].min(point[i]);
                high[i] = high[i].max(point[i]);
            }
        }
        let extent = (0..3).map(|i| f64::from(high[i] - low[i])).fold(1e-8, f64::max);
        Ok(Self { triangles, receivers, normals, nodes, polygons, low, extent })
    }
}

fn png_info(side: usize, color: png::ColorType) -> png::Info<'static> {
    let mut info = png::Info::with_size(side as u32, side as u32);
    info.color_type = color;
    info
}

pub fn bake_mesh_maps(folder: &Path) -> Result<()> {
    let Config { source, resolution, id_source } = serde_json::from_slice(&fs::read(folder.join("input.json"))?)?;
    if !matches!(resolution, 512 | 1024 | 2048) { return Err("网格贴图参数无效".into()); }
    let atlas = BakeUv::read(&source, resolution)?;
    let geometry = BakeGeometry::read(&source, &atlas)?;
    let colors = match id_source {
        IdSource::Material => {
            let digest = Sha256::digest(source.material.as_bytes());
            vec![[digest[0], digest[1], digest[2]]; geometry.nodes.len()]
        }
        IdSource::Object => object_id_palette(&geometry.nodes),
        IdSource::Vertex => {
            if source.format.as_deref() != Some("glb") { return Err("顶点色 ID 需要原生 GLB 工程".into()); }
            let path = source.review_source.as_deref().ok_or("缺少登记 GLB")?;
            vertex_id_palette(path, &atlas, &geometry.nodes, &geometry.polygons)?
        }
    };
    let nodes: Vec<_> = geometry.nodes.iter().map(|&node| i64::from(node)).collect();
    let mut angles = vec![[0.; 3]; colors.len()];
    if !crease_angles(&geometry.receivers, &geometry.normals, &nodes, &geometry.low,
        (geometry.extent * 1e-6) as f32, &mut angles) {
        return Err("网格烘焙的边缘坐标超出范围".into());
    }
    let (id, curvature) = bake_mesh_atlases(&atlas, &geometry.receivers, &angles, &colors, (geometry.extent * 0.01) as f32);
    let row = |y| y * resolution..(y + 1) * resolution;
    fs::write(folder.join("id.png"), encode(png_info(resolution, png::ColorType::Rgba), false, |y| id[row(y)].as_flattened())?)?;
    fs::write(folder.join("curvature.png"), encode(png_info(resolution, png::ColorType::Grayscale), false, |y| &curvature[row(y)])?)?;
    drop((id, curvature));
    let ao = bake_ao_atlas(&geometry.triangles, &geometry.normals, &atlas);
    fs::write(folder.join("ao.png"), encode(png_info(resolution, png::ColorType::Grayscale), false, |y| &ao[row(y)])?)?;
    Ok(())
}
