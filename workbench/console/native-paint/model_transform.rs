//! Evaluate GLB model hierarchy transforms and replay stored modeling steps.

use crate::mesh_vectors::{cross, dot, Point};
use serde::Deserialize;
use std::slice::{from_raw_parts, from_raw_parts_mut};

pub(crate) type Matrix = [[f64; 4]; 4];

const IDENTITY: Matrix = [
    [1., 0., 0., 0.], [0., 1., 0., 0.], [0., 0., 1., 0.], [0., 0., 0., 1.],
];

pub(crate) fn rotation([x, y, z, w]: [f64; 4]) -> [Point; 3] {
    [
        [1. - 2.*(y*y + z*z), 2.*(x*y - z*w), 2.*(x*z + y*w)],
        [2.*(x*y + z*w), 1. - 2.*(x*x + z*z), 2.*(y*z - x*w)],
        [2.*(x*z - y*w), 2.*(y*z + x*w), 1. - 2.*(x*x + y*y)],
    ]
}

fn multiply(left: Matrix, right: Matrix) -> Matrix {
    left.map(|[a, b, c, d]| std::array::from_fn(|j| {
        a * right[0][j] + b * right[1][j] + c * right[2][j] + d * right[3][j]
    }))
}

pub(crate) fn compose(locals: &[Matrix], parents: &[isize], worlds: &mut [Matrix]) -> bool {
    for (row, (&local, &parent)) in locals.iter().zip(parents).enumerate() {
        worlds[row] = if parent == -1 {
            local
        } else if parent >= 0 && (parent as usize) < row {
            multiply(worlds[parent as usize], local)
        } else {
            return false;
        };
    }
    true
}

fn solve(mut a: Matrix, mut b: Matrix) -> Option<Matrix> {
    // Partial pivoting on the full 4x4 basis also preserves scenes whose
    // accepted affine bottom row has floating-point round-off.
    for axis in 0..4 {
        let mut pivot = axis;
        for candidate in axis + 1..4 {
            if a[candidate][axis].abs() > a[pivot][axis].abs() {
                pivot = candidate;
            }
        }
        a.swap(axis, pivot);
        b.swap(axis, pivot);
        let diagonal = a[axis][axis];
        if diagonal == 0. || !diagonal.is_finite() {
            return None;
        }
        for row in axis + 1..4 {
            let factor = a[row][axis] / diagonal;
            for col in axis + 1..4 {
                a[row][col] -= factor * a[axis][col];
            }
            for col in 0..4 {
                b[row][col] -= factor * b[axis][col];
            }
        }
    }
    for row in (0..4).rev() {
        for col in 0..4 {
            for axis in (row + 1..4).rev() {
                b[row][col] -= a[row][axis] * b[axis][col];
            }
            b[row][col] /= a[row][row];
        }
    }
    b.iter().flatten().all(|value| value.is_finite()).then_some(b)
}

fn local_trs(mut matrix: Matrix) -> Option<Matrix> {
    // Match the viewport decomposition after rotations under a scaled or
    // mirrored parent. The editor stores translation, rotation and scale.
    let [a, b, c] = [matrix[0], matrix[1], matrix[2]].map(|[x, y, z, _]| [x, y, z]);
    let mut scale: Point = std::array::from_fn(|i| (a[i]*a[i] + b[i]*b[i] + c[i]*c[i]).sqrt());
    if scale.contains(&0.) {
        return None;
    }
    if dot(a, cross(b, c)) < 0. {
        scale[0] = -scale[0];
    }
    let r = [a, b, c].map(|row| std::array::from_fn::<_, 3, _>(|i| row[i] / scale[i]));
    let trace = r[0][0] + r[1][1] + r[2][2];
    let quaternion = if trace > 0. {
        let size = 2. * (trace + 1.).sqrt();
        [(r[2][1]-r[1][2])/size, (r[0][2]-r[2][0])/size, (r[1][0]-r[0][1])/size, size/4.]
    } else {
        let mut i = 0;
        for j in 1..3 {
            if r[j][j] >= r[i][i] {
                i = j;
            }
        }
        let (j, k) = ((i + 1) % 3, (i + 2) % 3);
        let size = 2. * (1. + r[i][i] - r[j][j] - r[k][k]).sqrt();
        let mut q = [0., 0., 0., (r[k][j] - r[j][k]) / size];
        q[i] = size / 4.;
        q[j] = (r[j][i] + r[i][j]) / size;
        q[k] = (r[k][i] + r[i][k]) / size;
        q
    };
    for (dst, src) in matrix[..3].iter_mut().zip(rotation(quaternion)) {
        for (i, value) in src.into_iter().enumerate() {
            dst[i] = value * scale[i];
        }
    }
    matrix.iter().flatten().all(|value| value.is_finite()).then_some(matrix)
}

#[derive(Clone, Deserialize)]
pub(crate) struct Step {
    #[serde(rename = "type")]
    pub(crate) kind: Option<String>,
    matrix: Option<[f64; 16]>,
    pub(crate) targets: Vec<Target>,
}

#[derive(Clone, Deserialize)]
pub(crate) struct Target {
    pub(crate) id: Option<usize>,
    pub(crate) mesh: Option<usize>,
    pub(crate) vertices: Option<Vec<usize>>,
    positions: Option<Vec<f64>>,
}

#[repr(C)]
pub struct EditableMesh {
    positions: *mut Point,
    count: usize,
    node_row: usize,
    changed: bool,
}

#[repr(C)]
pub struct Hierarchy {
    local: *mut Matrix,
    parents: *const isize,
    keys: *const usize,
    count: usize,
}

enum Vertices {
    Transform([[f64; 4]; 3]),
    Absolute(Vec<f64>),
}

