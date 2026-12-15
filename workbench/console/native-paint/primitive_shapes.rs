//! Additional edit and project templates. Vertices along UV cuts get separate
//! accessors but are welded into logical vertices by the primitive writer.
use super::{around, unit, Mesh, PI, TAU};

fn disk(
    mesh: &mut Mesh,
    r: f64,
    y: f64,
    s: f64,
    center: [f64; 2],
    scale: f64,
    face: u16,
    segments: u16,
) {
    let start = mesh.positions.len() as u16;
    for i in 0..segments {
        let [x, z] = around(i, segments);
        mesh.vertex(
            [r * x, y, r * z],
            [0., s, 0.],
            [center[0] + z * scale, center[1] - s * x * scale],
        );
    }
    // Use a rim fan: the face has no hidden central vertex, so inset and
    // extrude can reconstruct its exact boundary without losing diagonals.
    for i in 1..segments - 1 {
        let mut tri = [start, start + i, start + i + 1];
        if s < 0. {
            tri.swap(1, 2);
        }
        mesh.triangle(tri, face);
    }
}

pub(super) fn circle(segments: u16) -> Mesh {
    let mut mesh = Mesh::default();
    disk(&mut mesh, 1., 0., 1., [0.5, 0.5], 0.48, 0, segments);
    mesh
}

pub(super) fn cone(segments: u16) -> Mesh {
    let mut mesh = Mesh::default();
    let count = f64::from(segments);
    let (radius, height) = (0.8f64, 2.);
    let slant = radius.hypot(height);
    let step = 2. * (radius * (PI / count).sin() / slant).asin();
    let sector = count * step;
    // Lay out the exact developable sector and the base at the same scale.
    let scale = 0.94 / (2. * slant * (sector / 2.).sin()).max(slant + 2. * radius);
    let top = 0.02;
    for i in 0..=segments {
        let [x, z] = around(i, segments);
        let angle = step * f64::from(i) - sector / 2.;
        mesh.vertex(
            [radius * x, -1., radius * z],
            unit([height * x, radius, height * z]),
            [
                0.5 + scale * slant * angle.sin(),
                top + scale * slant * angle.cos(),
            ],
        );
    }
    for i in 0..segments {
        let [a, b] = around(i, segments);
        let [x, z] = around(i + 1, segments);
        let tip = mesh.positions.len() as u16;
        mesh.vertex(
            [0., 1., 0.],
            unit([height * (a + x), radius * 2., height * (b + z)]),
            [0.5, top],
        );
        mesh.triangle([tip, i, i + 1], i);
    }
    disk(
        &mut mesh,
        radius,
        -1.,
        -1.,
        [0.5, 0.98 - radius * scale],
        radius * scale,
        segments,
        segments,
    );
    mesh
}

pub(super) fn torus(segments: u16) -> Mesh {
    let mut mesh = Mesh::default();
    const SIDES: u16 = 16;
    let arc: u16 = segments / 2;
    for patch in 0..2 {
        let start = mesh.positions.len() as u16;
        for i in 0..=arc {
            let [x, z] = around(i + patch * arc, segments);
            for j in 0..=SIDES {
                let t = f64::from(j) / f64::from(SIDES);
                let (s, c) = (TAU * t).sin_cos();
                let radius = 0.8 + 0.19 * c;
                mesh.vertex(
                    [x * radius, 0.19 * s, z * radius],
                    [x * c, s, z * c],
                    [
                        0.02 + 0.96 * f64::from(i) / f64::from(arc),
                        0.48 + 0.5 * f64::from(patch) - 0.46 * t,
                    ],
                );
            }
        }
        for i in 0..arc {
            for j in 0..SIDES {
                let a = start + i * (SIDES + 1) + j;
                let b = a + SIDES + 1;
                mesh.quad([a, b, b + 1, a + 1], (i + patch * arc) * SIDES + j);
            }
        }
    }
    mesh
}

type V = [f64; 3];
type Corner = (V, [f64; 2]);

