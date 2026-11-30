//! Project authored pressure stamps onto the writable UV atlas.

use super::Result;
use crate::material_atlas::Positions;
use crate::material_mesh::MaterialMesh;
use crate::mesh_pick::{cross, difference, dot, normalized, RegisteredFacePicker};
use crate::paint_channel::{
    spatial_records, spatial_span, spatial_stamp_distance, spatial_stamp_opacity,
};
use crate::registration_cache::FaceIndices;
use serde::Deserialize;

type Point = [f32; 3];

#[derive(Deserialize)]
#[serde(untagged)]
enum Stamp {
    Pressure([f64; 7]),
    Fixed([f64; 6]),
}

impl Stamp {
    fn unpack(&self) -> (Point, Point, f64) {
        let ([x, y, z, nx, ny, nz], pressure) = match *self {
            Self::Pressure([x, y, z, nx, ny, nz, pressure]) => ([x, y, z, nx, ny, nz], pressure),
            Self::Fixed(values) => (values, 1.0),
        };
        (
            [x as f32, y as f32, z as f32],
            [nx as f32, ny as f32, nz as f32],
            pressure,
        )
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct BrushStroke {
    stamps: Vec<Stamp>,
    radius: f64,
    hardness: f64,
    opacity: f64,
    #[serde(default)]
    mirror_x: bool,
    pub(super) value: f32,
    pub(super) surface_binding: Option<String>,
}

struct Hit {
    point: Point,
    normal: Point,
    object: i64,
    strength: f64,
}

pub(super) struct BrushIndex {
    index: Coordinates,
    faces: RegisteredFacePicker,
}

enum Coordinates {
    Narrow(Vec<u64>),
    Wide(Vec<i32>),
}

#[derive(Default)]
pub(super) struct BrushScratch {
    slots: Vec<u32>,
    candidates: Vec<usize>,
}

impl BrushIndex {
    pub(super) fn new(positions: &Positions, ids: &[i32], mesh: &MaterialMesh) -> Self {
        let index = match positions {
            Positions::Narrow(positions) => Coordinates::Narrow(spatial_records(positions, ids)),
            Positions::Wide(positions) => {
                let mut ids = ids.to_vec();
                ids.sort_unstable_by(|&a, &b| {
                    positions[a as usize][0]
                        .total_cmp(&positions[b as usize][0])
                        .then(a.cmp(&b))
                });
                Coordinates::Wide(ids)
            }
        };
        Self {
            index,
            faces: RegisteredFacePicker::new(&mesh.target),
        }
    }

    fn hits(
        &self,
        stroke: &BrushStroke,
        mesh: &MaterialMesh,
        candidates: &mut Vec<usize>,
        mut sample: impl FnMut(Hit),
    ) {
        for stamp in &stroke.stamps {
            let (point, normal, pressure) = stamp.unpack();
            if pressure == 0.0 {
                continue;
            }
            let Some(normal) = normalized(normal) else {
                continue;
            };
            let Some(face) = self.faces.pick(
                &mesh.target,
                &mesh.normals,
                point,
                normal,
                0.0005,
                candidates,
            ) else {
                continue;
            };
            let strength = stroke.opacity * pressure;
            sample(Hit {
                point,
                normal,
                object: mesh.objects.get(face).expect("registered face"),
                strength,
            });
            if !stroke.mirror_x || point[0].abs() < 0.0005 && normal[0].abs() < 0.001 {
                continue;
            }
            let mirror = |[x, y, z]: Point| [-x, y, z];
            let point = mirror(point);
            let normal = mirror(normal);
            let tolerance = (stroke.radius * 0.15).min(0.02) as f32;
            let Some(face) = self.faces.pick(
                &mesh.target,
                &mesh.normals,
                point,
                normal,
                tolerance,
                candidates,
            ) else {
                continue;
            };
            if mesh.protected[face] != 0 {
                continue;
            }
            let [a, b, c] = mesh.target[face];
            let Some(plane) = normalized(cross(difference(b, a), difference(c, a))) else {
                continue;
            };
            let distance = dot(difference(point, a), plane);
            let point = std::array::from_fn(|axis| point[axis] - distance * plane[axis]);
            sample(Hit {
                point,
                normal,
                object: mesh.objects.get(face).expect("registered face"),
                strength,
            });
        }
    }

    pub(super) fn samples(
        &self,
        stroke: &BrushStroke,
        surface: BrushSurface<'_>,
        scratch: &mut BrushScratch,
    ) -> Result<(Vec<i32>, Vec<f32>)> {
        if !(0.01..=2.0).contains(&stroke.radius) {
            return Err("三维蒙版笔触半径无效".into());
        }
        let BrushSurface {
            positions,
            owners,
            mesh,
            allowed,
        } = surface;
        scratch.slots.resize(allowed.len(), 0);
        let BrushScratch { slots, candidates } = scratch;
        let mut ids = Vec::new();
        let mut weights = Vec::<f32>::new();
        let mut record = |id: i32, weight: f32| {
            if !(weight > 0.0) {
                return;
            }
            let slot = &mut slots[id as usize];
            if *slot == 0 {
                ids.push(id);
                weights.push(weight);
                *slot = ids.len() as u32;
            } else {
                let best = &mut weights[*slot as usize - 1];
                *best = best.max(weight);
            }
        };
        let eligible = |id: i32, hit: &Hit| {
            let index = id as usize;
            if allowed[index] == 0 {
                return false;
            }
            owners.get(index).is_some_and(|face| {
                let face = face as usize;
                mesh.objects.get(face) == Some(hit.object)
                    && dot(mesh.normals[face], hit.normal) > 0.25
            })
        };
        let radius = stroke.radius as f32;
        let softness = (1.0 - stroke.hardness).max(0.001);
        match (&self.index, positions) {
            (Coordinates::Narrow(keys), Positions::Narrow(positions)) => {
                let depth_limit = (stroke.radius * 0.43) as f32;
                self.hits(stroke, mesh, candidates, |hit| {
                    let [start, end] = spatial_span(keys, hit.point[0], radius);
                    for &key in &keys[start..end] {
                        let id = key as i32;
                        let offset = difference(positions[id as usize], hit.point);
                        if offset[1].abs() >= radius || offset[2].abs() >= radius {
                            continue;
                        }
                        if let Some(distance) = spatial_stamp_distance(
                            offset,
                            dot(offset, hit.normal),
                            radius,
                            depth_limit,
                        ) {
                            if eligible(id, &hit) {
                                record(
                                    id,
                                    spatial_stamp_opacity(
                                        distance,
                                        softness as f32,
                                        hit.strength as f32,
                                    ),
                                );
                            }
                        }
                    }
                });
            }
            (Coordinates::Wide(order), Positions::Wide(positions)) => {
                self.hits(stroke, mesh, candidates, |hit| {
                    let [start, end] =
                        [hit.point[0] - radius, hit.point[0] + radius].map(|limit| {
                            order
                                .partition_point(|&id| positions[id as usize][0] < f64::from(limit))
                        });
                    let point = hit.point.map(f64::from);
                    let normal = hit.normal.map(f64::from);
                    for &id in &order[start..end] {
                        let [x, y, z]: [f64; 3] =
                            std::array::from_fn(|axis| positions[id as usize][axis] - point[axis]);
                        let depth = x * normal[0] + y * normal[1] + z * normal[2];
                        let distance = (x * x + y * y + z * z).sqrt() / stroke.radius;
                        if distance < 1.0
                            && depth.abs() < stroke.radius * 0.43
                            && eligible(id, &hit)
                        {
                            record(
                                id,
                                (((1.0 - distance) / softness).clamp(0.0, 1.0) * hit.strength)
                                    as f32,
                            );
                        }
                    }
                });
            }
            _ => unreachable!("brush index uses the registered position format"),
        }
        for &id in &ids {
            slots[id as usize] = 0;
        }
        Ok((ids, weights))
    }
}

pub(super) struct BrushSurface<'a> {
    pub(super) positions: &'a Positions,
    pub(super) owners: &'a FaceIndices,
    pub(super) mesh: &'a MaterialMesh,
    // Historically bound strokes may only write to currently writable UVs.
    pub(super) allowed: &'a [u8],
}
