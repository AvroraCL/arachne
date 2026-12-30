//! Bake mesh maps from the registered UV samples used by material painting.

use crate::asset_png::{stage_asset, Asset};
use crate::document_png::{encode, extract_mesh_selection};
use crate::glb_registration::{Hierarchy, Replay};
use crate::glb_surface_cache::{load_surface_frames, member, ATLAS};
use crate::material_mask::{bake_mesh_atlases, crease_angles};
use crate::mesh_ids::{object_id_palette, vertex_id_palette};
use crate::mesh_map_request::{IdSource, Plan};
use crate::model_transform::Step;
#[cfg(test)]
use crate::normal_projection::bake_normal_atlas;
use crate::normal_projection::{HighMesh, LowMesh};
mod projection_mask;
use crate::projector::bake_ao_atlas;
use crate::registered_glb::{with_authored_tangents, with_projection_geometry, RegisteredGlb, TangentScene};
use crate::registration_cache::CacheReader;
use crate::registration_surface::{align_tangent_frames, TangentPart};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap};
use std::io::Write;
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
    #[serde(default)]
    only: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NormalConfig {
    #[serde(default)]
    pair_names:bool,
    cage:Option<PathBuf>,
    #[serde(default)]
    corrections: Vec<[f64; 4]>,
    source: Source,
    resolution: usize,
    high_model: PathBuf,
    front: f64,
    rear: f64,
    steps: Vec<Step>,
}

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
    valid: Vec<u8>,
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
        let receivers: Vec<_> = triangles.iter().zip(&valid)
            .filter_map(|(&triangle, &flag)| (flag != 0).then_some(triangle)).collect();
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
        Ok(Self { triangles, receivers, normals, nodes, polygons, valid, low, extent })
    }
}

type TangentFrames = Vec<[[f32; 4]; 3]>;

fn authored_frames(file: &Path, steps: Vec<Step>, nodes: &[i32], polygons: &[i32]) -> Result<Option<TangentFrames>> {
    with_authored_tangents(file, |model, scene| match_authored_frames(model, &scene, steps, nodes, polygons))
}

fn match_authored_frames(
    model: &RegisteredGlb<'_>, scene: &TangentScene, steps: Vec<Step>, nodes: &[i32], polygons: &[i32],
) -> Result<Option<TangentFrames>> {
    if !scene.has_tangents() {
        return Ok(None);
    }
    let hierarchy = if steps.is_empty() { Hierarchy::from_model(model) } else {
        let mut replay = Replay::new(model)?;
        replay.apply(steps)?;
        replay.hierarchy
    };
    let worlds = hierarchy.worlds()?;
    let mut by_node = HashMap::<i32, Vec<usize>>::new();
    for (row, &node) in nodes.iter().enumerate() {
        by_node.entry(node).or_default().push(row);
    }
    for rows in by_node.values_mut() { rows.sort_unstable_by_key(|&row| polygons[row]); }
    let mut offsets = HashMap::new();
    let mut frames = vec![[[0.; 4]; 3]; nodes.len()];
    for binding in &model.plan.primitives {
        let Some(rows) = by_node.get(&(binding.node as i32)) else { continue };
        let primitive = model.primitive(binding)?;
        let offset = offsets.entry(binding.node).or_insert(0_i32);
        let start = *offset;
        *offset += primitive.triangle_count() as i32;
        let Some(tangent) = scene.accessor(binding) else { continue };
        let selected = &rows[rows.partition_point(|&row| polygons[row] < start)..
            rows.partition_point(|&row| polygons[row] < *offset)];
        if selected.is_empty() { continue; }
        let vectors = model.read(tangent, "VEC4", 4)?;
        if vectors.shape.count != primitive.positions.shape.count {
            return Err("低模 TANGENT 与顶点数量不一致".into());
        }
        let vectors: Vec<_> = (0..vectors.shape.count).map(|i| vectors.vector::<4>(i)).collect();
        let [a, b, c, _] = worlds[hierarchy.rows[&binding.node]];
        let part = TangentPart { vectors: &vectors, indices: &primitive.triangle_indices(),
            polygon_start: start, world: [a, b, c] };
        if !align_tangent_frames(part, selected, polygons, &mut frames) {
            return Err("低模 TANGENT 与顶点、面编号或手性不一致".into());
        }
    }
    Ok(Some(frames))
}

