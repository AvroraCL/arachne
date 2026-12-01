//! Replay legacy modeling changes with Blender's float32 matrix convention.

use crate::blender_json::return_plan;
use crate::mesh_vectors::blender_unit;
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeSet, HashMap},
    slice::{from_raw_parts, from_raw_parts_mut},
};

pub(crate) type Matrix = [[f32; 4]; 4];
type Point = [f32; 3];

fn dot(row: [f32; 4], column: [f32; 4]) -> f32 {
    // Mathutils rounds each product to f32, adds in f64, then stores f32.
    row.into_iter()
        .zip(column)
        .fold(0.0_f64, |sum, (a, b)| sum + f64::from(a * b)) as f32
}

fn multiply(left: &Matrix, right: &Matrix) -> Matrix {
    left.map(|row| std::array::from_fn(|j| dot(row, right.map(|column| column[j]))))
}

pub(crate) fn transform_point(matrix: &Matrix, [x, y, z]: Point) -> Point {
    std::array::from_fn(|i| dot(matrix[i], [x, y, z, 1.0]))
}

fn transform_points(matrix: &Matrix, points: &mut [Point]) {
    for point in points {
        *point = transform_point(matrix, *point);
    }
}

fn inverse_transposed(matrix: &Matrix) -> Option<[Point; 3]> {
    let [[a, b, c, _], [d, e, f, _], [g, h, i, _], _] = *matrix;
    let cofactors = [
        [e * i - f * h, f * g - d * i, d * h - e * g],
        [c * h - b * i, a * i - c * g, b * g - a * h],
        [b * f - c * e, c * d - a * f, a * e - b * d],
    ];
    // Mathutils expands down the first column in f32 and divides each
    // cofactor independently before transforming normals.
    let determinant = a * cofactors[0][0] - d * (b * i - c * h) + g * cofactors[2][0];
    (determinant != 0.0).then(|| cofactors.map(|row| row.map(|value| value / determinant)))
}

pub(crate) fn transform_blender_surface(
    world: &Matrix,
    signed_volume: f64,
    points: &mut [Point],
    polygon_normals: &mut [Point],
    vertex_normals: &mut [Point],
) -> Option<()> {
    let normal_basis = inverse_transposed(world)?;
    transform_points(world, points);
    let flip = signed_volume < 0.0;
    for normal in polygon_normals.iter_mut().chain(vertex_normals) {
        let transformed = normal_basis.map(|row| crate::mesh_vectors::blender_dot(row, *normal) as f32);
        let unit = blender_unit(transformed);
        *normal = if flip { unit.map(|value| -value) } else { unit };
    }
    Some(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    basis: [[f64; 4]; 4],
    inverse: [[f64; 4]; 4],
    steps: Vec<Step>,
    vertex_counts: HashMap<String, usize>,
}

#[derive(Deserialize)]
struct Step {
    matrix: [f64; 16],
    targets: Vec<Target>,
}

#[derive(Deserialize)]
struct Target {
    object: String,
    vertices: Option<Vec<i64>>,
}

#[derive(Serialize)]
struct Plan {
    delta: Matrix,
    meshes: IndexMap<String, VertexTransfer>,
    objects: Vec<String>,
}

#[derive(Serialize)]
#[serde(tag = "transfer", rename_all = "camelCase")]
enum VertexTransfer {
    All,
    Bulk { indices: BTreeSet<u32> },
    Sparse { indices: BTreeSet<u32> },
}

const INVALID_VERTEX: &str = "建模命令顶点超出原拓扑范围";
const INVALID_OBJECT: &str = "建模命令引用了不存在的原模型物体";

fn plan(request: Request) -> Result<Vec<Plan>, &'static str> {
    let basis = request.basis.map(|row| row.map(|value| value as f32));
    let inverse = request.inverse.map(|row| row.map(|value| value as f32));
    request
        .steps
        .into_iter()
        .map(|step| {
            let world =
                std::array::from_fn(|i| std::array::from_fn(|j| step.matrix[j * 4 + i] as f32));
            let delta = multiply(&multiply(&inverse, &world), &basis);
            let mut meshes: IndexMap<_, BTreeSet<_>> = IndexMap::new();
            let mut objects = Vec::new();
            for target in step.targets {
                let &vertex_count = request
                    .vertex_counts
                    .get(&target.object)
                    .ok_or(INVALID_OBJECT)?;
                if let Some(vertices) = target.vertices {
                    let selected = meshes.entry(target.object).or_default();
                    for vertex in vertices {
                        let vertex = u32::try_from(vertex).map_err(|_| INVALID_VERTEX)?;
                        if vertex as usize >= vertex_count {
                            return Err(INVALID_VERTEX);
                        }
                        selected.insert(vertex);
                    }
                } else {
                    objects.push(target.object);
                }
            }
            let meshes = meshes
                .into_iter()
                .map(|(name, indices)| {
                    let vertex_count = request.vertex_counts[&name];
                    let count = indices.len();
                    if count == 0 {
                        return Err(INVALID_VERTEX);
                    }
                    let transfer = if count == vertex_count {
                        VertexTransfer::All
                    } else if count >= vertex_count.div_ceil(16).max(1024) {
                        // Blender's bulk RNA methods copy even the untouched vertices.
                        VertexTransfer::Bulk { indices }
                    } else {
                        VertexTransfer::Sparse { indices }
                    };
                    Ok((name, transfer))
                })
                .collect::<Result<_, _>>()?;
            Ok(Plan {
                delta,
                meshes,
                objects,
            })
        })
        .collect()
}

/// # Safety
/// Input has length readable bytes, and size is writable and disjoint.
#[no_mangle]
pub unsafe extern "C" fn arachne_blender_model_steps_v2(
    input: *const u8,
    length: usize,
    size: &mut usize,
) -> *mut u8 {
    let bytes = unsafe { from_raw_parts(input, length) };
    let result = serde_json::from_slice::<Request>(bytes)
        .map_err(|_| "旧工程建模命令无效")
        .and_then(plan)
        .map(|steps| serde_json::to_vec(&steps));
    return_plan(result, size)
}

/// # Safety
/// Matrices are disjoint and contain four initialized rows of four floats.
/// Inverse is null when the result is a new object world matrix.
#[no_mangle]
pub unsafe extern "C" fn arachne_blender_model_matrix_v1(
    delta: &Matrix,
    world: &Matrix,
    inverse: *const Matrix,
    output: &mut Matrix,
) {
    *output = if let Some(inverse) = unsafe { inverse.as_ref() } {
        multiply(&multiply(inverse, delta), world)
    } else {
        multiply(delta, world)
    };
}

/// # Safety
/// Positions are initialized with count writable XYZ rows, disjoint from matrix.
#[no_mangle]
pub unsafe extern "C" fn arachne_blender_model_vertices_v1(
    matrix: &Matrix,
    positions: *mut Point,
    count: usize,
) {
    transform_points(matrix, unsafe { from_raw_parts_mut(positions, count) });
}

/// # Safety
/// Positions are initialized with vertex_count writable XYZ rows, disjoint
/// from matrix and the count initialized indices in selection.
#[no_mangle]
pub unsafe extern "C" fn arachne_blender_model_indexed_vertices_v1(
    matrix: &Matrix,
    positions: *mut Point,
    vertex_count: usize,
    selection: *const u32,
    count: usize,
) -> bool {
    let positions = unsafe { from_raw_parts_mut(positions, vertex_count) };
    for &index in unsafe { from_raw_parts(selection, count) } {
        let Some(point) = positions.get_mut(index as usize) else {
            return false;
        };
        *point = transform_point(matrix, *point);
    }
    true
}
