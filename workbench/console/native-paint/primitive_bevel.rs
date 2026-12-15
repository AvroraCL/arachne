//! Physical fillets for authored parts. Keep each original chart and its orientation.
use super::{around, cube, cylinder, unit, Mesh, PI, SEGMENTS};

pub(super) fn box_mesh(size: [f64; 3], radius: f64) -> Mesh {
    let mut mesh = Mesh::default();
    let template = cube(false);
    let half = size.map(|n| n / 2.);
    for face in 0..6 {
        let origin = face * 4;
        let p = template.positions[origin];
        let samples = |corner: usize| {
            let axis = (0..3)
                .find(|&k| p[k] != template.positions[origin + corner][k])
                .unwrap();
            let d = radius / size[axis];
            [0., d * 0.5, d, 1. - d, 1. - d * 0.5, 1.]
        };
        let us = samples(1);
        let vs = samples(2);
        let base = mesh.positions.len() as u16;
        for v in vs {
            for u in us {
                let interp = |a: f32, b: f32, c: f32| {
                    f64::from(a) + u * f64::from(b - a) + v * f64::from(c - a)
                };
                let point: [f64; 3] = std::array::from_fn(|k| {
                    half[k]
                        * interp(
                            p[k],
                            template.positions[origin + 1][k],
                            template.positions[origin + 2][k],
                        )
                });
                let core: [f64; 3] =
                    std::array::from_fn(|k| point[k].clamp(-half[k] + radius, half[k] - radius));
                let n = unit(std::array::from_fn(|k| point[k] - core[k]));
                let uv = std::array::from_fn(|k| {
                    interp(
                        template.uv[origin][k],
                        template.uv[origin + 1][k],
                        template.uv[origin + 2][k],
                    )
                });
                mesh.vertex(std::array::from_fn(|k| core[k] + radius * n[k]), n, uv);
            }
        }
        for row in 0..5 {
            for col in 0..5 {
                let a = base + 6 * row + col;
                mesh.quad([a, a + 6, a + 7, a + 1], face as u16 * 25 + row * 5 + col);
            }
        }
    }
    mesh
}

pub(super) fn cylinder_mesh(size: [f64; 3], r: f64) -> Mesh {
    turned(size, r, SEGMENTS, 0.)
}

pub(super) fn knob(size: [f64; 3], r: f64) -> Mesh {
    turned(size, r, SEGMENTS * 4, (size[0] * 0.005).min(r * 0.55))
}

fn turned([diameter, height, _]: [f64; 3], r: f64, segments: u16, groove: f64) -> Mesh {
    let mut mesh = Mesh::default();
    let half = height / 2.;
    let rim = diameter / 2. - r;
    let arc = r * PI / 2.;
    let run = height - 2. * r + 2. * arc;
    let stride = segments + 1;
    for row in 0..10 {
        let (side, step) = if row < 5 {
            (1., 4 - row)
        } else {
            (-1., row - 5)
        };
        let theta = f64::from(step) * PI / 8.;
        let (s, c) = theta.sin_cos();
        let y = side * (half - r + r * s);
        let distance = arc - r * theta;
        let v = if side > 0. {
            distance / run
        } else {
            1. - distance / run
        };
        for i in 0..=segments {
            let [x, z] = around(i, segments);
            // Four samples per flute. Fade into the planar caps and use
            // the profile derivative so reflections follow the machined grip.
            let (slope, cut) = match i % 4 {
                0 => (0., 0.),
                1 => (1., 0.5),
                2 => (0., 1.),
                _ => (-1., 0.5),
            };
            let radius = rim + (r - groove * cut) * c;
            let tangent = groove * slope * f64::from(segments) / 8. * c * c / radius;
            let normal = [
                x * c + z * tangent,
                side * s * (1. - groove * cut / r),
                z * c - x * tangent,
            ];
            mesh.vertex(
                [radius * x, y, radius * z],
                if groove == 0. { normal } else { unit(normal) },
                [f64::from(i) / f64::from(segments), 1. - v],
            );
            if row > 0 && i > 0 {
                let a = (row - 1) * stride + i - 1;
                mesh.quad(
                    [a, a + stride, a + stride + 1, a + 1],
                    (row - 1) * segments + i - 1,
                );
            }
        }
    }
    mesh.map_chart(0..mesh.indices.len(), [0., 0., 1., 0.56]);
    // Reuse the stock planar cap topology, including the packed UV disks.
    let caps = cylinder(false, segments);
    let start = 2 * stride;
    let offset = mesh.positions.len() as u16 - start;
    for i in usize::from(start)..caps.positions.len() {
        let y = f64::from(caps.positions[i][1]);
        let col = (i - usize::from(start)) % usize::from(2 * segments + 1);
        let point = if col < usize::from(segments) {
            [0., y * half, 0.]
        } else {
            let row = if y > 0. { 0 } else { 9 };
            mesh.positions[row * usize::from(stride) + col - usize::from(segments)].map(f64::from)
        };
        mesh.vertex(point, [0., y, 0.], caps.uv[i].map(f64::from));
    }
    mesh.indices.extend(
        caps.indices
            .iter()
            .skip(usize::from(segments) * 6)
            .map(|&id| id + offset),
    );
    mesh.face_groups.extend(
        caps.face_groups[usize::from(segments) * 2..]
            .iter()
            .map(|f| f + segments * 8),
    );
    mesh
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn check(mesh: Mesh, size: [f64; 3]) {
        let mut edges = HashMap::new();
        let mut max = [0f32; 3];
        for (i, p) in mesh.positions.iter().enumerate() {
            for k in 0..3 {
                max[k] = max[k].max(p[k].abs());
            }
            let n = mesh.normals[i];
            assert!((n.iter().map(|v| v * v).sum::<f32>() - 1.).abs() < 1e-5);
            assert!(mesh.uv[i].iter().all(|x| (0.0..=1.0).contains(x)));
        }
        assert_eq!(max, size.map(|v| (v / 2.) as f32));
        assert_eq!(mesh.face_groups.len() * 3, mesh.indices.len());
        for tri in mesh.indices.chunks_exact(3) {
            let [a, b, c] = [0, 1, 2].map(|i| mesh.positions[usize::from(tri[i])]);
            let cross: [f32; 3] = std::array::from_fn(|k| {
                let (i, j) = ((k + 1) % 3, (k + 2) % 3);
                (b[i] - a[i]) * (c[j] - a[j]) - (b[j] - a[j]) * (c[i] - a[i])
            });
            let n = mesh.normals[usize::from(tri[0])];
            assert!(cross.into_iter().zip(n).map(|(a, b)| a * b).sum::<f32>() > 0.);
            for (u, v) in [(a, b), (b, c), (c, a)] {
                *edges
                    .entry((u.map(f32::to_bits), v.map(f32::to_bits)))
                    .or_insert(0) += 1;
            }
        }
        for (&(a, b), &count) in &edges {
            assert_eq!(count, 1);
            assert_eq!(edges.get(&(b, a)), Some(&1), "open edge {a:?} {b:?}");
        }
    }
    #[test]
    fn closed_fillet_mesh_preserves_dimensions_uv_winding_and_normals() {
        let body = [0.36, 0.14, 0.24];
        check(box_mesh(body, 0.0035), body);
        let knob = [0.044, 0.026, 0.044];
        check(cylinder_mesh(knob, 0.0012), knob);
        check(super::knob(knob, 0.0012), knob);
        check(super::super::shapes::ring(knob, 0.016), knob);
    }
}