fn png_info(side: usize, color: png::ColorType) -> png::Info<'static> {
    let mut info = png::Info::with_size(side as u32, side as u32);
    info.color_type = color;
    info
}

pub fn bake_mesh_maps(folder: &Path) -> Result<()> {
    bake_maps(folder, serde_json::from_slice(&fs::read(folder.join("input.json"))?)?)
}

fn bake_maps(folder: &Path, Config { source, resolution, id_source, only }: Config) -> Result<()> {
    if !matches!(resolution, 512 | 1024 | 2048) { return Err("网格贴图参数无效".into()); }
    let atlas = BakeUv::read(&source, resolution)?;
    let geometry = BakeGeometry::read(&source, &atlas)?;
    let want = |name: &str| only.as_deref().map_or(matches!(name,"id"|"curvature"|"ao"), |k| k=="all" || k==name);
    let row = |y| y * resolution..(y + 1) * resolution;
    if want("ao") {
        let ao = bake_ao_atlas(&geometry.triangles, &geometry.normals, &atlas);
        fs::write(folder.join("ao.png"), encode(png_info(resolution, png::ColorType::Grayscale), false, |y| &ao[row(y)])?)?;
    }
    let mut surface = None;
    if want("id") || want("curvature") || (want("worldNormal") && crate::gpu::bake::enabled(atlas.ids.len(), false)) {
        let colors = match if want("id") {id_source} else {IdSource::Material} {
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
        if want("curvature") && !crease_angles(&geometry.receivers, &geometry.normals, &nodes, &geometry.low,
            (geometry.extent * 1e-6) as f32, &mut angles) {
            return Err("网格烘焙的边缘坐标超出范围".into());
        }
        let width = (geometry.extent * 0.01) as f32;
        if want("curvature") || want("worldNormal") {
            surface = gpu_surface(&atlas, &geometry, &angles, width);
        }
        if want("id") || want("curvature") {
            let (id, curvature) = bake_mesh_atlases(&atlas, &geometry.receivers, &angles, &colors, width, surface.as_deref());
            if want("id") { fs::write(folder.join("id.png"), encode(png_info(resolution, png::ColorType::Rgba), false, |y| id[row(y)].as_flattened())?)?; }
            if want("curvature") { fs::write(folder.join("curvature.png"), encode(png_info(resolution, png::ColorType::Grayscale), false, |y| &curvature[row(y)])?)?; }
        }
    }
    if want("worldNormal") || want("position") || want("thickness") {
        bake_detail_maps(folder, &geometry, &atlas, want, surface.as_deref())?;
    }
    Ok(())
}

pub fn bake_mesh_normal(folder: &Path) -> Result<()> {
    bake_normal(folder, serde_json::from_slice(&fs::read(folder.join("input.json"))?)?)
}

#[path="projection_pairs.rs"]
mod pairs;
use pairs::projection_inputs;

fn high_mesh(file: &Path) -> Result<HighMesh> {
    let frames = with_projection_geometry(file, load_surface_frames)?;
    Ok(HighMesh::new(
        frames.positions,
        frames.shading.into_iter().map(|triangle| triangle.map(|point| point.map(|value| value as f32))).collect(),
    )?)
}

fn bake_normal(
    folder: &Path,
    NormalConfig { source, resolution, high_model, front, rear, steps,pair_names,cage,corrections }: NormalConfig,
) -> Result<()> {
    if !matches!(resolution, 512 | 1024 | 2048 | 4096) || front < 0.0 || rear < 0.0 ||
        !(front + rear).is_finite() || front + rear == 0.0 {
        return Err("请选择有效的分辨率与投射距离".into());
    }
    let atlas = BakeUv::read(&source, resolution)?;
    let geometry = BakeGeometry::read(&source, &atlas)?;
    let (high,groups,cage_faces)=projection_inputs(&geometry,&source,&high_model,pair_names,cage.as_deref())?;
    let mut surface = CacheReader::open(&source.bundle.join("surfaces.npz"))?;
    let count = Some(geometry.valid.len());
    let shading = surface.array::<[[f64; 3]; 3]>("shading_normals", &[count, Some(3), Some(3)], 1)?
        .into_iter().zip(&geometry.valid).filter_map(|(value, &flag)| (flag != 0).then_some(value)).collect();
    let uv = surface.array::<[[f32; 2]; 3]>("uv", &[count, Some(3), Some(2)], 1)?
        .into_iter().zip(&geometry.valid).filter_map(|(value, &flag)| (flag != 0).then_some(value)).collect();
    let tangents = if source.format.as_deref() == Some("glb") {
        authored_frames(source.review_source.as_deref().ok_or("缺少登记 GLB")?, steps,
            &geometry.nodes, &geometry.polygons)?
    } else { None };
    let low = LowMesh { triangles: &geometry.receivers, shading, uv, tangents };
    let weights = projection_mask::raster(resolution, &corrections)?;
    let (pixels,hits,report)=crate::normal_projection::project_atlas(
        &high,&groups,cage_faces.as_deref(),&low,&atlas,front,rear,&weights);
    fs::write(folder.join("projection.png"), encode(png_info(resolution, png::ColorType::Grayscale), false,
        |row| &report[row * resolution..(row + 1) * resolution])?)?;
    if hits == 0 { return Err("没有命中高模，请检查两个模型的坐标与投射距离".into()); }
    fs::write(folder.join("normal.png"), encode(png_info(resolution, png::ColorType::Rgb), false,
        |row| pixels[row * resolution..(row + 1) * resolution].as_flattened())?)?;
    fs::write(folder.join("coverage.json"), serde_json::to_vec(
        &serde_json::json!({ "hits": hits, "valid": atlas.ids.len() }))?)?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorkbenchRequest {
    plan: Plan,
    source: Option<Source>,
    high_model: Option<PathBuf>,
    #[serde(default)]
    pair_names:bool,
    cage:Option<PathBuf>,
    #[serde(default)]
    corrections: Vec<[f64; 4]>,
    image_file: Option<PathBuf>,
    steps: Option<Vec<Step>>,
}

#[derive(Serialize)]
struct PreparedMap {
    name: String,
    #[serde(flatten)]
    asset: Asset,
}

pub fn prepare_mesh_operation(folder: &Path, mut output: impl Write) -> Result<()> {
    let WorkbenchRequest {
        plan,
        source,
        high_model,pair_names,cage,corrections,
        steps,
        image_file,
    } = serde_json::from_slice(&fs::read(folder.join("input.json"))?)?;
    let (maps, coverage) = match plan {
        Plan::MeshBake {
            resolution,
            id_source, only,
        } => {
            let source = source.ok_or("缺少登记模型")?;
            bake_maps(
                folder,
                Config {
                    source,
                    resolution,
                    id_source, only: only.clone(),
                },
            )?;
            let name = match id_source {
                IdSource::Material => "材质槽 ID",
                IdSource::Object => "物体 ID",
                IdSource::Vertex => "顶点色 ID",
            };
            (
                vec![
                    ("ao", "环境遮蔽 AO".into()),
                    ("curvature", "曲率".into()),
                    ("id", name.into()),
                    ("position", "位置".into()),
                    ("worldNormal", "世界空间法线".into()),
                    ("thickness", "厚度".into()),
                ].into_iter().filter(|(k,_)| only.as_deref().map_or(matches!(*k,"ao"|"curvature"|"id"), |v| v=="all" || v==*k)).collect::<Vec<_>>(),
                None,
            )
        }
        Plan::MeshNormal {
            resolution,
            front,
            rear,
            ..
        } => {
            let source = source.ok_or("缺少登记模型")?;
            let high_model = high_model.ok_or("缺少 GLB 高模")?;
            bake_normal(
                folder,
                NormalConfig {
                    source,
                    resolution,
                    high_model,pair_names,cage,corrections,
                    front,
                    rear,
                    steps: steps.unwrap_or_default(),
                },
            )?;
            let coverage: serde_json::Value =
                serde_json::from_slice(&fs::read(folder.join("coverage.json"))?)?;
            (vec![("normal", "高模 · 切线法线".into())], Some(coverage))
        }
        Plan::MeshMask { mode, colors, tolerance, .. } => {
            let file = image_file.ok_or("请选择有效的网格贴图与取样方式")?;
            let png = extract_mesh_selection(&file, &mode, &colors, tolerance)?;
            fs::write(folder.join("mask.png"), png)?;
            let selection = if colors.len()==1 && tolerance==0 { colors[0].clone() }
                else { format!("{} 色 ID · 容差 {tolerance}", colors.len()) };
            let name = match mode.as_str() {
                "cavity" => "积灰",
                "convex" => "凸边",
                "concave" => "凹槽",
                "id" => selection.as_str(),
                _ => return Err("请选择有效的网格贴图与取样方式".into()),
            };
            (vec![("mask", format!("蒙版 · {name}"))], None)
        }
    };
    let prepared = folder.join("prepared");
    fs::create_dir(&prepared)?;
    let mut buffer = vec![0; 512 * 1024];
    let mut assets = BTreeMap::new();
    for (key, title) in maps {
        let asset = stage_asset(&folder.join(format!("{key}.png")), &prepared, &mut buffer)?;
        assets.insert(
            key,
            PreparedMap {
                name: format!("{title}.png"),
                asset,
            },
        );
    }
    serde_json::to_writer(
        &mut output,
        &serde_json::json!({"assets":assets,"coverage":coverage}),
    )?;
    output.flush()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::glb_binary::write_glb;
    use serde_json::json;

    #[test]
    fn mirrored_authored_tangents_and_high_detail_follow_the_registered_faces() {
        let mut data = Vec::new();
        let mut views = Vec::new();
        let mut accessors = Vec::new();
        let mut attribute = |values: &[f32], size: usize| {
            let index = views.len();
            views.push(json!({"buffer":0,"byteOffset":data.len(),"byteLength":size_of_val(values)}));
            accessors.push(json!({"bufferView":index,"componentType":5126,"count":values.len()/size,
                "type":format!("VEC{size}")}));
            data.extend(values.iter().flat_map(|value| value.to_le_bytes()));
            index
        };
        let parts: Vec<_> = [(0.0, [0., 1., 0.]), (0.2, [0.48, 0.8, 0.36]), (0.3, [0., -1., 0.])]
            .into_iter().map(|(y, normal)| json!({"attributes":{
                "POSITION":attribute(&[-1.,y,-1., 0.,y,1., 1.,y,-1.],3),
                "NORMAL":attribute(&[normal;3].as_flattened(),3),
                "TEXCOORD_0":attribute(&[0.,0., 0.5,1., 1.,0.],2),
                "TANGENT":attribute(&[[0.,0.,1.,-1.];3].as_flattened(),4)
            }})).collect();
        let scene = json!({"asset":{"version":"2.0"},"scene":0,"scenes":[{"nodes":[0]}],
            "nodes":[{"mesh":0,"scale":[-1,1,1]}],"meshes":[{"primitives":parts}],
            "bufferViews":views,"accessors":accessors,"buffers":[{"byteLength":data.len()}]});
        let folder = std::env::temp_dir().join(format!("arachne-authored-normal-{}", std::process::id()));
        fs::create_dir(&folder).unwrap();
        let file = folder.join("stack.glb");
        write_glb(&file, &serde_json::to_vec(&scene).unwrap(), &data).unwrap();
        let frames = authored_frames(&file, Vec::new(), &[0, 0], &[2, 0]).unwrap().unwrap();
        assert_eq!(frames, vec![[[0., -1., 0., 1.]; 3]; 2]);
        let steps = serde_json::from_value(json!([{
            "matrix":[-1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1], "targets":[{"id":0}]
        }])).unwrap();
        assert_eq!(authored_frames(&file, steps, &[0], &[2]).unwrap().unwrap(), vec![[[0., -1., 0., -1.]; 3]]);

        let mut high_scene = scene;
        // High-only geometry is usable even if its unrelated source
        // texture exists in a different directory.
        high_scene["images"] = json!([{"uri":"missing-high-mesh-texture.png"}]);
        let file = folder.join("high.glb");
        write_glb(&file, &serde_json::to_vec(&high_scene).unwrap(), &data).unwrap();
        let high = high_mesh(&file).unwrap();
        let geometry = with_projection_geometry(&file, load_surface_frames).unwrap();
        fs::remove_dir_all(folder).unwrap();
        let faces: Vec<_> = geometry.positions.iter().map(|&tri| tri.map(|p| p.map(|n| n as f32))).collect();
        let low = LowMesh { triangles: &faces[..1], shading: geometry.shading[..1].to_vec(),
            uv: vec![[[0., 1.], [0.5, 0.], [1., 1.]]], tangents: Some(frames[..1].to_vec()) };
        let atlas = BakeUv { side: 2, ids: vec![0, 1, 2], owners: vec![0; 4],
            points: vec![[0., 0., 0.4], [0., 0., 0.15], [0., 0., -0.1], [0.; 3]] };
        let (pixels, hits) = bake_normal_atlas(&high, &low, &atlas, 0., 0.6);
        assert_eq!(hits, 2);
        assert_eq!(pixels, [[128,128,255], [128,128,255], [173,66,230], [128,128,255]]);
        assert_eq!(bake_normal_atlas(&high, &low, &atlas, 0., 0.05).1, 0);
        // A nearby surface in group 0 must never contribute to group 1.
        let detail = HighMesh::new(vec![geometry.positions[1]],
            vec![geometry.shading[1].map(|p|[0.,p[1] as f32,p[2] as f32])]).unwrap();
        let sources=[high,detail];
        let (paired,hits)=crate::normal_projection::bake_paired_atlas(&sources,&[1],None,&low,&atlas,0.,0.6);
        assert!(hits>0);
        assert_ne!(paired,pixels);
        let cage=[geometry.positions[0].map(|p|[p[0],p[1],p[2]+0.5])];
        let (_,caged)=crate::normal_projection::bake_paired_atlas(&sources,&[1],Some(&cage),&low,&atlas,0.,0.6);
        assert!(caged>0);
    }
}

// Position retains the model aspect ratio. Thickness measures the first
// back surface along the inward face normal, ignoring self-intersections.
fn gpu_surface(uv: &BakeUv, geo: &BakeGeometry, angles: &[Point], width: f32) -> Option<Vec<u32>> {
    use crate::gpu::bake;
    if !bake::enabled(uv.ids.len(), false) || geo.receivers.len() > 1_000_000 || !(width > 0.) { return None; }
    let samples: Vec<_> = uv.ids.iter().map(|&i| {
        let i = i as usize;
        let [x,y,z] = uv.points[i].map(f32::to_bits);
        [x,y,z,uv.owners[i] as u32]
    }).collect();
    let mut data = Vec::with_capacity(geo.receivers.len()*15);
    for ((triangle, angle), normal) in geo.receivers.iter().zip(angles).zip(&geo.normals) {
        data.extend_from_slice(triangle.as_flattened());
        data.extend_from_slice(angle);
        data.extend_from_slice(normal);
    }
    bake::compute(bake::Kind::Surface, &samples, std::iter::once((data,vec![width.to_bits()])))
}

fn bake_detail_maps(folder: &Path, geo: &BakeGeometry, uv: &BakeUv, want: impl Fn(&str)->bool, surface: Option<&[u32]>) -> Result<()> {
    use crate::mesh_vectors::{cross,difference,unit};
    let side = uv.side;
    let byte = |v:f64| (255.*v.clamp(0.,1.)).round() as u8;
    for name in ["position","worldNormal"] {
        if !want(name) { continue; }
        let mut rgb = vec![[0;3];side*side];
        for (sample,&i) in uv.ids.iter().enumerate() {
            let i=i as usize;
            rgb[uv.png_index(i)] = if name=="position" {
                std::array::from_fn(|k|byte(f64::from(uv.points[i][k]-geo.low[k])/geo.extent))
            } else if let Some(packed) = surface {
                let [_,r,g,b] = packed[sample].to_le_bytes();
                [r,g,b]
            } else {
                geo.normals[uv.owners[i] as usize].map(|v|byte(0.5+0.5*f64::from(v)))
            };
        }
        fs::write(folder.join(format!("{name}.png")),encode(png_info(side,png::ColorType::Rgb),false,
            |y|rgb[y*side..(y+1)*side].as_flattened())?)?;
    }
    if want("thickness") {
        let triangles:Vec<_>=geo.triangles.iter().map(|t|t.map(|p|p.map(f64::from))).collect();
        let inward=triangles.iter().map(|&[a,b,c]| {
            [unit(cross(difference(c,a),difference(b,a))).map(|v|v as f32);3]
        }).collect();
        let mesh=HighMesh::new(triangles,inward)?;
        let mut gray=vec![0;side*side];
        for &i in &uv.ids {
            let i=i as usize;
            let distance=mesh.inward_distance(uv.points[i].map(f64::from),
                geo.normals[uv.owners[i] as usize].map(f64::from),geo.extent);
            gray[uv.png_index(i)]=byte(distance/geo.extent);
        }
        fs::write(folder.join("thickness.png"),encode(png_info(side,png::ColorType::Grayscale),false,
            |y|&gray[y*side..(y+1)*side])?)?;
    }
    Ok(())
}
