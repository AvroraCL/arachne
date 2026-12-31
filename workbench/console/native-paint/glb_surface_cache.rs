//! Rebuild the registered model's original UV, adjacency and guide caches.

mod projection;
use crate::document_png::encode;
use crate::glb_binary::Rows;
use crate::glb_registration::{Hierarchy, Replay};
use crate::mesh_vectors::{Point, Triangle};
use crate::model_transform::Step;
use crate::projector::{registration_view, RegistrationView};
use crate::registered_glb::{with_registered_geometry, RegisteredGlb};
use crate::registration_atlas;
use crate::registration_cache::{read_atlas_flags, write_npz, NumericArray};
use crate::registration_guides::{self, GuideCamera};
use crate::registration_surface::{collect_surface, ProtectionRegion, Surface, SurfaceSource};
use crate::registration_topology::{adjacent, choose_views};
use indexmap::IndexMap;
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, value::RawValue};
use crate::file_hash::sha256_reader;
use std::collections::{BTreeMap, HashMap};
use std::fs::{self, File, TryLockError};
use std::io::{self, BufReader, BufWriter, ErrorKind, Write};
use std::path::{Component, Path, PathBuf};
use std::time::SystemTime;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
type Uv = [[f64; 2]; 3];
pub(crate) const ATLAS: usize = 4096;
const GUIDE: usize = 512;
const GUIDE_IMAGES: [&str; 5] = ["silhouette", "facing", "protected", "receiver", "layout_guide"];
const CHANGED: &str = "原模型或登记 GLB 指纹变化";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Config {
    source: Source,
    modeling: Option<Modeling>,
    out: PathBuf,
    model_fingerprint: Option<String>,
    model: PathBuf,
    model_sha256: String,
    projection: Option<projection::Projection>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Source {
    format: Option<String>,
    review_source: PathBuf,
    bundle: PathBuf,
    cache_run: PathBuf,
    uv_sha256: Option<String>,
    files: HashMap<PathBuf, String>,
    material: String,
}

#[derive(Deserialize)]
pub(crate) struct Modeling { pub(crate) steps: Vec<Step> }

#[derive(Deserialize)]
struct Registration {
    cameras: Box<RawValue>,
    settings: Box<RawValue>,
}

#[derive(Deserialize)]
struct Cameras {
    center: Point,
    views: HashMap<String, View>,
}

#[derive(Deserialize)]
pub(crate) struct View {
    pub(crate) right: Point,
    pub(crate) up: Point,
    pub(crate) dir: Point,
    pub(crate) cam_loc: Point,
    pub(crate) span: f64,
}

#[derive(Deserialize)]
struct Settings {
    designs: IndexMap<String, Design>,
    mode: Option<String>,
    #[serde(default = "margin")]
    angle_margin: f32,
    #[serde(default)]
    min_projection_cos: f64,
    #[serde(default)]
    guide: Guide,
    #[serde(flatten)]
    surface: SurfaceSettings,
}

#[derive(Default, Deserialize)]
pub(crate) struct SurfaceSettings {
    registered_objects: Option<Vec<String>>,
    #[serde(default)]
    projection_exclude_objects: Vec<String>,
    #[serde(default)]
    projection_exclude_materials: Vec<String>,
    #[serde(default)]
    projection_exclude_regions: Vec<Region>,
}

fn margin() -> f32 { 0.08 }
fn facing_power() -> f64 { 3.0 }

#[derive(Deserialize)]
pub(crate) struct Guide {
    #[serde(default = "facing_power")]
    pub(crate) facing_power: f64,
}

impl Default for Guide {
    fn default() -> Self { Self { facing_power: facing_power() } }
}

#[derive(Default, Deserialize)]
struct Design {
    #[serde(default)]
    flip_u: bool,
    #[serde(default)]
    flip_v: bool,
}

#[derive(Deserialize)]
struct Region {
    objects: Option<Vec<String>>,
    min: Point,
    max: Point,
}

#[derive(Deserialize)]
struct CacheReport {
    uv_before_sha256: String,
    #[serde(default)]
    materials: Vec<CacheMaterial>,
}

#[derive(Deserialize)]
struct CacheMaterial { name: String, file: String }

#[derive(Deserialize)]
struct NodeName { name: Option<String> }

pub(crate) fn read_json<T: DeserializeOwned>(path: &Path) -> Result<T> {
    Ok(serde_json::from_reader(BufReader::new(File::open(path)?))?)
}

pub(crate) fn write_json(path: &Path, value: impl Serialize) -> Result<()> {
    let mut writer = BufWriter::new(File::create(path)?);
    serde_json::to_writer(&mut writer, &value)?;
    writer.flush()?;
    Ok(())
}

pub(crate) fn digest_file(path: &Path) -> Result<String> {
    Ok(sha256_reader(File::open(path)?)?)
}

pub(crate) fn stage(label: &str) -> Result<()> {
    let mut out = io::stdout().lock();
    writeln!(out, "ARACHNE_MODEL_STAGE {}", json!({"stage": label}))?;
    out.flush()?;
    Ok(())
}

fn rows<const N: usize>(input: &Rows<'_>) -> Vec<[f64; N]> {
    (0..input.shape.count).map(|i| input.vector::<N>(i)).collect()
}

pub(crate) fn load_surface<'a>(
    model: &'a RegisteredGlb<'_>, modeling: Option<Modeling>, settings: &SurfaceSettings,
) -> Result<(Surface, HashMap<&'a str, i32>)> {
    let (surface, materials, _) = load_model_surface(model, modeling, settings, false)?;
    Ok((surface,materials))
}