struct VertexEdit {
    mesh: usize,
    ids: Vec<usize>,
    change: Vertices,
}

fn plan(
    steps: impl IntoIterator<Item = Step>, locals: &mut [Matrix], parents: &[isize], keys: &[usize],
    mesh_at: impl Fn(usize) -> Option<(usize, usize)>,
) -> Result<Vec<VertexEdit>, u8> {
    let rows: std::collections::HashMap<_, _> = keys.iter().enumerate().map(|(row, &key)| (key, row)).collect();
    let mut edits = Vec::new();
    let mut worlds = vec![IDENTITY; locals.len()];
    for step in steps {
        let absolute = step.kind.as_deref() == Some("vertexPositions");
        let delta: Matrix = if absolute {
            if step.matrix.is_some() { return Err(1); }
            IDENTITY
        } else {
            if step.kind.is_some() { return Err(1); }
            let matrix = step.matrix.ok_or(1_u8)?;
            if !compose(locals, parents, &mut worlds) { return Err(1); }
            std::array::from_fn(|row| std::array::from_fn(|col| matrix[col * 4 + row]))
        };
        for target in step.targets {
            if let Some(key) = target.id {
                if absolute || target.mesh.is_some() || target.vertices.is_some() || target.positions.is_some() {
                    return Err(1);
                }
                let row = *rows.get(&key).ok_or(1_u8)?;
                let parent = parents[row];
                let upstream = if parent == -1 { IDENTITY } else { worlds[parent as usize] };
                locals[row] = solve(upstream, multiply(delta, worlds[row])).and_then(local_trs).ok_or(2_u8)?;
                continue;
            }
            let mesh = target.mesh.ok_or(1_u8)?;
            let (node_row, count) = mesh_at(mesh).ok_or(1_u8)?;
            let ids = target.vertices.ok_or(1_u8)?;
            if ids.iter().any(|&id| id >= count) {
                return Err(1);
            }
            let change = if absolute {
                let points = target.positions.filter(|points| points.len() == ids.len() * 3).ok_or(1_u8)?;
                if !points.iter().all(|&value| (value as f32).is_finite()) {
                    return Err(2);
                }
                Vertices::Absolute(points)
            } else {
                if target.positions.is_some() { return Err(1); }
                let world = *worlds.get(node_row).ok_or(1_u8)?;
                let [x, y, z, _] = solve(world, multiply(delta, world)).ok_or(2_u8)?;
                Vertices::Transform([x, y, z])
            };
            edits.push(VertexEdit { mesh, ids, change });
        }
    }
    Ok(edits)
}

fn edit_vertices(edit: VertexEdit, vertices: &mut [Point]) {
    match edit.change {
        Vertices::Absolute(points) => {
            for (id, point) in edit.ids.into_iter().zip(points.chunks_exact(3)) {
                vertices[id] = [point[0] as f32 as f64, point[1] as f32 as f64, point[2] as f32 as f64];
            }
        }
        Vertices::Transform(matrix) => {
            for id in edit.ids {
                let [x, y, z] = vertices[id];
                vertices[id] = matrix.map(|[a, b, c, offset]| {
                    (dot([x, y, z], [a, b, c]) + offset) as f32 as f64
                });
            }
        }
    }
}

pub(crate) fn replay_steps(
    steps: impl IntoIterator<Item = Step>, locals: &mut [Matrix], parents: &[isize], keys: &[usize],
    node_rows: &[usize], vertices: &mut [Vec<Point>], changed: &mut [bool],
) -> Result<(), u8> {
    let edits = plan(steps, locals, parents, keys, |i| Some((*node_rows.get(i)?, vertices.get(i)?.len())))?;
    for edit in edits {
        let mesh = edit.mesh;
        edit_vertices(edit, &mut vertices[mesh]);
        changed[mesh] = true;
    }
    Ok(())
}

/// # Safety
/// The three arrays have count initialized entries, and output is disjoint.
#[no_mangle]
pub unsafe extern "C" fn arachne_glb_compose_worlds_v1(
    local: *const Matrix, parents: *const isize, count: usize, output: *mut Matrix,
) -> bool {
    let (local, parents, worlds) = unsafe {
        (from_raw_parts(local, count), from_raw_parts(parents, count), from_raw_parts_mut(output, count))
    };
    compose(local, parents, worlds)
}

/// Replay the supplied modeling history on temporary local matrices and the
/// specified vertex buffers. Vertex writes begin after the history is valid.
///
/// # Safety
/// History has size bytes. The hierarchy's arrays have count entries. Each
/// mesh points to its own writable initialized positions. All mutable
/// buffers are disjoint.
#[no_mangle]
pub unsafe extern "C" fn arachne_glb_replay_edits_v1(
    history: *const u8, size: usize, hierarchy: &Hierarchy,
    meshes: *mut EditableMesh, mesh_count: usize,
) -> u8 {
    let steps = match serde_json::from_slice::<Vec<Step>>(unsafe { from_raw_parts(history, size) }) {
        Ok(steps) => steps,
        Err(_) => return 1,
    };
    let (local, parents, keys, meshes) = unsafe {
        let count = hierarchy.count;
        (from_raw_parts_mut(hierarchy.local, count), from_raw_parts(hierarchy.parents, count),
         from_raw_parts(hierarchy.keys, count), from_raw_parts_mut(meshes, mesh_count))
    };
    let edits = match plan(steps, local, parents, keys, |i| meshes.get(i).map(|mesh| (mesh.node_row, mesh.count))) {
        Ok(edits) => edits,
        Err(status) => return status,
    };
    for edit in edits {
        let mesh = &mut meshes[edit.mesh];
        let vertices = unsafe { from_raw_parts_mut(mesh.positions, mesh.count) };
        edit_vertices(edit, vertices);
        mesh.changed = true;
    }
    0
}
