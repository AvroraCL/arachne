// Optional physics plugin. Build from workbench/console with
// rustc --edition=2021 --crate-type cdylib -O --target wasm32-unknown-unknown -C strip=symbols native-paint/physics.rs -o public/physics.wasm
use std::cell::RefCell;
type Point = [f32; 3];
thread_local! {
    static SOUP: RefCell<Vec<f32>> = const { RefCell::new(Vec::new()) };
    static CACHE: RefCell<Vec<Point>> = const { RefCell::new(Vec::new()) };
}
#[no_mangle]
pub extern "C" fn triangles(n: usize) -> *mut f32 {
    if n == 0 || n > 9_000_000 || n % 9 != 0 {
        return std::ptr::null_mut();
    }
    SOUP.with(|v| {
        let mut v = v.borrow_mut();
        v.resize(n, 0.);
        v.as_mut_ptr()
    })
}

// Surface viewed from above. World coordinates normalized to one model span.
// This is a height field, so overhangs are intentionally solid from below.
const SIDE: usize = 256;
fn cell(v: f32) -> f32 {
    (v + 0.5) * (SIDE - 1) as f32
}
fn rasterize(mesh: &[f32]) -> Vec<f32> {
    let mut field = vec![0f32; SIDE * SIDE];
    for t in mesh.chunks_exact(9) {
        let (x, y, z) = (cell(t[0]), t[1], cell(t[2]));
        let (a, b, c, d) = (
            cell(t[3]) - x,
            cell(t[5]) - z,
            cell(t[6]) - x,
            cell(t[8]) - z,
        );
        let det = a * d - b * c;
        if det.abs() < 1e-7 {
            continue;
        }
        let span = |o: f32, u: f32, v: f32| {
            ((o + u.min(v).min(0.)).ceil() as usize)
                ..=((o + u.max(v).max(0.)).floor() as usize).min(SIDE - 1)
        };
        for j in span(z, b, d) {
            for i in span(x, a, c) {
                let (dx, dz) = (i as f32 - x, j as f32 - z);
                let (u, v) = ((dx * d - dz * c) / det, (dz * a - dx * b) / det);
                if u >= 0. && v >= 0. && u + v <= 1. {
                    let h = &mut field[j * SIDE + i];
                    *h = h.max(y + u * (t[4] - y) + v * (t[7] - y));
                }
            }
        }
    }
    field
}
fn floor(p: Point, field: &[f32]) -> f32 {
    if p[0].abs() > 0.5 || p[2].abs() > 0.5 {
        return 0.;
    }
    field[cell(p[0]).round() as usize + SIDE * cell(p[2]).round() as usize]
}
fn constrain(p: &mut [Point], i: usize, j: usize, rest: f32, n: usize) {
    let pinned = |k| k == 0 || k == n - 1;
    let delta: Point = std::array::from_fn(|k| p[j][k] - p[i][k]);
    let length = delta.iter().map(|v| v * v).sum::<f32>().sqrt().max(1e-7);
    let f = (1. - rest / length) * if pinned(i) || pinned(j) { 1. } else { 0.5 };
    for (k, d) in delta.into_iter().enumerate() {
        if !pinned(i) {
            p[i][k] += f * d;
        }
        if !pinned(j) {
            p[j][k] -= f * d;
        }
    }
}
fn cloth(p: &mut [Point], prev: &mut [Point], n: usize, dt: f32, g: f32, wind: f32, field: &[f32]) {
    let rest = 1.1 / (n - 1) as f32;
    for i in 1..n * n {
        if i == n - 1 {
            continue;
        }
        let old = p[i];
        for k in 0..3 {
            p[i][k] += (old[k] - prev[i][k]) * 0.993;
        }
        p[i][1] -= g * dt * dt;
        p[i][2] += wind * dt * dt;
        prev[i] = old;
    }
    for _ in 0..4 {
        for i in 0..n * n {
            if i % n != 0 {
                constrain(p, i, i - 1, rest, n);
            }
            if i >= n {
                constrain(p, i, i - n, rest, n);
                if i % n != 0 {
                    let d = rest * std::f32::consts::SQRT_2;
                    constrain(p, i, i - n - 1, d, n);
                    constrain(p, i - 1, i - n, d, n);
                }
            }
        }
        for (pt, last) in p.iter_mut().zip(&mut *prev) {
            let surface = floor(*pt, field) + 0.009;
            if pt[1] < surface {
                // Dissipate tangential velocity at contact. Reset normal history
                // so moving across a height discontinuity cannot launch cloth.
                pt[1] = surface;
                last[1] = surface;
                for k in [0, 2] {
                    last[k] += 0.25 * (pt[k] - last[k]);
                }
            }
        }
    }
}
// Linear shallow-water equation, reflecting perimeter and dry cells.
fn waves(p: &mut [Point], v: &mut [Point], n: usize, dt: f32, g: f32, wet: &[bool]) {
    let k = g * 0.025 * ((n - 1) as f32 / 1.6).powi(2);
    for i in 0..p.len() {
        if !wet[i] {
            continue;
        }
        let mut lap = 0.;
        let mut add = |j: usize| {
            if wet[j] {
                lap += p[j][1] - p[i][1]
            }
        };
        if i % n != 0 {
            add(i - 1);
        }
        if i % n < n - 1 {
            add(i + 1);
        }
        if i >= n {
            add(i - n);
        }
        if i + n < p.len() {
            add(i + n);
        }
        v[i][1] = (v[i][1] + k * dt * lap) * (1. - dt * 0.45);
    }
    for (pt, vel) in p.iter_mut().zip(v) {
        pt[1] += dt * vel[1];
    }
}

