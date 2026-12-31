//! Resolve masks on their authored surface and replay into current UVs.

use super::mask_brush::{BrushIndex, BrushScratch, BrushStroke, BrushSurface};
use super::{Result, SurfaceSource};
use crate::mask_replay::{MaskHistory, MaskPixels, RegionHistory};
use crate::material_atlas::{MaterialAtlas, Positions};
use crate::material_mesh::MaterialMesh;
use crate::mesh_pick::{face_components, pick_registered_face, RegionFill};
use crate::registration_cache::{CacheReader, FaceIndices};
use serde::Deserialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Region {
    Triangle,
    Polygon,
    Mesh,
    Island,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RegionStroke {
    region: Region,
    hit: [f32; 6],
    opacity: f32,
    pub(super) surface_binding: Option<String>,
}

struct Topology {
    edges: PathBuf,
    connectivity: [Option<Vec<i64>>; 2],
    polygon_groups: Option<(Vec<i64>, Vec<i64>)>,
}

impl Topology {
    fn new(cache: &Path) -> Self {
        Self {
            edges: cache.join("mapping/edges.npz"),
            connectivity: [None, None],
            polygon_groups: None,
        }
    }

    fn connectivity(&mut self, faces: usize, island: bool) -> Result<&[i64]> {
        let slot = &mut self.connectivity[usize::from(island)];
        if slot.is_none() {
            let mut cache = CacheReader::open(&self.edges)?;
            let edges: Vec<[i32; 2]> = cache.array("faces", &[None, Some(2)], 1)?;
            let seams: Option<Vec<u8>> = island
                .then(|| cache.array("seam", &[Some(edges.len())], 1))
                .transpose()?;
            let mut labels = vec![0; faces];
            if !face_components(&edges, seams.as_deref(), &mut labels) {
                return Err("材质蒙版的连接边索引无效".into());
            }
            *slot = Some(labels.into_iter().map(i64::from).collect());
        }
        Ok(slot.as_deref().expect("connectivity was prepared"))
    }

    fn selection<'a>(
        &'a mut self,
        mesh: &MaterialMesh,
        stroke: &RegionStroke,
        ink: f32,
        permitted: Option<&'a [u8]>,
    ) -> Result<Option<RegionFill<'a>>> {
        let [x, y, z, nx, ny, nz] = stroke.hit;
        let Some(face) = pick_registered_face(&mesh.target, &mesh.normals, [x, y, z], [nx, ny, nz])
        else {
            return Ok(None);
        };
        if mesh.protected[face] != 0 {
            return Ok(None);
        }
        let (groups, objects) = match stroke.region {
            Region::Triangle => (None, None),
            Region::Polygon => {
                let (polygons, objects) = self.polygon_groups.get_or_insert_with(|| {
                    (
                        mesh.polygons.iter().collect(),
                        mesh.objects.iter().collect(),
                    )
                });
                (Some(polygons.as_slice()), Some(objects.as_slice()))
            }
            mode => (
                Some(self.connectivity(mesh.target.len(), matches!(mode, Region::Island))?),
                None,
            ),
        };
        Ok(Some(RegionFill {
            face,
            groups,
            objects,
            permitted,
            opacity: stroke.opacity,
            ink,
        }))
    }
}

struct Reference {
    key: String,
    mesh: MaterialMesh,
    topology: Topology,
    owners: FaceIndices,
    ids: Vec<i32>,
    brush: Option<(Positions, BrushIndex)>,
}

pub(super) struct MaskSurfaces<'a> {
    current: &'a str,
    mesh: Option<&'a MaterialMesh>,
    topology: Topology,
    sources: &'a HashMap<String, SurfaceSource>,
    reference: Option<Reference>,
    brush: Option<BrushIndex>,
    scratch: BrushScratch,
    step: usize,
}

impl<'a> MaskSurfaces<'a> {
    pub(super) fn new(
        current: &'a str,
        mesh: Option<&'a MaterialMesh>,
        cache: &Path,
        sources: &'a HashMap<String, SurfaceSource>,
        step: usize,
    ) -> Self {
        Self {
            current,
            mesh,
            topology: Topology::new(cache),
            sources,
            reference: None,
            brush: None,
            scratch: BrushScratch::default(),
            step,
        }
    }