pub(crate) fn load_surface_frames(model: &RegisteredGlb<'_>) -> Result<Surface> {
    let (surface, _, _) = load_model_surface(model, None, &SurfaceSettings::default(), true)?;
    Ok(surface)
}

pub(crate) fn load_model_surface<'a>(
    model: &'a RegisteredGlb<'_>, modeling: Option<Modeling>, settings: &SurfaceSettings, frames_only: bool,
) -> Result<(Surface, HashMap<&'a str, i32>, Vec<String>)> {
    #[derive(Deserialize)]
    struct Nodes { nodes: Vec<NodeName> }
    let node_names: Nodes = serde_json::from_slice(model.metadata)?;
    let node_names: Vec<_> = node_names.nodes.into_iter().enumerate()
        .map(|(i, entry)| entry.name.filter(|name| !name.is_empty()).unwrap_or_else(|| format!("Node {i}")))
        .collect();
    let mut edited = if let Some(edit) = modeling {
        let mut state = Replay::new(model)?;
        state.apply(edit.steps)?;
        Some(state)
    } else { None };
    let hierarchy;
    let state = if let Some(state) = &edited { &state.hierarchy } else {
        hierarchy = Hierarchy::from_model(model);
        &hierarchy
    };
    let worlds = state.worlds()?;
    let node_rows = state.rows.clone();
    let regions: Vec<Vec<_>> = node_names.iter().map(|name| settings.projection_exclude_regions.iter()
        .filter(|region| region.objects.as_ref().is_none_or(|objects| objects.is_empty() || objects.contains(name)))
        .map(|region| ProtectionRegion { low: region.min, high: region.max }).collect()).collect();
    let mut labels = HashMap::new();
    let mut inputs = Vec::new();
    let mut axes = Vec::new();
    let repeat = if frames_only { Vec::new() } else { crate::glb_texture_maps::repeat_axes(model.metadata)? };
    for (i, binding) in model.plan.primitives.iter().enumerate() {
        let name = &node_names[binding.node];
        if settings.registered_objects.as_ref().is_some_and(|names| !names.contains(name)) { continue; }
        let primitive = model.primitive(binding)?;
        let label = model.material_label(binding.material);
        let next_id = labels.len() as i32;
        let material = *labels.entry(label).or_insert(next_id);
        let [a, b, c, _] = worlds[node_rows[&binding.node]];
        let (positions, changed) = if let Some(replay) = edited.as_mut() {
            (std::mem::take(&mut replay.vertices[i]), replay.changed[i])
        } else { (rows(&primitive.positions), false) };
        axes.push(repeat.get(binding.material as usize).copied().unwrap_or_default());
        inputs.push(SurfaceSource { positions, indices: primitive.triangle_indices(),
            normals: primitive.normals.as_ref().filter(|_| !changed).map(rows),
            uv: if frames_only { None } else { primitive.uv.as_ref().map(rows) },
            world: [a, b, c], object: binding.node as i32,
            material, protected: settings.projection_exclude_materials.iter().any(|name| name == label) ||
                settings.projection_exclude_objects.contains(name), regions: &regions[binding.node] });
    }
    let mut surface = collect_surface(&inputs, frames_only)?;
    let mut start = 0;
    for (input, axes) in inputs.iter().zip(axes) {
        let end = start + input.indices.len();
        if axes != [false; 2] && input.uv.is_some() {
            for i in start..end {
                surface.valid[i] = u8::from(crate::registration_surface::accepts_uv(surface.uv[i], axes));
            }
        }
        start = end;
    }
    Ok((surface, labels, node_names))
}

