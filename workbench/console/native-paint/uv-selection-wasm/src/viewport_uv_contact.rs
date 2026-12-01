//! Find atlas edges that coincide in UV space but belong to disconnected surfaces.

use crate::mesh_vectors::Point;
use std::collections::{HashMap, HashSet};
use std::slice::{from_raw_parts, from_raw_parts_mut};

type Uv = [f64; 2];
type Rectangle = [f64; 4];

struct Edge {
    part: usize,
    side: usize,
    endpoints: [Point; 2],
}

#[derive(Default)]
pub struct Contacts {
    rectangles: Vec<Rectangle>,
    candidates: Vec<[bool; 4]>,
    guards: Vec<Option<Rectangle>>,
    edges: HashMap<[u64; 4], Vec<Edge>>,
}

fn bits(value: f64) -> u64 {
    if value == 0.0 {
        0
    } else {
        value.to_bits()
    }
}

fn world_point(matrix: &[f64; 16], [x, y, z]: Point) -> Point {
    // Keep Three.js's column-major operation order for exact endpoint equality.
    let at =
        |row: usize| matrix[row] * x + matrix[row + 4] * y + matrix[row + 8] * z + matrix[row + 12];
    let w = 1.0 / at(3);
    [at(0) * w, at(1) * w, at(2) * w]
}

#[no_mangle]
pub extern "C" fn open_viewport_uv_contacts() -> *mut Contacts {
    Box::into_raw(Box::new(Contacts::default()))
}

#[no_mangle]
pub unsafe extern "C" fn add_viewport_uv_rectangle(
    contacts: &mut Contacts,
    uv: *const Uv,
    count: usize,
) {
    let uv = unsafe { from_raw_parts(uv, count) };
    let mut bounds = [
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    ];
    for &[u, v] in uv {
        bounds[0] = bounds[0].min(u);
        bounds[1] = bounds[1].min(v);
        bounds[2] = bounds[2].max(u);
        bounds[3] = bounds[3].max(v);
    }
    contacts.rectangles.push(bounds);
}

#[no_mangle]
pub unsafe extern "C" fn prepare_viewport_uv_contacts(contacts: &mut Contacts, output: *mut u8) {
    let mut sides: [HashSet<u64>; 4] = std::array::from_fn(|_| HashSet::new());
    for rect in &contacts.rectangles {
        for (values, position) in sides.iter_mut().zip(rect) {
            values.insert(bits(*position));
        }
    }
    contacts.candidates = contacts
        .rectangles
        .iter()
        .map(|rect| std::array::from_fn(|side| sides[(side + 2) % 4].contains(&bits(rect[side]))))
        .collect();
    contacts.guards.resize(contacts.rectangles.len(), None);
    let output = unsafe { from_raw_parts_mut(output, contacts.rectangles.len()) };
    for (needed, candidates) in output.iter_mut().zip(&contacts.candidates) {
        *needed = u8::from(candidates.iter().any(|&same| same));
    }
}

#[no_mangle]
pub unsafe extern "C" fn match_viewport_uv_edges(
    contacts: &mut Contacts,
    part: usize,
    matrix: &[f64; 16],
    uv: *const Uv,
    uv_count: usize,
    positions: *const Point,
    position_count: usize,
    indices: *const u32,
    index_count: usize,
) {
    let uv = unsafe { from_raw_parts(uv, uv_count) };
    let positions = unsafe { from_raw_parts(positions, position_count) };
    let indices = unsafe { from_raw_parts(indices, index_count) };
    let limits = contacts.rectangles[part];
    let candidates = contacts.candidates[part];
    let count = if indices.is_empty() {
        uv.len()
    } else {
        indices.len()
    };
    let index = |i| {
        if indices.is_empty() {
            i
        } else {
            indices[i] as usize
        }
    };
    for i in (0..count / 3).map(|triangle| triangle * 3) {
        let vertices = [index(i), index(i + 1), index(i + 2)];
        if vertices
            .iter()
            .any(|&vertex| vertex >= uv.len() || vertex >= positions.len())
        {
            continue;
        }
        for j in 0..3 {
            let (a, b) = (vertices[j], vertices[(j + 1) % 3]);
            let [u, v] = uv[a];
            let axis = if u == uv[b][0] {
                0
            } else if v == uv[b][1] {
                1
            } else {
                continue;
            };
            let at = uv[a][axis];
            let side = if at == limits[axis] {
                axis
            } else if at == limits[axis + 2] {
                axis + 2
            } else {
                continue;
            };
            if !candidates[side] {
                continue;
            }
            let (start, end) = (uv[a][1 - axis], uv[b][1 - axis]);
            if start == end || !start.is_finite() || !end.is_finite() {
                continue;
            }
            let (first, last, a, b) = if start < end {
                (start, end, a, b)
            } else {
                (end, start, b, a)
            };
            let key = [axis as u64, bits(at), bits(first), bits(last)];
            let endpoints = [
                world_point(matrix, positions[a]),
                world_point(matrix, positions[b]),
            ];
            let matches = contacts.edges.entry(key).or_default();
            for other in matches.iter() {
                if other.part == part || other.side == side || endpoints == other.endpoints {
                    continue;
                }
                for (mesh, edge) in [(other.part, other.side), (part, side)] {
                    contacts.guards[mesh].get_or_insert([-2.0, -2.0, 3.0, 3.0])[edge] = at;
                }
            }
            matches.push(Edge {
                part,
                side,
                endpoints,
            });
        }
    }
}

#[no_mangle]
pub unsafe extern "C" fn read_viewport_uv_guards(contacts: &Contacts, output: *mut [f64; 5]) {
    let output = unsafe { from_raw_parts_mut(output, contacts.guards.len()) };
    for (row, guard) in output.iter_mut().zip(&contacts.guards) {
        if let Some([left, bottom, right, top]) = *guard {
            *row = [1.0, left, bottom, right, top];
        } else {
            row[0] = 0.0;
        }
    }
}

#[no_mangle]
pub unsafe extern "C" fn close_viewport_uv_contacts(contacts: *mut Contacts) {
    drop(unsafe { Box::from_raw(contacts) });
}
