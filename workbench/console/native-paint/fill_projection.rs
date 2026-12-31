//! Accumulate sampled triplanar fields in atlas coordinates.

use std::ffi::c_void;
use std::slice::{from_raw_parts, from_raw_parts_mut};

type Vector = [f32; 3];

fn dot(a: Vector, b: Vector) -> f32 {
    (a[0] * b[0] + a[1] * b[1]) + a[2] * b[2]
}

type Triangle = [Vector; 3];
type FaceUv<T> = [[T; 2]; 3];

fn difference(a: Vector, b: Vector) -> Vector {
    std::array::from_fn(|c| a[c] - b[c])
}

fn cross([x, y, z]: Vector, [a, b, c]: Vector) -> Vector {
    [y * c - z * b, z * a - x * c, x * b - y * a]
}

pub(crate) fn gradients([a, b, c]: Triangle) -> ([Vector; 2], [Vector; 2], Vector) {
    let edges = [difference(b, a), difference(c, a)];
    let face = cross(edges[0], edges[1]);
    let area = dot(face, face);
    let length = if area < 1e-30 { 1e-30 } else { area };
    let dual = face.map(|x| x / length);
    ([cross(edges[1], dual), cross(dual, edges[0])], edges, face)
}

macro_rules! tangent_frames {
    ($name:ident, $ty:ty) => {
        pub(crate) fn $name(
            edges: [Vector; 2],
            face: Vector,
            normal: Vector,
            uv: FaceUv<$ty>,
        ) -> ([$ty; 3], f32) {
            let [a, b, c] = uv;
            let [du, dv] = [b[0] - a[0], b[1] - a[1]];
            let [du2, dv2] = [c[0] - a[0], c[1] - a[1]];
            let det = du * dv2 - du2 * dv;
            let sign = if det == 0.0 {
                0.0
            } else if det.is_nan() {
                det
            } else {
                det.signum()
            };
            let [x, y, z] = std::array::from_fn::<_, 3, _>(|i| {
                (<$ty>::from(edges[0][i]) * dv2 - <$ty>::from(edges[1][i]) * dv) * sign
            });
            let length = ((x * x + y * y) + z * z).sqrt();
            let length = if length < 1e-20 { 1e-20 } else { length };
            let handedness = if <$ty>::from(dot(face, normal)) * det < 0.0 {
                -1.0
            } else {
                1.0
            };
            ([x / length, y / length, z / length], handedness)
        }
    };
}

tangent_frames!(tangent_frame32, f32);
tangent_frames!(tangent_frame64, f64);

pub(crate) fn legacy_face_uv(
    glb: &[u8],
    nodes: &[i32],
    polygons: &[i32],
) -> Result<Vec<FaceUv<f32>>, &'static str> {
    use crate::registered_glb::RegisteredGlb;
    use std::collections::HashMap;

    let model = RegisteredGlb::parse_geometry(glb)?;
    let mut by_node = HashMap::<i32, Vec<usize>>::new();
    for (i, &node) in nodes.iter().enumerate() {
        by_node.entry(node).or_default().push(i);
    }
    for rows in by_node.values_mut() {
        rows.sort_unstable_by_key(|&row| polygons[row]);
    }
    let mut offsets = HashMap::<usize, i32>::new();
    let mut output = vec![[[0.0; 2]; 3]; nodes.len()];
    let mut resolved = 0;
    for part in &model.plan.primitives {
        let Some(rows) = by_node.get(&(part.node as i32)) else {
            continue;
        };
        let mesh = model.primitive(part)?;
        let start = offsets.entry(part.node).or_default();
        let end = *start + mesh.triangle_count() as i32;
        let selected = &rows[rows.partition_point(|&i| polygons[i] < *start)
            ..rows.partition_point(|&i| polygons[i] < end)];
        if !selected.is_empty() {
            let uv = mesh.uv.ok_or("旧表面缓存的登记三角面缺少原 UV")?;
            for &row in selected {
                let first = (polygons[row] - *start) as usize * 3;
                output[row] = std::array::from_fn(|corner| {
                    let index = mesh.indices.as_ref().map_or(first + corner, |indices| {
                        indices.vertex_index(first + corner).unwrap()
                    });
                    let [u, v] = uv.vector::<2>(index);
                    [u as f32, (1.0 - v) as f32]
                });
            }
            resolved += selected.len();
        }
        *start = end;
    }
    if resolved != nodes.len() {
        return Err("旧表面缓存与模型的原 UV 三角面不一致");
    }
    Ok(output)
}