// Retain the registered triangles across slots, not the per-material 4K maps.
// The same hierarchy, exclusions and valid-face ordering feed full bakes.
pub(crate) struct PreviewSurface {
    labels: HashMap<String, i32>,
    faces: Receivers,
}

impl PreviewSurface {
    pub(crate) fn open(path: &Path, expected: &str, uv: &str) -> Result<Self> {
        Self::open_edited(path, expected, uv, None)
    }

    pub(crate) fn open_edited(path: &Path, expected: &str, uv: &str, edit: Option<Modeling>) -> Result<Self> {
        let registration: Registration = read_json(&path.with_file_name("registration.json"))?;
        let settings: Settings = serde_json::from_str(registration.settings.get())?;
        with_registered_geometry(path, Some((expected, CHANGED)), |model| {
            if model.uv_digest()? != uv {
                return Err("GLB UV 指纹与登记记录不一致".into());
            }
            let (surface, names) = load_surface(model, edit, &settings.surface)?;
            Ok(Self {
                labels: names.into_iter().map(|(name, id)| (name.to_owned(), id)).collect(),
                faces: Receivers::from_surface(&surface),
            })
        })
    }

    pub(crate) fn high_surface(&self, material: &str) -> Result<(registration_atlas::Coverage, memmap2::Mmap)> {
        let id = *self.labels.get(material).ok_or("材质不在模型中")?;
        let f = &self.faces;
        // The XYZ plane alone occupies 768 MiB. Let the OS page it on demand.
        let mut scratch = crate::drawing_scratch::temporary_file(&std::env::temp_dir())?;
        let coverage = registration_atlas::rasterize_bands(&f.points, &f.uv, &f.protected,
            &f.selection(id), 8192, Some(&mut scratch))?.ok_or("目标材质没有可烘焙的 UV 像素")?;
        scratch.flush()?;
        // This private file cannot be reopened and will not be written again.
        Ok((coverage, unsafe { memmap2::Mmap::map(&scratch)? }))
    }

    pub(crate) fn coverage(&self, material: &str, side: usize) -> Result<Option<registration_atlas::Coverage>> {
        let Some(&id) = self.labels.get(material) else { return Ok(None) };
        let f = &self.faces;
        let selected = f.selection(id);
        if side == ATLAS || side == 8192 {
            return Ok(registration_atlas::rasterize_coverage(
                &f.points, &f.uv, &f.protected, &selected, side,
            )?);
        }
        let samples = match side {
            256 => registration_atlas::rasterize_grid::<{ ATLAS / 256 }>(
                &f.points, &f.uv, &f.protected, &selected, side, None),
            512 => registration_atlas::rasterize_grid::<{ ATLAS / 512 }>(
                &f.points, &f.uv, &f.protected, &selected, side, None),
            1024 => registration_atlas::rasterize_grid::<{ ATLAS / 1024 }>(
                &f.points, &f.uv, &f.protected, &selected, side, None),
            2048 => registration_atlas::rasterize_grid::<{ ATLAS / 2048 }>(
                &f.points, &f.uv, &f.protected, &selected, side, None),
            _ => return Ok(None),
        };
        Ok(samples?.map(Into::into))
    }
}

