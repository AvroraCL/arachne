//! Load the frozen UV atlas used by material previews and bakes.

use crate::glb_surface_cache::ATLAS;
use crate::material_raster::read_material;
use crate::material_surface::{project_top, TopProjection};
use crate::registration_cache::{write_error, CacheReader, FaceIndices, MappingReport};
use serde::Deserialize;
use std::fs::File;
use std::io::BufReader;
use std::path::{Path, PathBuf};
use std::ptr::null_mut;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Deserialize)]
struct Request {
    cache: PathBuf,
    bundle: PathBuf,
    material: String,
    step: usize,
    surface_only: bool,
}

#[derive(Deserialize)]
struct View {
    right: [f64; 3],
    up: [f64; 3],
    span: f64,
}

#[derive(Deserialize)]
struct Top<T> {
    top: T,
}

#[derive(Deserialize)]
struct Cameras {
    center: [f64; 3],
    views: Top<View>,
}

#[derive(Deserialize)]
struct Options {
    designs: Top<Design>,
    #[serde(default = "grazing")]
    grazing_cos: f64,
}

#[derive(Deserialize)]
struct Design {
    #[serde(default)]
    flip_u: bool,
    #[serde(default)]
    flip_v: bool,
}

fn grazing() -> f64 {
    0.2
}

pub(crate) enum PointPlane {
    Memory(Vec<[f32; 3]>),
    Disk(memmap2::Mmap),
}

impl std::ops::Deref for PointPlane {
    type Target = [[f32; 3]];
    fn deref(&self) -> &Self::Target {
        match self {
            Self::Memory(data) => data,
            Self::Disk(map) => {
                // Offset zero is page-aligned. Every f32 bit pattern is valid.
                let (head, rows, tail) = unsafe { map.align_to::<[f32; 3]>() };
                assert!(head.is_empty() && tail.is_empty());
                rows
            }
        }
    }
}

pub(crate) enum Positions {
    Narrow(PointPlane),
    Wide(Vec<[f64; 3]>),
}

impl Positions {
    pub(crate) fn view(&self) -> (*const std::ffi::c_void, bool) {
        match self {
            Self::Narrow(values) => (values.as_ptr().cast(), false),
            Self::Wide(values) => (values.as_ptr().cast(), true),
        }
    }
    pub(crate) fn point(&self, i: usize) -> [f64; 3] {
        match self {
            Self::Narrow(values) => values[i].map(f64::from),
            Self::Wide(values) => values[i],
        }
    }
}

pub(crate) struct FixedTop {
    pub(crate) eligible: Vec<u8>,
    pub(crate) uv: Vec<[f32; 2]>,
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) enum AtlasDetail {
    Coverage,
    Surface,
    Top,
}

pub(crate) enum BakeScope {
    Surface,
    Top,
    Projected(Vec<u8>),
}

pub(crate) struct AtlasGeometry {
    pub(crate) positions: Positions,
    pub(crate) ids: Vec<i32>,
}

pub struct MaterialAtlas {
    pub(crate) side: usize,
    pub(crate) owner: FaceIndices,
    geometry: Option<AtlasGeometry>,
    pub(crate) protected: Vec<u8>,
    pub(crate) collision: Vec<u8>,
    pub(crate) allowed: Vec<u8>,
    pub(crate) top: Option<FixedTop>,
}

struct AtlasFlags {
    owner: FaceIndices,
    protected: Vec<u8>,
    collision: Vec<u8>,
    allowed: Vec<u8>,
}

fn allowed_ids(allowed: &[u8]) -> Vec<i32> {
    allowed.iter().enumerate().filter_map(|(i, &ok)| (ok != 0).then_some(i as i32)).collect()
}

fn open_atlas(cache: &Path, material: &str, step: usize) -> Result<(MappingReport, CacheReader)> {
    if !(1..=ATLAS).contains(&step) {
        return Err("原 UV 缓存的采样间隔无效".into());
    }
    let report = MappingReport::read(cache)?;
    if !report.uv_unchanged {
        return Err("登记缓存未通过原 UV 校验".into());
    }
    let map = CacheReader::open(&report.atlas_path(cache, material)?)?;
    Ok((report, map))
}

fn read_flags(map: &mut CacheReader, step: usize) -> Result<AtlasFlags> {
    let ([owner, _, collision, protected], side, step) = crate::surface_levels::select(map, step);
    let plane = [Some(side), Some(side)];
    let owner = FaceIndices::read(map, owner, &plane, step)?;
    let protected: Vec<u8> = map.array(protected, &plane, step)?;
    let collision: Vec<u8> = map.array(collision, &plane, step)?;
    Ok(atlas_flags(owner, protected, collision))
}

