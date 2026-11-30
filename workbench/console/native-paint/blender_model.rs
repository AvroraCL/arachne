//! Replay legacy modeling changes with Blender's float32 matrix convention.

use crate::blender_json::return_plan;
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeSet,
    slice::{from_raw_parts, from_raw_parts_mut},
};

type Matrix = [[f32; 4]; 4];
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

#[derive(Deserialize)]
struct Request {
    basis: [[f64; 4]; 4],
    inverse: [[f64; 4]; 4],
    steps: Vec<Step>,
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
    meshes: IndexMap<String, BTreeSet<usize>>,
    objects: Vec<String>,
}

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
                if let Some(vertices) = target.vertices {
                    let selected = meshes.entry(target.object).or_default();
                    for vertex in vertices {
                        selected.insert(
                            usize::try_from(vertex).map_err(|_| "建模命令顶点超出原拓扑范围")?,
                        );
                    }
                } else {
                    objects.push(target.object);
                }
            }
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
pub unsafe extern "C" fn arachne_blender_model_steps_v1(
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
    for point in unsafe { from_raw_parts_mut(positions, count) } {
        let [x, y, z] = *point;
        *point = std::array::from_fn(|i| dot(matrix[i], [x, y, z, 1.0]));
    }
}

/// # Safety
/// Normals are initialized with count writable XYZ rows, disjoint from matrix.
#[no_mangle]
pub unsafe extern "C" fn arachne_blender_world_normals_v1(
    matrix: &[[f32; 3]; 3],
    normals: *mut Point,
    count: usize,
    flip: bool,
) {
    for normal in unsafe { from_raw_parts_mut(normals, count) } {
        let [x, y, z] = *normal;
        let transformed = matrix.map(|[a, b, c]| dot([a, b, c, 0.0], [x, y, z, 0.0]));
        // Match Vector.normalized() in Mathutils, including degenerate normals.
        let squared = transformed
            .iter()
            .rev()
            .fold(0.0_f64, |sum, &value| sum + f64::from(value).powi(2));
        let unit = if squared > 1e-35 {
            let scale = 1.0 / squared.sqrt() as f32;
            transformed.map(|value| value * scale)
        } else {
            [0.0; 3]
        };
        *normal = if flip { unit.map(|value| -value) } else { unit };
    }
}