struct Receivers {
    points: Vec<Triangle>,
    normals: Vec<Point>,
    uv: Vec<Uv>,
    objects: Vec<i32>,
    materials: Vec<i32>,
    protected: Vec<u8>,
    centers: Vec<[f32; 3]>,
}

impl Receivers {
    fn selection(&self, selected: i32) -> Vec<i32> {
        self.materials.iter().enumerate()
            .filter_map(|(i, &material)| (material == selected).then_some(i as i32)).collect()
    }

    fn from_surface(surface: &Surface) -> Self {
        fn selected<T: Copy>(values: &[T], valid: &[u8]) -> Vec<T> {
            values.iter().zip(valid).filter_map(|(&value, &flags)| (flags != 0).then_some(value)).collect()
        }
        let valid = &surface.valid;
        Self { points: selected(&surface.positions, valid), normals: selected(&surface.normals, valid),
            uv: selected(&surface.uv, valid), objects: selected(&surface.objects, valid),
            materials: selected(&surface.materials, valid), protected: selected(&surface.protected, valid),
            centers: selected(&surface.centers, valid) }
    }
}

pub(crate) fn member(name: &str) -> Result<&str> {
    let mut parts = Path::new(name).components();
    if !matches!(parts.next(), Some(Component::Normal(part)) if part == std::ffi::OsStr::new(name)) || parts.next().is_some()
        || name.contains(['/', '\\', ':'])
    {
        return Err("模型缓存的投影或材质名称无效".into());
    }
    Ok(name)
}

fn write_surfaces(dir: &Path, surface: &Surface) -> Result<()> {
    let count = surface.positions.len();
    let tri = [count, 3, 3];
    let xyz = [count, 3];
    let one = [count];
    let uv_shape = [count, 3, 2];
    let uv: Vec<_> = surface.uv.as_flattened().as_flattened().iter().map(|&value| value as f32).collect();
    write_npz(&dir.join("surfaces.npz"), [
        ("positions", NumericArray::new(surface.positions.as_flattened().as_flattened(), &tri)),
        ("shading_normals", NumericArray::new(surface.shading.as_flattened().as_flattened(), &tri)),
        ("polygon_normals", NumericArray::new(surface.normals.as_flattened(), &xyz)),
        ("object_ids", NumericArray::new(&surface.objects, &one)),
        ("polygon_ids", NumericArray::new(&surface.polygons, &one)),
        ("protected", NumericArray::flags(&surface.protected, &one)),
        ("uv_valid", NumericArray::flags(&surface.valid, &one)),
        ("uv", NumericArray::new(&uv, &uv_shape)),
    ].into_iter().map(Ok))
}

fn guides(
    output: &Path, mut view: RegistrationView, options: &Design, power: f64,
    surface: &Surface, receivers: &Receivers,
    scores: &mut [f32], candidates: &mut [u8], partial: &mut [u8],
) -> Result<()> {
    if view.span <= 0.0 { return Err("投影相机范围无效".into()); }
    if !registration_view(&surface.positions, &surface.valid, &receivers.normals, &receivers.centers,
        &receivers.protected, &mut view, scores, candidates, partial) {
        return Err("投影采样的原 UV 面和三角面数量不一致".into());
    }
    let camera = GuideCamera {center: view.center, right: view.right, up: view.up, direction: view.direction,
        location: view.location, span: view.span, power, cutoff: view.cutoff, flip_u: options.flip_u, flip_v: options.flip_v};
    let raster = registration_guides::rasterize(&surface.positions, &surface.shading, &surface.normals,
        &surface.protected, &surface.valid, &camera, GUIDE)?;
    fs::create_dir(output)?;
    for (name, pixels) in GUIDE_IMAGES
        .into_iter().zip(raster.images.chunks_exact(GUIDE * GUIDE))
    {
        let mut info = png::Info::with_size(GUIDE as u32, GUIDE as u32);
        info.color_type = png::ColorType::Grayscale;
        let bytes = encode(info, false, |y| &pixels[y * GUIDE..(y + 1) * GUIDE])?;
        fs::write(output.join(format!("{name}.png")), bytes)?;
    }
    let shape = [GUIDE, GUIDE];
    write_npz(&output.join("raster.npz"), [
        ("owner", NumericArray::new(&raster.owner, &shape)), ("depth", NumericArray::new(&raster.depth, &shape)),
    ].into_iter().map(Ok))
}