fn atlas_flags(owner: FaceIndices, mut protected: Vec<u8>, mut collision: Vec<u8>) -> AtlasFlags {
    let allowed: Vec<u8> = owner
        .iter()
        .zip(protected.iter_mut().zip(&mut collision))
        .map(|(owner, (protected, collision))| {
            // Export canonical bool bytes even for legacy uint8 masks.
            *protected = u8::from(*protected != 0);
            *collision = u8::from(*collision != 0);
            u8::from(owner >= 0 && *protected == 0 && *collision == 0)
        })
        .collect();
    AtlasFlags { owner, protected, collision, allowed }
}

fn read_positions(map: &mut CacheReader, step: usize) -> Result<Positions> {
    let ([_, name, _, _], side, step) = crate::surface_levels::select(map, step);
    let xyz = [Some(side), Some(side), Some(3)];
    match map.array_format(name)? {
        (b'f', 4, _) => Ok(Positions::Narrow(PointPlane::Memory(map.array(name, &xyz, step)?))),
        (b'f', 8, _) => Ok(Positions::Wide(map.array(name, &xyz, step)?)),
        _ => Err("原 UV 缓存的表面坐标格式无效".into()),
    }
}

impl MaterialAtlas {
    #[cfg(test)]
    pub(crate) fn test_plane(side: usize) -> Self {
        let size = side * side;
        let mut atlas = Self::from_coverage(side, crate::registration_atlas::Coverage {
            owner: vec![0; size], protected: vec![0; size], collision: vec![0; size],
        });
        atlas.geometry = Some(AtlasGeometry {
            positions: Positions::Wide((0..size).map(|i| [(i % side) as f64, (i / side) as f64, 0.]).collect()),
            ids: allowed_ids(&atlas.allowed),
        });
        atlas
    }

    pub(crate) fn from_coverage(side: usize, atlas: crate::registration_atlas::Coverage) -> Self {
        Self::from_flags(side, atlas_flags(FaceIndices::Narrow(atlas.owner), atlas.protected, atlas.collision))
    }

    fn from_flags(side: usize, flags: AtlasFlags) -> Self {
        let AtlasFlags { owner, protected, collision, allowed } = flags;
        Self { side, geometry: None, owner, protected, collision, allowed, top: None }
    }

    pub(crate) fn high_surface((raw, pages): (crate::registration_atlas::Coverage, memmap2::Mmap), cache: &Path, bundle: &Path, top: bool) -> Result<Self> {
        let AtlasFlags { owner, protected, collision, allowed } =
            atlas_flags(FaceIndices::Narrow(raw.owner), raw.protected, raw.collision);
        if pages.len() != allowed.len() * size_of::<[f32; 3]>() {
            return Err("8K 表面坐标不完整".into());
        }
        let positions = Positions::Narrow(PointPlane::Disk(pages));
        let ids = allowed_ids(&allowed);
        let mut atlas = Self { side: 8192, geometry: Some(AtlasGeometry { positions, ids }),
            owner, protected, collision, allowed, top: None };
        if top {
            let report = MappingReport::read(cache)?;
            let view = report.view_names.iter().position(|name| name == "top").ok_or("缺少顶视投影")?;
            atlas.top = Some(atlas.fixed_top(cache, bundle, view)?);
        }
        Ok(atlas)
    }

    pub(crate) fn bake_surface(
        cache: PathBuf,
        bundle: PathBuf,
        material: String,
        step: usize,
        detail: AtlasDetail,
    ) -> Result<Self> {
        if detail == AtlasDetail::Coverage {
            // Keep face ownership for gutter expansion. UV-only previews can
            // skip the 3D coordinate plane and the list of paintable IDs.
            let (_, mut map) = open_atlas(&cache, &material, step)?;
            let side = (ATLAS - step / 2).div_ceil(step);
            return Ok(Self::from_flags(side, read_flags(&mut map, step)?));
        }
        Self::load(Request {cache, bundle, material, step, surface_only: detail != AtlasDetail::Top})
    }