#[no_mangle]
pub extern "C" fn bake(
    kind: u32,
    n: usize,
    frames: usize,
    fps: u32,
    mut seed: u32,
    g: f32,
    wind: f32,
    height: f32,
) -> *const Point {
    if kind > 2
        || !(4..=64).contains(&n)
        || !(2..=600).contains(&frames)
        || !(12..=120).contains(&fps)
        || !(0.1..=30.).contains(&g)
        || !(-10.0..=10.).contains(&wind)
        || !(0.0..=1.01).contains(&height)
    {
        return std::ptr::null();
    }
    let field = SOUP.with(|s| rasterize(&s.borrow()));
    let mut rng = || {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        (seed >> 8) as f32 / 16777216.
    };
    let mut p = Vec::with_capacity(n * n);
    let mut state = vec![[0.; 3]; n * n];
    let splash = (rng() - 0.5) * 0.8;
    for i in 0..n * n {
        let coord = |k: usize| k as f32 / (n - 1) as f32 - 0.5;
        let (x, z) = (coord(i % n), coord(i / n));
        let point = match kind {
            0 => [x * 1.1, height + 0.15, z * 1.1],
            1 => {
                state[i] = [(rng() - 0.5) * 0.35, 0., (rng() - 0.5) * 0.35];
                [rng() - 0.5, height + 0.1 + rng() * 0.4, rng() - 0.5]
            }
            _ => [x * 1.6, 0.09, z * 1.6],
        };
        p.push(point);
    }
    if kind == 0 {
        state.copy_from_slice(&p);
    }
    let wet: Vec<bool> = p.iter().map(|pt| floor(*pt, &field) < 0.09).collect();
    if kind == 2 {
        for (i, pt) in p.iter_mut().enumerate() {
            if wet[i] {
                pt[1] += 0.085 * (-95. * ((pt[0] - splash).powi(2) + (pt[2] - 0.3).powi(2))).exp();
            }
        }
    }
    let steps = 120u32.div_ceil(fps);
    let dt = 1. / (steps * fps) as f32;
    CACHE.with(|out| {
        let mut out = out.borrow_mut();
        out.clear();
        out.reserve(n * n * frames);
        out.extend_from_slice(&p);
        for _ in 1..frames {
            for _ in 0..steps {
                match kind {
                    0 => cloth(&mut p, &mut state, n, dt, g, wind, &field),
                    1 => {
                        for (pt, vel) in p.iter_mut().zip(&mut state) {
                            vel[1] -= g * dt;
                            vel[2] += wind * dt;
                            for k in 0..3 {
                                pt[k] += vel[k] * dt;
                            }
                            let h = floor(*pt, &field) + 0.005;
                            if pt[1] < h {
                                pt[1] = h;
                                vel[1] = vel[1].abs() * 0.47;
                                vel[0] *= 0.87;
                                vel[2] *= 0.87;
                            }
                        }
                    }
                    _ => waves(&mut p, &mut state, n, dt, g, &wet),
                }
            }
            out.extend_from_slice(&p);
        }
        out.as_ptr()
    })
}