fn baseline_flags(source: &Source) -> Result<[Vec<u8>; 2]> {
    let report: CacheReport = read_json(&source.cache_run.join("geometry_report.json"))?;
    let material = report.materials.iter().find(|m| m.name == source.material)
        .ok_or("原 UV 缓存没有目标材质")?;
    read_atlas_flags(&source.cache_run.join("mapping").join(format!("{}.npz", member(&material.file)?)), ATLAS)
}

// Keep guide and adjacency buffers out of the 4K atlas allocation.
fn write_projections(
    mapping: &Path, guide: &Path, settings: &Settings, cameras: &Cameras,
    surface: &Surface, receivers: &Receivers,
) -> Result<usize> {
    let count = receivers.points.len();
    let (edges, seams): (Vec<_>, Vec<_>) = adjacent(&receivers.points, &receivers.uv, &receivers.normals,
        &receivers.objects, &receivers.materials).unzip();
    write_npz(&mapping.join("edges.npz"), [
        ("faces", NumericArray::new(edges.as_flattened(), &[edges.len(), 2])),
        ("seam", NumericArray::new(&seams, &[edges.len()])),
    ].into_iter().map(Ok))?;

    stage("计算投影与遮挡")?;
    let views = settings.designs.len();
    if views == 0 || views > i16::MAX as usize + 1 { return Err("投影视图数量无效".into()); }
    let mut scores = vec![0.; count * views];
    let mut candidates = vec![0; count * views];
    let mut partial = vec![0; count * views];
    let (mut column_scores, mut column_candidates, mut column_partial) = (vec![0.; count], vec![0; count], vec![0; count]);
    for (column, (name, options)) in settings.designs.iter().enumerate() {
        let location = guide.join(member(name)?);
        let view = cameras.views.get(name).ok_or("没有登记的投影相机")?;
        let view = RegistrationView { center: cameras.center, right: view.right, up: view.up,
            direction: view.dir, location: view.cam_loc, span: view.span, cutoff: settings.min_projection_cos };
        column_scores.fill(0.);
        column_candidates.fill(0);
        column_partial.fill(0);
        guides(&location, view, options, settings.guide.facing_power, surface, receivers,
            &mut column_scores, &mut column_candidates, &mut column_partial)?;
        for row in 0..count {
            let index = row * views + column;
            scores[index] = column_scores[row];
            candidates[index] = column_candidates[row];
            partial[index] = column_partial[row];
        }
    }
    let mut choices = vec![0; count];
    if !choose_views(&scores, &candidates, views, &edges, settings.mode.as_deref() == Some("adjacency"),
        settings.angle_margin, &mut choices) {
        return Err("无法根据相邻面选择有效的投影视图".into());
    }
    write_npz(&mapping.join("faces.npz"), [
        ("centers", NumericArray::new(receivers.centers.as_flattened(), &[count, 3])),
        ("projection_excluded", NumericArray::flags(&receivers.protected, &[count])),
        ("candidates", NumericArray::new(&candidates, &[count, views])),
        ("partial", NumericArray::new(&partial, &[count, views])),
        ("scores", NumericArray::new(&scores, &[count, views])),
        ("choice", NumericArray::new(&choices, &[count])),
    ].into_iter().map(Ok))?;
    Ok(choices.iter().filter(|&&choice| choice >= 0).count())
}