    pub(crate) fn geometry(&self) -> std::result::Result<&AtlasGeometry, &'static str> {
        self.geometry.as_ref().ok_or("当前 UV 图集缺少三维表面")
    }

    pub(crate) fn positions(&self) -> Option<&Positions> {
        self.geometry.as_ref().map(|surface| &surface.positions)
    }

    pub(crate) fn into_masks(self, written: Vec<u8>, scope: BakeScope) -> Result<[Vec<u8>; 4]> {
        let eligible = match scope {
            BakeScope::Surface => self.allowed,
            BakeScope::Top => self.top.ok_or("烘焙图集缺少顶视投影")?.eligible,
            BakeScope::Projected(mask) => mask,
        };
        Ok([self.protected, self.collision, written, eligible])
    }

    /// A UV-only bake reports eligibility, but neither samples projected
    /// UVs nor retains positions or a list of every paintable texel.
    pub(crate) fn bake_masks(
        cache: &Path, bundle: &Path, material: &str, step: usize,
    ) -> Result<(Self, Vec<u8>)> {
        let (report, mut map) = open_atlas(cache, material, step)?;
        let view = report.view_names.iter().position(|name| name == "top")
            .ok_or("登记缓存缺少顶视投影")?;
        let side = (ATLAS - step / 2).div_ceil(step);
        let atlas = Self::from_flags(side, read_flags(&mut map, step)?);
        let top = TopLookup::read(cache, bundle, view)?;
        let ([_, name, _, _], source, stride) = crate::surface_levels::select(&map, step);
        let shape = [Some(source), Some(source), Some(3)];
        macro_rules! visit {
            ($kind:ty) => {{
                map.map_grid::<[$kind; 3]>(name, &shape, stride, |first, positions, mask| {
                    top.project(&atlas, first, |i| positions[i].map(f64::from), mask, None)
                })?
            }};
        }
        let eligible = match map.array_format(name)? {
            (b'f', 4, _) => visit!(f32),
            (b'f', 8, _) => visit!(f64),
            _ => return Err("原 UV 缓存的表面坐标格式无效".into()),
        };
        Ok((atlas, eligible))
    }

    pub(crate) fn region_texels(
        cache: &Path, material: &str, step: usize,
    ) -> Result<(FaceIndices, Vec<i32>)> {
        let (_, mut map) = open_atlas(cache, material, step)?;
        let AtlasFlags { owner, allowed, .. } = read_flags(&mut map, step)?;
        Ok((owner, allowed_ids(&allowed)))
    }

    pub(crate) fn brush_positions(cache: &Path, material: &str, step: usize) -> Result<Positions> {
        let (_, mut map) = open_atlas(cache, material, step)?;
        read_positions(&mut map, step)
    }

    fn load(request: Request) -> Result<Self> {
        let Request {
            cache,
            bundle,
            material,
            step,
            surface_only,
        } = request;
        let (report, mut map) = open_atlas(&cache, &material, step)?;
        let positions = read_positions(&mut map, step)?;
        let AtlasFlags { owner, protected, collision, allowed } = read_flags(&mut map, step)?;
        let ids = allowed_ids(&allowed);
        let mut atlas = Self {
            side: (ATLAS - step / 2).div_ceil(step),
            owner,
            geometry: Some(AtlasGeometry { positions, ids }),
            protected,
            collision,
            allowed,
            top: None,
        };
        if !surface_only {
            let view = report
                .view_names
                .iter()
                .position(|name| name == "top")
                .ok_or("登记缓存缺少顶视投影")?;
            atlas.top = Some(atlas.fixed_top(&cache, &bundle, view)?);
        }
        Ok(atlas)
    }

    fn fixed_top(&self, cache: &Path, bundle: &Path, view: usize) -> Result<FixedTop> {
        let geometry = self.geometry()?;
        let top = TopLookup::read(cache, bundle, view)?;
        let mut eligible = vec![0; self.allowed.len()];
        let mut uv = vec![[0.0; 2]; self.allowed.len()];
        top.project(self, 0, |i| geometry.positions.point(i), &mut eligible, Some(&mut uv))?;
        Ok(FixedTop { eligible, uv })
    }
}

struct TopLookup {
    camera: TopProjection,
    receiver: Vec<u8>,
    protected: Vec<u8>,
    choices: Vec<i64>,
    scores: Vec<f64>,
}