    fn prepare_reference(&mut self, key: &str) -> Result<()> {
        if self
            .reference
            .as_ref()
            .is_some_and(|source| source.key == key)
        {
            return Ok(());
        }
        // Retain one historical atlas at a time. Only spatial brushes need
        // its position map, so load that lazily on the first such stroke.
        self.reference = None;
        let source = &self.sources.get(key).ok_or("绘制表面版本尚未准备")?.source;
        let mesh = MaterialMesh::load(&source.bundle, &source.cache_run.join("mapping/faces.npz"))?;
        let (owners, ids) =
            MaterialAtlas::region_texels(&source.cache_run, &source.material, self.step)?;
        self.reference = Some(Reference {
            key: key.to_owned(),
            mesh,
            topology: Topology::new(&source.cache_run),
            owners,
            ids,
            brush: None,
        });
        Ok(())
    }

    pub(super) fn local_regions<'s>(
        &mut self,
        strokes: impl ExactSizeIterator<Item = Option<(&'s RegionStroke, f32)>> + Clone,
        atlas: &MaterialAtlas,
    ) -> Result<Option<MaskPixels>> {
        let Some(mesh) = self.mesh else { return Ok(None) };
        // Two passes over the owners are only worthwhile for repeated fills
        // where a face table is substantially smaller than the atlas.
        if strokes.len() < 4 || !strokes.clone().all(|entry| {
            entry.is_some_and(|(region, _)| region.surface_binding.as_deref()
                .is_none_or(|key| key == self.current))
        }) {
            return Ok(None);
        }
        let Ok(surface) = atlas.geometry() else { return Ok(None) };
        if mesh.target.len() > surface.ids.len() / 2 {
            return Ok(None);
        }
        let mut history = RegionHistory::new(mesh.target.len());
        for (stroke, ink) in strokes.flatten() {
            if let Some(region) = self.topology.selection(mesh, stroke, ink, None)? {
                history.append(&region);
            }
        }
        Ok(Some(history.finish(&surface.ids, &atlas.owner)))
    }

    pub(super) fn append_region(
        &mut self,
        stroke: &RegionStroke,
        ink: f32,
        atlas: &MaterialAtlas,
        history: &mut MaskHistory,
        allowed: &[u8],
    ) -> Result<()> {
        if let Some(key) = stroke
            .surface_binding
            .as_deref()
            .filter(|&key| key != self.current)
        {
            self.prepare_reference(key)?;
            let source = self
                .reference
                .as_mut()
                .expect("reference surface was prepared");
            if let Some(region) =
                source
                    .topology
                    .selection(&source.mesh, stroke, ink, Some(allowed))?
            {
                history.append_region(&region, &source.ids, &source.owners);
            }
        } else {
            let mesh = self.mesh.ok_or("三维蒙版填充缺少登记模型表面")?;
            if let Some(region) = self.topology.selection(mesh, stroke, ink, None)? {
                let surface = atlas.geometry()?;
                history.append_region(&region, &surface.ids, &atlas.owner);
            }
        }
        Ok(())
    }

    pub(super) fn brush_samples(
        &mut self,
        stroke: &BrushStroke,
        atlas: &MaterialAtlas,
        allowed: &[u8],
    ) -> Result<(Vec<i32>, Vec<f32>)> {
        if let Some(key) = stroke
            .surface_binding
            .as_deref()
            .filter(|&key| key != self.current)
        {
            self.prepare_reference(key)?;
            let reference = self
                .reference
                .as_mut()
                .expect("reference surface was prepared");
            if reference.brush.is_none() {
                let source = &self.sources[key].source;
                let positions =
                    MaterialAtlas::brush_positions(&source.cache_run, &source.material, self.step)?;
                let index = BrushIndex::new(&positions, &reference.ids, &reference.mesh);
                reference.brush = Some((positions, index));
            }
            let (positions, index) = reference
                .brush
                .as_ref()
                .expect("reference brush index was prepared");
            index.samples(
                stroke,
                BrushSurface {
                    positions,
                    owners: &reference.owners,
                    mesh: &reference.mesh,
                    allowed,
                },
                &mut self.scratch,
            )
        } else {
            let mesh = self.mesh.ok_or("三维蒙版笔触缺少登记模型表面")?;
            let surface = atlas.geometry()?;
            let index = self
                .brush
                .get_or_insert_with(|| BrushIndex::new(&surface.positions, &surface.ids, mesh));
            index.samples(
                stroke,
                BrushSurface {
                    positions: &surface.positions,
                    owners: &atlas.owner,
                    mesh,
                    allowed: &atlas.allowed,
                },
                &mut self.scratch,
            )
        }
    }
}