// Registration has already checked the declared UDIM pages. When every
// drawable face lives on another page, the base atlas must stay empty.
// Never fold those faces into 1001 or select a different paint stack.
fn outside_base_page(surface: &Surface, selected: i32) -> bool {
    use crate::registration_surface::{drawable_uv, paint_page};
    let mut found = false;
    for (i, &material) in surface.materials.iter().enumerate() {
        if material != selected || !drawable_uv(surface.normals[i], surface.uv[i]) { continue; }
        if !matches!(paint_page(surface.uv[i]), Some(1002..=1999)) { return false; }
        found = true;
    }
    found
}

fn build(
    output: &Path, source: &Source, model: &RegisteredGlb<'_>, modeling: Option<Modeling>,
    projection: Option<(&projection::Projection, &str)>,
) -> Result<()> {
    let (registration, uv) = if source.format.as_deref() == Some("glb") {
        let registration: Registration = read_json(&source.review_source.with_file_name("registration.json"))?;
        let uv = model.uv_digest()?;
        if source.uv_sha256.as_deref() != Some(uv.as_str()) {
            return Err("GLB UV 指纹与登记记录不一致".into());
        }
        (registration, uv)
    } else {
        let registration = Registration { cameras: read_json(&source.bundle.join("cameras.json"))?,
            settings: read_json(&source.cache_run.join("resolved_config.json"))? };
        let report: CacheReport = read_json(&source.cache_run.join("geometry_report.json"))?;
        (registration, report.uv_before_sha256)
    };
    let cameras: Cameras = serde_json::from_str(registration.cameras.get())?;
    let settings: Settings = serde_json::from_str(registration.settings.get())?;
    let edited = modeling.is_some();
    let (surface, labels) = load_surface(model, modeling, &settings.surface)?;
    let cache = output.join("cache");
    let guide = output.join("guides");
    let mapping = cache.join("mapping");
    let receivers = Receivers::from_surface(&surface);
    let count = receivers.points.len();
    let shared = projection.and_then(|(previous, sha)| {
        previous.stage(output, sha, &registration, &settings, &uv, count).ok()
    });
    let visible = if let Some((staged, visible)) = shared {
        stage("复用本次烘焙已核验的投影与遮挡")?;
        fs::rename(staged.0.join("cache"), &cache)?;
        fs::rename(staged.0.join("guides"), &guide)?;
        visible
    } else {
        fs::create_dir_all(&mapping)?;
        fs::create_dir(&guide)?;
        write_json(&cache.join("resolved_config.json"), registration.settings)?;
        write_json(&guide.join("cameras.json"), registration.cameras)?;
        write_surfaces(&guide, &surface)?;
        write_projections(&mapping, &guide, &settings, &cameras, &surface, &receivers)?
    };
    stage("栅格化原 UV 并核对保护区")?;
    let selected = labels.get(source.material.as_str()).copied().unwrap_or(-1);
    let selection = receivers.selection(selected);
    let tiled = selected >= 0 && selection.is_empty() && outside_base_page(&surface, selected);
    drop(surface);
    let baseline = edited.then(|| baseline_flags(source)).transpose()?;
    let atlas = if tiled {
        registration_atlas::Atlas::blank(ATLAS, baseline)
    } else if selected < 0 && model.detached_material(&source.material) {
        registration_atlas::Atlas::blank(ATLAS, None)
    } else {
        registration_atlas::rasterize(&receivers.points, &receivers.uv, &receivers.protected, &selection, ATLAS, baseline)?
    };
    drop((receivers, selection));
    crate::surface_levels::write(&mapping.join("surface.npz"), atlas)?;
    write_json(&cache.join("geometry_report.json"), json!({
        "engine":"glb", "uv_unchanged":true, "uv_before_sha256":uv, "uv_after_sha256":uv,
        "materials":[{"name":source.material,"file":"surface"}], "view_names":settings.designs.keys().collect::<Vec<_>>(),
        "visible_faces":visible, "triangles":count
    }))
}