impl TopLookup {
    fn read(cache: &Path, bundle: &Path, view: usize) -> Result<Self> {
        let cameras: Cameras =
            serde_json::from_reader(BufReader::new(File::open(bundle.join("cameras.json"))?))?;
        let options: Options = serde_json::from_reader(BufReader::new(File::open(
            cache.join("resolved_config.json"),
        )?))?;
        let image = |name: &str| {
            read_material(
                BufReader::new(File::open(bundle.join("top").join(name))?),
                1,
                0,
                "",
            )
        };
        let ([width, height], receiver) = image("receiver.png")?;
        let (size, protected) = image("protected.png")?;
        if size != [width, height] {
            return Err("旧顶视投影的接收区或保护区像素格式无效".into());
        }
        let mut camera = TopProjection {
            center: cameras.center,
            right: cameras.views.top.right,
            up: cameras.views.top.up,
            span: cameras.views.top.span,
            grazing: options.grazing_cos,
            view: view as i64,
            width,
            height,
            flip_u: options.designs.top.flip_u,
            flip_v: options.designs.top.flip_v,
        };
        let mut faces = CacheReader::open(&cache.join("mapping/faces.npz"))?;
        let (kind, width, dims) = faces.array_format("scores")?;
        let [count, views] = dims[..] else {
            return Err("旧顶视投影的三角面评分格式无效".into());
        };
        if view >= views {
            return Err("旧顶视投影的三角面评分缺少顶视通道".into());
        }
        let shape = [Some(count)];
        let choices: Vec<i64> = match faces.array_format("choice")? {
            (b'i', 2, _) => faces
                .array::<i16>("choice", &shape, 1)?
                .into_iter()
                .map(i64::from)
                .collect(),
            (b'i', 4, _) => faces
                .array::<i32>("choice", &shape, 1)?
                .into_iter()
                .map(i64::from)
                .collect(),
            (b'i', 8, _) => faces.array("choice", &shape, 1)?,
            _ => return Err("旧顶视投影的三角面索引格式无效".into()),
        };
        let shape = [Some(count), Some(views)];
        let scores = match (kind, width) {
            (b'f', 4) => {
                camera.grazing = f64::from(camera.grazing as f32);
                faces.array::<f32>("scores", &shape, 1)?
                    .into_iter().skip(view).step_by(views).map(f64::from).collect()
            }
            (b'f', 8) => faces.array::<f64>("scores", &shape, 1)?
                .into_iter().skip(view).step_by(views).collect(),
            _ => return Err("旧顶视投影的三角面评分格式无效".into()),
        };
        Ok(Self { camera, receiver, protected, choices, scores })
    }

    fn project(
        &self,
        atlas: &MaterialAtlas,
        first: usize,
        point: impl Fn(usize) -> [f64; 3],
        eligible: &mut [u8],
        uv: Option<&mut [[f32; 2]]>,
    ) -> Result<()> {
        if !project_top(
            &self.camera, atlas.owner.iter().skip(first), &atlas.allowed[first..], &self.choices,
            |i| self.scores[i], point, [&self.receiver, &self.protected], (eligible, uv),
        ) {
            return Err("旧顶视投影的图集引用了不存在的三角面".into());
        }
        Ok(())
    }
}

#[repr(C)]
pub struct AtlasView {
    owner: *const u8,
    positions: *const u8,
    protected: *const u8,
    collision: *const u8,
    allowed: *const u8,
    ids: *const i32,
    id_count: usize,
    eligible: *const u8,
    uv: *const [f32; 2],
    side: usize,
    owner_wide: bool,
    positions_wide: bool,
}

/// Return a read-only view that borrows the atlas until the handle is released.
///
/// # Safety
/// Request is readable through length; view and the error buffer are writable.
/// Returned rows remain valid only while the caller owns the atlas handle.
#[no_mangle]
pub unsafe extern "C" fn arachne_load_material_atlas_v2(
    request: *const u8,
    length: usize,
    view: &mut AtlasView,
    error: *mut u8,
    capacity: usize,
) -> *mut MaterialAtlas {
    let load = || -> Result<MaterialAtlas> {
        let input = unsafe { std::slice::from_raw_parts(request, length) };
        MaterialAtlas::load(serde_json::from_slice(input)?)
    };
    let atlas = match load() {
        Ok(atlas) => Box::new(atlas),
        Err(failure) => {
            if capacity > 0 {
                let count = write_error(Err(failure), error, capacity - 1);
                unsafe {
                    *error.add(count) = 0;
                }
            }
            return null_mut();
        }
    };
    let Ok(geometry) = atlas.geometry() else { return null_mut() };
    let (owner, owner_wide) = atlas.owner.view();
    *view = AtlasView {
        owner,
        positions: match &geometry.positions {
            Positions::Narrow(values) => values.as_ptr().cast(),
            Positions::Wide(values) => values.as_ptr().cast(),
        },
        protected: atlas.protected.as_ptr(),
        collision: atlas.collision.as_ptr(),
        allowed: atlas.allowed.as_ptr(),
        ids: geometry.ids.as_ptr(),
        id_count: geometry.ids.len(),
        eligible: atlas
            .top
            .as_ref()
            .map_or(std::ptr::null(), |top| top.eligible.as_ptr()),
        uv: atlas
            .top
            .as_ref()
            .map_or(std::ptr::null(), |top| top.uv.as_ptr()),
        side: atlas.side,
        owner_wide,
        positions_wide: matches!(geometry.positions, Positions::Wide(_)),
    };
    Box::into_raw(atlas)
}

/// # Safety
/// Handle was returned by a successful atlas load. No remaining views
/// or slices borrow its rows.
#[no_mangle]
pub unsafe extern "C" fn arachne_free_material_atlas_v1(atlas: *mut MaterialAtlas) {
    drop(unsafe { Box::from_raw(atlas) });
}