#[derive(Clone, Copy)]
pub(crate) enum Samples<'a> {
    Single(&'a [f32]),
    Double(&'a [f64]),
}

impl<'a> Samples<'a> {
    unsafe fn borrow(input: *const c_void, count: usize, double: bool) -> Self {
        if double {
            Self::Double(unsafe { from_raw_parts(input.cast(), count) })
        } else {
            Self::Single(unsafe { from_raw_parts(input.cast(), count) })
        }
    }

    fn at(self, i: usize) -> f64 {
        match self {
            Self::Single(row) => f64::from(row[i]),
            Self::Double(row) => row[i],
        }
    }

    fn double(self) -> bool {
        matches!(self, Self::Double(_))
    }

    fn multiply(self, i: usize, component: f32) -> f64 {
        match self {
            Self::Single(row) => f64::from(row[i] * component),
            Self::Double(row) => row[i] * f64::from(component),
        }
    }
}

pub(crate) struct PlaneBasis<'a> {
    pub(crate) first: usize,
    pub(crate) second: usize,
    pub(crate) sign: &'a [f64],
    pub(crate) tangent: Samples<'a>,
    pub(crate) bitangent: Samples<'a>,
}

// Each source supplies a row and channel directly, retaining the same f32
// conversion before weighting as the packed external API.
pub(crate) fn accumulate<const CHANNELS: usize>(
    values: &mut [[f32; CHANNELS]], ids: &[isize], weight: Samples,
    field: impl Fn(usize, usize) -> f32,
    mut alpha: Option<(&mut [f32], Samples)>, basis: Option<PlaneBasis>,
) {
    let wide = weight.double() || alpha.as_ref().is_some_and(|(_, a)| a.double());
    for (i, &row) in ids.iter().enumerate() {
        let row = row as usize;
        let mut strength = weight.at(i);
        if let Some((coverage, alpha)) = &mut alpha {
            strength *= alpha.at(i);
            coverage[row] = if wide {
                (f64::from(coverage[row]) + strength) as f32
            } else {
                strength = f64::from(strength as f32);
                coverage[row] + strength as f32
            };
        }
        if let Some(plane) = &basis {
            let [x, y, z] = std::array::from_fn(|c| field(i, c) * 2.0 - 1.0);
            let x = f64::from(x) * plane.sign[i];
            let rotate = |axis: Samples| x * axis.at(row * 3 + plane.first)
                + axis.multiply(row * 3 + plane.second, y);
            for (acc, sample) in values[row].iter_mut().zip([
                rotate(plane.tangent), rotate(plane.bitangent), f64::from(z),
            ]) {
                *acc = (f64::from(*acc) + sample * strength) as f32;
            }
        } else {
            for (c, acc) in values[row].iter_mut().enumerate() {
                let sample = field(i, c);
                *acc = if wide {
                    (f64::from(*acc) + f64::from(sample) * strength) as f32
                } else {
                    *acc + sample * strength as f32
                };
            }
        }
    }
}

pub(crate) fn finish_normals(values: &mut [[f32; 3]]) {
    for pixel in values {
        let [x, y, z] = *pixel;
        let length = (x * x + y * y + z * z).sqrt().max(1e-20);
        pixel.iter_mut().for_each(|c| *c = *c / length * 0.5 + 0.5);
    }
}

pub(crate) fn finish_coverage<const C: usize>(values: &mut [[f32; C]], coverage: &[f32]) {
    for (pixel, &alpha) in values.iter_mut().zip(coverage) {
        if alpha > 0.0 {
            pixel.iter_mut().for_each(|c| *c /= alpha);
        }
    }
}