pub(crate) fn collect_hashes(root: &Path, folder: &Path, files: &mut BTreeMap<String, String>) -> Result<()> {
    for entry in fs::read_dir(folder)? {
        let entry = entry?;
        let path = entry.path();
        if entry.file_type()?.is_dir() {
            collect_hashes(root, &path, files)?;
        } else {
            let relative = path.strip_prefix(root)?.iter().map(|part| part.to_str().ok_or("模型缓存路径无效"))
                .collect::<std::result::Result<Vec<_>, _>>()?.join("/");
            files.insert(relative, digest_file(&path)?);
        }
    }
    Ok(())
}

/// Copy into a new private stage only. Never follow links in the source tree.
pub(crate) fn copy_directory(source: &Path, destination: &Path) -> io::Result<()> {
    for entry in fs::read_dir(source)? {
        let entry = entry?;
        let target = destination.join(entry.file_name());
        let kind = entry.file_type()?;
        if kind.is_dir() {
            fs::create_dir(&target)?;
            copy_directory(&entry.path(), &target)?;
        } else if kind.is_file() {
            let expected = entry.metadata()?.len();
            if fs::copy(entry.path(), target)? != expected {
                return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "临时文件复制不完整"));
            }
        } else {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "临时目录包含非普通文件"));
        }
    }
    Ok(())
}

pub(crate) struct StageDir(pub(crate) PathBuf);

impl StageDir {
    pub(crate) fn create(out: &Path, prefix: &str) -> Result<Self> {
        let id = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH)?.as_nanos();
        let folder = out.join(format!("{prefix}{}-{id}", std::process::id()));
        fs::create_dir(&folder)?;
        Ok(Self(folder))
    }
}

impl Drop for StageDir {
    fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); }
}

pub(crate) fn remove_existing(result: io::Result<()>) -> io::Result<()> {
    result.or_else(|error| if error.kind() == ErrorKind::NotFound { Ok(()) } else { Err(error) })
}

pub fn rebuild_glb_surface(config_path: &Path) -> Result<()> {
    let config: Config = read_json(config_path)?;
    let expected = config.source.files.get(&config.source.review_source).ok_or(CHANGED)?;
    let (lock, work) = with_registered_geometry(&config.model, Some((&config.model_sha256, CHANGED)), |model| {
        let original = if config.source.review_source == config.model {
            config.model_sha256.as_str()
        } else {
            &digest_file(&config.source.review_source)?
        };
        if original != expected {
            return Err(CHANGED.into());
        }
        let lock = crate::open_process_lock(&config.out.join(".build.lock"))?;
        match lock.try_lock() {
            Ok(()) => {}
            Err(TryLockError::WouldBlock) => { stage("等待模型表面准备")?; lock.lock()?; }
            Err(TryLockError::Error(error)) => return Err(error.into()),
        }
        let work = StageDir::create(&config.out, "surface-")?;
        let projection = config.projection.as_ref().filter(|_| {
            config.modeling.is_none() && config.model_fingerprint.is_none()
                && config.source.format.as_deref() == Some("glb")
                && config.model_sha256 == *expected
        }).map(|p| (p, config.model_sha256.as_str()));
        build(&work.0, &config.source, model, config.modeling, projection)?;
        Ok((lock, work))
    })?;
    let mut files = BTreeMap::new();
    for name in ["cache", "guides"] {
        collect_hashes(&work.0, &work.0.join(name), &mut files)?;
    }
    let report = work.0.join("report.json");
    write_json(&report, json!({"sourceSha256":expected, "modelFingerprint":config.model_fingerprint,
        "modelSha256":config.model_sha256, "uvUnchanged":true, "files":files}))?;
    let published = config.out.join("report.json");
    remove_existing(fs::remove_file(&published))?;
    for name in ["cache", "guides"] {
        let destination = config.out.join(name);
        remove_existing(fs::remove_dir_all(&destination))?;
        fs::rename(work.0.join(name), destination)?;
    }
    fs::rename(report, published)?;
    drop(lock);
    Ok(())
}