fn midpoint((a, p): Corner, (b, q): Corner) -> Corner {
    (
        unit([a[0] + b[0], a[1] + b[1], a[2] + b[2]]),
        [(p[0] + q[0]) / 2., (p[1] + q[1]) / 2.],
    )
}
fn subdivide(mesh: &mut Mesh, [a, b, c]: [Corner; 3], level: u32) {
    if level == 0 {
        let i = mesh.positions.len() as u16;
        for (p, uv) in [a, b, c] {
            mesh.vertex(p, p, uv);
        }
        mesh.triangle([i, i + 1, i + 2], i / 3);
        return;
    }
    let d = midpoint(a, b);
    let e = midpoint(b, c);
    let f = midpoint(c, a);
    for tri in [[a, d, f], [d, b, e], [f, e, c], [d, e, f]] {
        subdivide(mesh, tri, level - 1);
    }
}
pub(super) fn icosphere() -> Mesh {
    let g = (1. + 5f64.sqrt()) / 2.;
    let vertices = [
        [-1., g, 0.],
        [1., g, 0.],
        [-1., -g, 0.],
        [1., -g, 0.],
        [0., -1., g],
        [0., 1., g],
        [0., -1., -g],
        [0., 1., -g],
        [g, 0., -1.],
        [g, 0., 1.],
        [-g, 0., -1.],
        [-g, 0., 1.],
    ]
    .map(unit);
    let mut mesh = Mesh::default();
    for (i, [a, b, c]) in [
        [0, 11, 5],
        [0, 5, 1],
        [0, 1, 7],
        [0, 7, 10],
        [0, 10, 11],
        [1, 5, 9],
        [5, 11, 4],
        [11, 10, 2],
        [10, 7, 6],
        [7, 1, 8],
        [3, 9, 4],
        [3, 4, 2],
        [3, 2, 6],
        [3, 6, 8],
        [3, 8, 9],
        [4, 9, 5],
        [2, 4, 11],
        [6, 2, 10],
        [8, 6, 7],
        [9, 8, 1],
    ]
    .into_iter()
    .enumerate()
    {
        let (x, y) = ((i % 4) as f64 / 4. + 0.125, (i / 4) as f64 / 5. + 0.1);
        let w = 0.106;
        let h = w * 3f64.sqrt() * 0.5;
        subdivide(
            &mut mesh,
            [
                (vertices[a], [x, y - h]),
                (vertices[b], [x - w, y + h]),
                (vertices[c], [x + w, y + h]),
            ],
            2,
        );
    }
    mesh
}

// Ground-centred sweep. Unwrap the entire profile as one strip in metres.
pub(super) fn cyclorama([width, height, depth]: [f64; 3], r: f64) -> Mesh {
    let mut mesh = Mesh::default();
    let floor = depth - r;
    let arc = r * PI / 2.;
    let total = floor + arc + height - r;
    let mut row = |distance: f64, y: f64, z: f64, normal| {
        let i = mesh.positions.len() as u16;
        for u in [0., 1.] {
            mesh.vertex(
                [(u - 0.5) * width, y, z],
                normal,
                [0.02 + 0.96 * u, 0.98 - 0.96 * distance / total],
            );
        }
        if i > 0 {
            mesh.quad([i - 2, i - 1, i + 1, i], i / 2 - 1);
        }
    };
    row(0., 0., depth / 2., [0., 1., 0.]);
    for step in 0..=40 {
        let angle = PI * step as f64 / 80.;
        let (s, c) = angle.sin_cos();
        row(
            floor + r * angle,
            r * (1. - c),
            -depth / 2. + r * (1. - s),
            [0., c, s],
        );
    }
    row(total, height, -depth / 2., [0., 0., 1.]);
    mesh
}

// A bored cylinder. Each wall has its own strip, with two planar annuli below.
pub(super) fn ring([diameter, height, _]: [f64; 3], inner: f64) -> Mesh {
    let mut mesh = Mesh::default();
    let outer = diameter / 2.;
    let half = height / 2.;
    let n = super::SEGMENTS;
    for (face, profile) in [
        [(outer, half), (outer, -half)],
        [(inner, -half), (inner, half)],
        [(inner, half), (outer, half)],
        [(outer, -half), (inner, -half)],
    ]
    .into_iter()
    .enumerate()
    {
        for i in 0..=n {
            let [x, z] = around(i, n);
            let k = mesh.positions.len() as u16;
            for (j, (r, y)) in profile.into_iter().enumerate() {
                let (normal, uv) = if face < 2 {
                    let sign = if face == 0 { 1. } else { -1. };
                    (
                        [sign * x, 0., sign * z],
                        [
                            0.02 + 0.96 * f64::from(i) / f64::from(n),
                            0.02 + 0.26 * face as f64 + 0.22 * j as f64,
                        ],
                    )
                } else {
                    let sign = y.signum();
                    let u = if face == 2 { 0.25 } else { 0.75 };
                    (
                        [0., sign, 0.],
                        [u + 0.22 * x * r / outer, 0.75 + sign * 0.22 * z * r / outer],
                    )
                };
                mesh.vertex([x * r, y, z * r], normal, uv);
            }
            if i > 0 {
                mesh.quad([k - 2, k - 1, k + 1, k], face as u16 * n + i - 1);
            }
        }
    }
    mesh
}

#[test]
fn sweep_faces_up_then_forward_without_a_uv_seam() {
    let mesh = cyclorama([3., 1.8, 2.6], 0.55);
    assert_eq!(mesh.positions[0], [-1.5, 0., 1.3]);
    assert_eq!(mesh.positions.last(), Some(&[1.5, 1.8, -1.3]));
    for i in (2..mesh.positions.len()).step_by(2) {
        assert!(mesh.uv[i][1] < mesh.uv[i - 2][1]);
        let [_, y, z] = mesh.positions[i];
        let [_, py, pz] = mesh.positions[i - 2];
        let [_, ny, nz] = mesh.normals[i];
        assert!((pz - z) * ny + (y - py) * nz > 0.);
        assert!((ny * ny + nz * nz - 1.).abs() < 1e-5);
    }
}