/// Add the next contributing axis to a channel's values and coverage.
/// # Safety
/// Values have rows entries with 1 or 3 components. IDs index those rows.
/// Samples cover count entries, with 1 or 3 components for field and one
/// otherwise. Set precision bits in weight, field, alpha, tangent, bitangent
/// order to indicate f64 rather than f32. Coverage is optional and disjoint;
/// with coverage present, alpha is also present. Normal slopes require a
/// sign per ID and two 3-component basis vectors per row. Axis is 0 to 2.
#[no_mangle]
pub unsafe extern "C" fn arachne_accumulate_fill_plane_v1(
    values: *mut f32, rows: usize, channels: usize, ids: *const isize, count: usize,
    weight: *const c_void, field: *const c_void, alpha: *const c_void, coverage: *mut f32,
    sign: *const f64, tangent: *const c_void, bitangent: *const c_void, axis: usize, precision: u8,
) {
    let double = |field: u8| precision & (1_u8 << field) != 0;
    let (ids, weight, field, alpha, basis) = unsafe {
        (
            from_raw_parts(ids, count),
            Samples::borrow(weight, count, double(0)),
            Samples::borrow(field, count * channels, double(1)),
            (!coverage.is_null()).then(|| (from_raw_parts_mut(coverage, rows), Samples::borrow(alpha, count, double(2)))),
            (!sign.is_null()).then(|| PlaneBasis {
                first: (axis + 1) % 3,
                second: (axis + 2) % 3,
                sign: from_raw_parts(sign, count),
                tangent: Samples::borrow(tangent, rows * 3, double(3)),
                bitangent: Samples::borrow(bitangent, rows * 3, double(4)),
            }),
        )
    };
    if channels == 1 {
        let values = unsafe { from_raw_parts_mut(values.cast::<[f32; 1]>(), rows) };
        accumulate(values, ids, weight, |i, _| field.at(i) as f32, alpha, None);
    } else {
        let values = unsafe { from_raw_parts_mut(values.cast::<[f32; 3]>(), rows) };
        accumulate(values, ids, weight, |i, c| field.at(i * 3 + c) as f32, alpha, basis);
    }
}

/// Finalize sampled color or tangent normals in place.
/// # Safety
/// Values have rows entries with 1 or 3 components. Coverage, if present,
/// has rows entries. Both buffers are initialized and disjoint. Normal
/// finalization requires 3 components.
#[no_mangle]
pub unsafe extern "C" fn arachne_finish_fill_plane_v1(
    values: *mut f32, coverage: *const f32, rows: usize, channels: usize, normal: bool,
) {
    let values = unsafe { from_raw_parts_mut(values, rows * channels) };
    if !coverage.is_null() {
        let coverage = unsafe { from_raw_parts(coverage, rows) };
        if channels == 1 {
            finish_coverage(values.as_chunks_mut::<1>().0, coverage);
        } else {
            finish_coverage(values.as_chunks_mut::<3>().0, coverage);
        }
    }
    if normal {
        finish_normals(values.as_chunks_mut::<3>().0);
    }
}

#[test]
fn projected_channels_read_strided_graph_pixels_in_axis_order() {
    fn compare<const C: usize>(column: usize) {
        let ids = [2, 0, 1, 2, 0];
        let weight = [0.23, 0.891, 0.0, 0.12, 0.00005];
        let alpha = [0.5_f32, 1., 0.7, 0.55, 0.01];
        let graph = std::array::from_fn::<_, 5, _>(|i| {
            std::array::from_fn::<_, 14, _>(|c| ((i * 53 + c * 21) % 127) as f32 / 127.)
        });
        let flat: Vec<_> = graph.iter().flat_map(|v| &v[column..column + C]).copied().collect();
        let mut actual = [[0.15; C]; 3];
        let mut expected = actual;
        let mut coverage = [0.23; 3];
        let mut reference = coverage;
        accumulate(
            &mut actual, &ids, Samples::Double(&weight), |i, c| graph[i][column + c],
            Some((&mut coverage, Samples::Single(&alpha))), None,
        );
        // The external API supplies packed rows and a double-precision weight.
        // All five rows have valid destination indices and disjoint outputs.
        unsafe {
            arachne_accumulate_fill_plane_v1(
                expected.as_mut_ptr().cast(), expected.len(), C, ids.as_ptr(), ids.len(),
                weight.as_ptr().cast(), flat.as_ptr().cast(), alpha.as_ptr().cast(),
                reference.as_mut_ptr(), std::ptr::null(), std::ptr::null(), std::ptr::null(), 0, 1,
            );
        }
        assert_eq!(actual.map(|v| v.map(f32::to_bits)), expected.map(|v| v.map(f32::to_bits)));
        assert_eq!(coverage.map(f32::to_bits), reference.map(f32::to_bits));
    }
    compare::<1>(13);
    compare::<3>(9);
}
