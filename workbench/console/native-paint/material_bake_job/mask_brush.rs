//! Project authored pressure stamps onto the writable UV atlas.

use super::Result;
use crate::material_atlas::Positions;
use crate::material_mesh::MaterialMesh;
use crate::mesh_pick::{cross, difference, dot, normalized, RegisteredFacePicker};
use crate::paint_channel::{spatial_stamp_distance, spatial_stamp_opacity};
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
    Narrow(BrushGrid),
    Wide(Vec<i32>),
}

#[derive(Default)]
pub(super) struct BrushScratch {
    slots: Vec<u32>,
    candidates: Vec<usize>,
}

// Pack texels from neighbouring cells together. Unlike a sorted X slab,
// a small dab only visits nearby rows in all three dimensions. The fixed
// grid adds 32 KiB on 64-bit targets and each texel needs just its i32 ID.
struct BrushGrid {
    origin: Point,
    scale: Point,
    offsets: Vec<usize>,
    ids: Vec<i32>,
}

impl BrushGrid {
    const SIDE: usize = 16;

    fn cell(&self, point: Point) -> [usize; 3] {
        std::array::from_fn(|i| {
            let t = (point[i] - self.origin[i]) * self.scale[i];
            (t as usize).min(Self::SIDE - 1)
        })
    }

    fn index([x, y, z]: [usize; 3]) -> usize {
        (z * Self::SIDE + y) * Self::SIDE + x
    }

    fn new(positions: &[Point], ids: &[i32], [origin, end]: [Point; 2]) -> Self {
        let mut grid = Self {
            origin,
            scale: std::array::from_fn(|axis| {
                let scale = Self::SIDE as f32 / (end[axis] - origin[axis]);
                if scale.is_finite() {
                    scale
                } else {
                    0.
                }
            }),
            offsets: vec![0; Self::SIDE.pow(3) + 1],
            ids: vec![0; ids.len()],
        };
        for &id in ids {
            let bucket = Self::index(grid.cell(positions[id as usize]));
            grid.offsets[bucket] += 1;
        }
        // Prefix sums are the end of each bucket. Filling backwards leaves
        // its start in the same slot, with one sentinel at the very end.
        let mut end = 0;
        for offset in &mut grid.offsets {
            end += *offset;
            *offset = end;
        }
        for &id in ids.iter().rev() {
            let bucket = Self::index(grid.cell(positions[id as usize]));
            let cursor = &mut grid.offsets[bucket];
            *cursor -= 1;
            grid.ids[*cursor] = id;
        }
        grid
    }

    fn visit(
        &self,
        positions: &[Point],
        center: Point,
        radius: f32,
        mut emit: impl FnMut(i32, Point),
    ) {
        let low = center.map(|v| v - radius);
        let high = center.map(|v| v + radius);
        let [x0, y0, z0] = self.cell(low);
        let [x1, y1, z1] = self.cell(high);
        for z in z0..=z1 {
            for y in y0..=y1 {
                let start = self.offsets[Self::index([x0, y, z])];
                let end = self.offsets[Self::index([x1, y, z]) + 1];
                for &id in &self.ids[start..end] {
                    let point = positions[id as usize];
                    // Retain the exact half-open X window of spatial_span
                    // and the original strict f32 Y/Z offset comparisons.
                    if !(low[0] <= point[0] && point[0] < high[0]) {
                        continue;
                    }
                    let offset = difference(point, center);
                    if offset[1].abs() < radius && offset[2].abs() < radius {
                        emit(id, offset);
                    }
                }
            }
        }
    }
}

impl BrushIndex {
    pub(super) fn new(positions: &Positions, ids: &[i32], mesh: &MaterialMesh) -> Self {
        let index = match positions {
            Positions::Narrow(positions) => {
                Coordinates::Narrow(BrushGrid::new(positions, ids, mesh.bounds))
            }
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
            (Coordinates::Narrow(grid), Positions::Narrow(positions)) => {
                let depth_limit = (stroke.radius * 0.43) as f32;
                self.hits(stroke, mesh, candidates, |hit| {
                    grid.visit(positions, hit.point, radius, |id, offset| {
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
                    });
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

#[test]
fn grid_candidates_match_sorted_slabs_for_clamped_and_flat_surfaces() {
    use crate::paint_channel::{spatial_records, spatial_span};
    let mut points = vec![
        [-0., 0., 0.],
        [0., -0., 0.],
        [-0.5, 0., 0.],
        [0.5, 0., 0.],
        [0., 0.5, 0.],
        [0., 0., -0.5],
        [1., 1., 1.],
        [f32::NAN, 0., 0.],
    ];
    for i in 0..4201 {
        points.push([3, 11, 19].map(|k| (i * k % 197) as f32 / 91. - 1.));
    }
    let ids: Vec<_> = (0..points.len() as i32).rev().collect();
    let keys = spatial_records(&points, &ids);
    for bounds in [[[-1.; 3], [1.; 3]], [[-0.6, 0., 0.], [0.6, 0., 0.]]] {
        let grid = BrushGrid::new(&points, &ids, bounds);
        for center in points.iter().copied().step_by(101) {
            for radius in [0.01, 0.113, 0.5, 2.] {
                let [start, end] = spatial_span(&keys, center[0], radius);
                let mut expected = Vec::new();
                for &key in &keys[start..end] {
                    let id = key as i32;
                    let delta = difference(points[id as usize], center);
                    if delta[1].abs() < radius && delta[2].abs() < radius {
                        expected.push((id, delta.map(f32::to_bits)));
                    }
                }
                let mut actual = Vec::new();
                grid.visit(&points, center, radius, |id, delta| {
                    actual.push((id, delta.map(f32::to_bits)));
                });
                expected.sort_unstable();
                actual.sort_unstable();
                assert_eq!(actual, expected);
            }
        }
    }
}
