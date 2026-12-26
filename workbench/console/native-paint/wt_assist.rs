//! WT painting assistant. Indexed wt-assets meshes stay in the worker.
//! Reference view and original UV use the same barycentric coordinates.
use std::cell::RefCell;
#[path = "wt_clearance.rs"]
mod clearance;
#[path = "wt_hardware.rs"]
mod hardware;
#[path = "wt_panel.rs"]
mod panel;
#[path = "wt_quality.rs"]
mod quality;
#[path = "wt_sheet.rs"]
mod sheet;

const SIDE: usize = 960;
const HEIGHT: usize = 600;
const HIT: u8 = 1;
const MISS: u8 = 2;
const SHARED: u8 = 4;
const POS: u8 = 8;
const NEG: u8 = 16;
const PROTECTED: u8 = 32;
const HIDDEN: u8 = 64;
const PAINT: u8 = 128;

type V = [f32; 5];
#[derive(Default)]
struct Mesh {
    vertices: Vec<V>,
    triangles: Vec<[u32; 3]>,
    index: usize,
    flags: u32, // 1 current material, 2 same source, 4 protected
    components: Vec<u32>,
}
#[derive(Default)]
struct Scene {
    meshes: Vec<Mesh>,
    hardware: Vec<[u32; 6]>,
    fitting_groups: Vec<[u32; 2]>,
    fitting_ids: Vec<u32>,
    protected_pick: bool,
    scratch: Vec<u32>,
    size: [usize; 2],
    ids: Vec<u32>,
    coords: Vec<u32>,
    shade: Vec<u8>,
    mask: Vec<u8>,
    depth: Vec<f32>,
    source: panel::Image,
    atlas: Vec<[u8; 4]>,
    coverage: Vec<u8>,
    surface: Vec<f32>,
    behind: Vec<u8>,
    under: Vec<u32>,
    normals: Vec<[f32; 3]>,
    density: Vec<f32>,
    rejected: u32,
    risk: Vec<u8>,
    safe_rect: [u32; 4],
    subject_report: [u32; 17],
    photo_transform: Option<[f32; 4]>,
    view_scale: f32,
    chart_xy: Vec<[f32; 2]>,
    triangles: usize,
    vertices: usize,
}
thread_local! {static STATE:RefCell<Scene>=RefCell::default();}
fn edge(a: V, b: V, p: V) -> f32 {
    (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])
}
fn raster(
    [a, b, c]: [V; 3],
    [w, h]: [usize; 2],
    wrap: bool,
    budget: &mut usize,
    mut pixel: impl FnMut(usize, f32, f32, bool),
) -> Option<()> {
    let area = edge(a, b, c);
    if area.abs() < 1e-8 {
        return Some(());
    }
    let limits = |j: usize, n: usize| {
        let l = (a[j].min(b[j]).min(c[j]) - 0.5).ceil() as i32;
        let r = (a[j].max(b[j]).max(c[j]) - 0.5).floor() as i32;
        if wrap {
            (l, r)
        } else {
            (l.max(0), r.min(n as i32 - 1))
        }
    };
    let (x0, x1) = limits(0, w);
    let (y0, y1) = limits(1, h);
    if x1 < x0 || y1 < y0 {
        return Some(());
    }
    *budget = budget.checked_sub((x1 - x0 + 1) as usize * (y1 - y0 + 1) as usize)?;
    // Half-open edge rule keeps a quad's diagonal out of the overlap count.
    let inside = |s: f32, a: V, b: V| {
        let (a, b) = if area > 0. { (a, b) } else { (b, a) };
        s * area > 0. || s == 0. && (a[1] < b[1] || a[1] == b[1] && a[0] > b[0])
    };
    for y in y0..=y1 {
        let row = y.rem_euclid(h as i32) as usize * w;
        for x in x0..=x1 {
            let p = [x as f32 + 0.5, y as f32 + 0.5, 0., 0., 0.];
            let f = edge(c, a, p);
            let g = edge(a, b, p);
            if inside(f, c, a) && inside(g, a, b) && inside(edge(b, c, p), b, c) {
                pixel(
                    row + x.rem_euclid(w as i32) as usize,
                    f / area,
                    g / area,
                    area < 0.,
                );
            }
        }
    }
    Some(())
}

fn projection(v: V, axis: usize) -> V {
    let [x, y, z, u, t] = v;
    let [a, b, d] = match axis {
        0 => [x, -y, z],
        1 => [-x, -y, -z],
        2 => [-z, -y, x],
        3 => [z, -y, -x],
        4 => [z, -x, y],
        _ => [z, x, -y],
    };
    [a, b, d, u, t]
}
fn decorate(p: [f32; 3], args: &[u32], kind: u32) -> bool {
    if kind == 0 {
        return true;
    }
    let param = |i: usize| f32::from_bits(args[i]);
    let v: [f32; 3] = std::array::from_fn(|i| p[i] - param(i + 1));
    let axis = args[4] as usize;
    let (x, y) = (v[(axis + 1) % 3], v[(axis + 2) % 3]);
    let center = param(7);
    let width = param(8);
    if kind == 3 {
        return (v[axis] / param(6) + 0.5 - center).abs() <= width * 0.5;
    }
    let r = x.hypot(y) / param(5);
    if (r - center).abs() > width * 0.5 {
        return false;
    }
    if kind == 2 {
        let n = y.atan2(x) * param(9) / std::f32::consts::TAU;
        return (n - n.round()).abs() <= 0.15;
    }
    true
}
fn allowed(bits: u8, shared: bool, front: bool) -> bool {
    bits & HIT != 0
        && bits & (MISS | PROTECTED) == 0
        && (shared || bits & SHARED == 0)
        && (!front || bits & HIDDEN == 0)
}
impl Scene {
    fn add(&mut self, index: usize, flags: u32, vertices: usize) -> Option<()> {
        if !self.hardware.is_empty()
            || index >= 4096
            || vertices == 0
            || vertices > 2_000_000
            || self.meshes.len() >= 8192
            || self.vertices + vertices > 4_000_000
            || self.scratch.len() <= vertices * 5
        {
            return None;
        }
        let (data, idx) = self.scratch.split_at(vertices * 5);
        if !idx.len().is_multiple_of(3) || self.triangles + idx.len() / 3 > 3_000_000 {
            return None;
        }
        let mut mesh = Mesh {
            index,
            flags,
            ..Default::default()
        };
        for v in data.chunks_exact(5) {
            let p: V = std::array::from_fn(|i| f32::from_bits(v[i]));
            if p.iter().any(|f| !f.is_finite() || f.abs() > 1e5)
                || flags & 3 != 0 && p[3..].iter().any(|f| !(-2.0..=3.0).contains(f))
            {
                return None;
            }
            mesh.vertices.push(p);
        }
        for t in idx.chunks_exact(3) {
            if t.iter().any(|&i| i as usize >= vertices) {
                return None;
            }
            mesh.triangles.push([t[0], t[1], t[2]]);
        }
        self.vertices += vertices;
        self.triangles += mesh.triangles.len();
        self.meshes.push(mesh);
        Some(())
    }
    fn draw(&mut self, view: usize, kind: u32, flags: u32, min_density: f32) -> Option<()> {
        let [w, h] = self.size;
        self.rejected = 0;
        self.protected_pick = false;
        let protection = (flags >> 7) & 3;
        let check_panels = flags & 512 != 0;
        if (protection != 0 || check_panels) && self.hardware.is_empty() {
            return None;
        }
        let fitting = |m: &Mesh, face: usize| {
            if protection == 0 || m.flags & 1 == 0 {
                return 0;
            }
            let id = m.components[face];
            if self.hardware[id as usize][5] & protection != 0 {
                id + 1
            } else {
                0
            }
        };
        let guarded = |id: u32| id != 0 && self.hardware[id as usize - 1][5] & 4 == 0;
        let guard = min_density > 0. && kind == 4;
        if w == 0 || h == 0 || view > 5 || kind > 4 {
            return None;
        }
        let args = &self.scratch;
        let mut lo = [f32::INFINITY; 2];
        let mut hi = [f32::NEG_INFINITY; 2];
        for m in &self.meshes {
            let a = args.get(m.index * 10..m.index * 10 + 10)?;
            if a[4] > 2
                || a[1..].iter().any(|x| !f32::from_bits(*x).is_finite())
                || a[5] == 0
                || a[6] == 0
            {
                return None;
            }
            if flags & 4 != 0 && (a[0] == 0 || m.flags & 1 == 0) {
                continue;
            }
            for v in &m.vertices {
                let p = projection(*v, view);
                for i in 0..2 {
                    lo[i] = lo[i].min(p[i]);
                    hi[i] = hi[i].max(p[i]);
                }
            }
        }
        let frame = |lo: [f32; 2], hi: [f32; 2]| {
            let scale = 0.92 * (SIDE as f32 / (hi[0] - lo[0])).min(HEIGHT as f32 / (hi[1] - lo[1]));
            if !scale.is_finite() || scale <= 0. {
                return None;
            }
            let screen = move |v: V| {
                let mut p = projection(v, view);
                p[0] = (p[0] - (hi[0] + lo[0]) * 0.5) * scale + SIDE as f32 * 0.5;
                p[1] = (p[1] - (hi[1] + lo[1]) * 0.5) * scale + HEIGHT as f32 * 0.5;
                p
            };
            Some((screen, scale))
        };
        if flags & 64 != 0 {
            // Detail audit: reproject geometry instead of stretching the small overview.
            let (_, scale) = frame(lo, hi)?;
            let [x, y, zoom] = args.last_chunk::<3>()?.map(f32::from_bits);
            if !(0.0..=SIDE as f32).contains(&x)
                || !(0.0..=HEIGHT as f32).contains(&y)
                || !(1.0..=12.).contains(&zoom)
                || flags & 32 == 0
                || kind != 0
            {
                return None;
            }
            for (i, length) in [SIDE as f32, HEIGHT as f32].into_iter().enumerate() {
                let center = (hi[i] + lo[i]) * 0.5 + ([x, y][i] - length * 0.5) / scale;
                let half = length * 0.46 / (scale * zoom);
                lo[i] = center - half;
                hi[i] = center + half;
            }
        }
        let (pick, mut scale) = frame(lo, hi)?;
        let mut screen = pick;
        let chart = if kind == 4 {
            let chart = panel::Chart::build(&self.meshes, args, pick, view, self.source.size)?;
            // Retain the original click coordinates when refitting to the picked panel.
            lo.fill(f32::INFINITY);
            hi.fill(f32::NEG_INFINITY);
            for (mesh, faces) in self.meshes.iter().zip(&chart.faces) {
                for (ti, (t, face)) in mesh.triangles.iter().zip(faces).enumerate() {
                    if face.is_none() {
                        continue;
                    }
                    // Never redirect a selected fitting onto a plate behind it.
                    if guarded(fitting(mesh, ti)) {
                        self.protected_pick = true;
                        return None;
                    }
                    for k in t {
                        let p = projection(mesh.vertices[*k as usize], view);
                        for i in 0..2 {
                            lo[i] = lo[i].min(p[i]);
                            hi[i] = hi[i].max(p[i]);
                        }
                    }
                }
            }
            (screen, scale) = frame(lo, hi)?;
            Some(chart)
        } else {
            None
        };
        let photo = kind == 4 && !self.source.pixels.is_empty();
        self.photo_transform = chart.as_ref().filter(|_| photo).map(|c| c.transform);
        let inspect = flags & 8 != 0 || kind == 4;
        if inspect {
            self.normals.resize(SIDE * HEIGHT, [0.; 3]);
            self.density.resize(SIDE * HEIGHT, 0.);
            self.density.fill(0.);
        }
        self.atlas.clear();
        if photo {
            self.atlas.resize(w * h, [0; 4]);
            self.chart_xy.resize(SIDE * HEIGHT, [0.; 2]);
        }
        self.coverage.resize(w * h, 0);
        self.coverage.fill(0);
        self.surface.resize(SIDE * HEIGHT, f32::NEG_INFINITY);
        self.surface.fill(f32::NEG_INFINITY);
        // An importer can merge adjacent skirts into one object. Preserve
        // disconnected plate edges even when depth and UVs appear continuous.
        let mut panels = if check_panels {
            vec![0; SIDE * HEIGHT]
        } else {
            Vec::new()
        };
        self.behind.resize(SIDE * HEIGHT, 0);
        self.behind.fill(0);
        self.depth.fill(f32::NEG_INFINITY);
        self.ids.fill(0);
        let picking = protection != 0 && chart.is_none();
        if picking {
            self.fitting_ids.resize(SIDE * HEIGHT, 0);
            self.fitting_ids.fill(0);
        }
        self.mask.fill(0);
        let mut budget = 420_000_000;
        for (mi, m) in self.meshes.iter().enumerate() {
            let a = &args[m.index * 10..m.index * 10 + 10];
            let selected = m.flags & 1 != 0 && a[0] != 0;
            for (ti, tri) in m.triangles.iter().enumerate() {
                let flat = chart
                    .as_ref()
                    .and_then(|c| c.faces[mi].get(ti).copied().flatten());
                let placed = flat.map(|f| chart.as_ref().unwrap().placed(f));
                let p = tri.map(|i| m.vertices[i as usize]);
                let hardware_id = fitting(m, ti);
                // A group exception is local to a flat fill. Keep SHARED for
                // diagnostics and use PAINT provisionally until all copies vote.
                let group_fill = selected
                    && kind == 0
                    && flags & (2 | 8) == 0
                    && hardware_id != 0
                    && !guarded(hardware_id)
                    && self
                        .fitting_groups
                        .get(hardware_id as usize - 1)
                        .is_some_and(|row| row[0] != 0 && row[0] != u32::MAX);
                let s = p.map(screen);
                let interp = |t: &[V; 3], j: usize, f: f32, g: f32| {
                    t[0][j] + f * (t[1][j] - t[0][j]) + g * (t[2][j] - t[0][j])
                };
                if m.flags & 3 != 0 {
                    let protected = m.flags & 4 != 0 || guarded(hardware_id);
                    let uv = p.map(|v| [v[3] * w as f32, v[4] * h as f32, 0., 0., 0.]);
                    raster(uv, [w, h], true, &mut budget, |i, f, g, neg| {
                        let b = &mut self.mask[i];
                        if *b != 0 {
                            *b |= SHARED
                        }
                        *b |= if neg { NEG } else { POS };
                        if protected {
                            *b |= PROTECTED
                        }
                        if group_fill {
                            *b |= PAINT;
                        }
                        let mut alpha = 0;
                        if selected {
                            if let Some(coords) = placed {
                                if photo {
                                    let rgba = self.source.sample(coords, uv, f, g);
                                    self.atlas[i] = rgba;
                                    alpha = rgba[3];
                                } else {
                                    alpha = 255;
                                }
                            } else if kind == 0 {
                                alpha = 255;
                            } else if kind < 4 {
                                if flags & 16 != 0 {
                                    let det = edge(uv[0], uv[1], uv[2]);
                                    let mut hits = 0u16;
                                    for x in [-0.375, -0.125, 0.125, 0.375] {
                                        for y in [-0.375, -0.125, 0.125, 0.375] {
                                            let df = (x * (uv[2][1] - uv[0][1])
                                                - y * (uv[2][0] - uv[0][0]))
                                                / det;
                                            let dg = (y * (uv[1][0] - uv[0][0])
                                                - x * (uv[1][1] - uv[0][1]))
                                                / det;
                                            hits += decorate(
                                                std::array::from_fn(|j| {
                                                    interp(&p, j, f + df, g + dg)
                                                }),
                                                a,
                                                kind,
                                            )
                                                as u16;
                                        }
                                    }
                                    alpha = ((hits * 255 + 8) / 16) as u8;
                                } else if decorate(
                                    std::array::from_fn(|j| interp(&p, j, f, g)),
                                    a,
                                    kind,
                                ) {
                                    alpha = 255
                                }
                            }
                        }
                        if alpha > 0 {
                            if *b & HIT != 0 && self.coverage[i] != alpha {
                                *b |= MISS
                            }
                            *b |= HIT;
                            self.coverage[i] = alpha;
                        } else {
                            *b |= MISS
                        }
                    })?;
                }
                let dx = s[1][0] - s[0][0];
                let dy = s[1][1] - s[0][1];
                let dz = (s[1][2] - s[0][2]) * scale;
                let ux = s[2][0] - s[0][0];
                let uy = s[2][1] - s[0][1];
                let uz = (s[2][2] - s[0][2]) * scale;
                let nx = dy * uz - dz * uy;
                let ny = dz * ux - dx * uz;
                let nz = dx * uy - dy * ux;
                let length = (nx * nx + ny * ny + nz * nz).sqrt().max(f32::MIN_POSITIVE);
                let normal = [nx / length, ny / length, nz / length];
                let density = if inspect && selected {
                    quality::density(p, self.size)
                } else {
                    0.
                };
                let shade =
                    (65. + 150. * ((nx * 0.25 + ny * 0.52 + nz * 0.8) / length).abs()) as u8;
                raster(s, [SIDE, HEIGHT], false, &mut budget, |i, f, g, _| {
                    let d = interp(&s, 2, f, g);
                    self.depth[i] = self.depth[i].max(d);
                    // Once a panel is picked, inspect its own depth even under hardware
                    // belonging to the same mesh. Full-scene depth still vetoes hidden texels.
                    if (inspect && !selected)
                        || (chart.is_some() && flat.is_none())
                        || self.surface[i] >= d
                    {
                        return;
                    }
                    if photo {
                        if let Some([a, b, c]) = flat {
                            self.chart_xy[i] = std::array::from_fn(|j| {
                                a[j] + f * (b[j] - a[j]) + g * (c[j] - a[j])
                            });
                        }
                    }
                    if inspect {
                        self.normals[i] = normal;
                        self.density[i] = density;
                    }
                    self.surface[i] = d;
                    self.shade[i] = shade;
                    self.ids[i] = m.index as u32 + 1;
                    if check_panels && selected {
                        panels[i] = m.components[ti] + 1;
                    }
                    if picking {
                        self.fitting_ids[i] = if selected && m.flags & 4 == 0 {
                            hardware_id
                        } else {
                            0
                        };
                    }
                    let texel = |j, n: usize| {
                        ((interp(&s, j, f, g).rem_euclid(1.) * n as f32) as usize).min(n - 1)
                    };
                    self.coords[i] = if m.flags & 1 == 0 {
                        u32::MAX
                    } else {
                        (texel(3, w) + texel(4, h) * w) as u32
                    };
                })?;
            }
        }
        if inspect {
            for i in 0..self.surface.len() {
                self.behind[i] = (self.surface[i].is_finite()
                    && self.depth[i] - self.surface[i] > clearance::STEP_M)
                    as u8;
            }
        }
        if flags & 32 != 0 {
            // A near, front-facing layer behind a latch can belong to the same primitive.
            // Keep it for the batch mask check, without mistaking the opposite hull for it.
            let mut near = vec![f32::NEG_INFINITY; SIDE * HEIGHT];
            self.under.resize(SIDE * HEIGHT, u32::MAX);
            self.under.fill(u32::MAX);
            for m in &self.meshes {
                if m.flags & 1 == 0 || args[m.index * 10] == 0 {
                    continue;
                }
                for tri in &m.triangles {
                    let s = tri.map(|i| screen(m.vertices[i as usize]));
                    if edge(s[0], s[1], s[2]) >= 0. {
                        continue;
                    }
                    raster(s, [SIDE, HEIGHT], false, &mut budget, |i, f, g, _| {
                        let at =
                            |j: usize| s[0][j] + (s[1][j] - s[0][j]) * f + (s[2][j] - s[0][j]) * g;
                        let z = at(2);
                        if z <= near[i]
                            || !(clearance::STEP_M..=0.25).contains(&(self.depth[i] - z))
                        {
                            return;
                        }
                        near[i] = z;
                        let texel =
                            |j, n: usize| ((at(j).rem_euclid(1.) * n as f32) as usize).min(n - 1);
                        self.under[i] = (texel(3, w) + texel(4, h) * w) as u32;
                    })?;
                }
            }
        }
        // A hidden copy vetoes the entire texel, even in shared mode.
        // Check the original footprint before front-only clipping can turn lettering
        // into fragments. Keep a preview of the complete proposal for repositioning.
        if guard {
            self.clearance(scale, min_density, &panels);
            // Count a shared/protected target once even if several faces map to it.
            self.rejected = self
                .mask
                .iter()
                .filter(|&&b| b & HIT != 0 && !allowed(b, false, false))
                .count() as u32;
        }
        if flags & 2 != 0 || guard {
            let args = &self.scratch;
            for m in &self.meshes {
                if m.flags & 1 == 0 || args[m.index * 10] == 0 {
                    continue;
                }
                for tri in &m.triangles {
                    let s = tri.map(|i| screen(m.vertices[i as usize]));
                    let sparse = guard
                        && quality::density(tri.map(|i| m.vertices[i as usize]), self.size)
                            < min_density;
                    let uv = s.map(|v| [v[3] * w as f32, v[4] * h as f32, 0., 0., 0.]);
                    raster(uv, [w, h], true, &mut budget, |i, f, g, _| {
                        if self.mask[i] & HIT == 0 {
                            return;
                        }
                        let at =
                            |j: usize| s[0][j] + (s[1][j] - s[0][j]) * f + (s[2][j] - s[0][j]) * g;
                        let (x, y) = (at(0), at(1));
                        if x < 0. || x >= SIDE as f32 || y < 0. || y >= HEIGHT as f32 {
                            if guard && allowed(self.mask[i], false, false) {
                                self.rejected += 1;
                            }
                            self.mask[i] |= HIDDEN;
                            return;
                        }
                        let q = y as usize * SIDE + x as usize;
                        let hidden = self.ids[q] != m.index as u32 + 1
                            || (inspect && self.behind[q] != 0)
                            || (self.depth[q] - at(2)).abs() * scale >= 1.5;
                        if guard
                            && allowed(self.mask[i], false, false)
                            && (sparse || hidden || self.risk[q] != 0)
                        {
                            self.rejected += 1;
                        }
                        if hidden {
                            self.mask[i] |= HIDDEN
                        }
                    })?;
                }
            }
        }
        if inspect && !guard {
            self.clearance(scale, min_density, &panels);
        }
        for (i, b) in self.mask.iter_mut().enumerate() {
            let reuse = *b & PAINT != 0 || (flags & 1 != 0 && kind != 4);
            *b &= !PAINT;
            if allowed(*b, reuse, flags & 2 != 0) {
                *b |= PAINT
            } else {
                self.coverage[i] = 0;
                if photo {
                    self.atlas[i] = [0; 4];
                }
            }
        }
        Some(())
    }
}
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn assist_init(w: usize, h: usize) -> bool {
    if ![w, h].iter().all(|n| *n <= 4096 && n.is_power_of_two()) {
        return false;
    }
    STATE.with_borrow_mut(|s| {
        *s = Scene {
            size: [w, h],
            ids: vec![0; SIDE * HEIGHT],
            coords: vec![0; SIDE * HEIGHT],
            shade: vec![0; SIDE * HEIGHT],
            depth: vec![0.; SIDE * HEIGHT],
            mask: vec![0; w * h],
            ..Default::default()
        }
    });
    true
}
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn assist_buffer(n: usize) -> *mut u32 {
    if !(1..=16_000_000).contains(&n) {
        return std::ptr::null_mut();
    }
    STATE.with_borrow_mut(|s| {
        s.scratch.resize(n, 0);
        s.scratch.as_mut_ptr()
    })
}
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn assist_mesh(index: usize, flags: u32, n: usize) -> bool {
    STATE.with_borrow_mut(|s| s.add(index, flags, n).is_some())
}
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn assist_draw(view: usize, kind: u32, flags: u32) -> bool {
    assist_draw_detail(view, kind, flags, 0.)
}
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn assist_draw_detail(view: usize, kind: u32, flags: u32, minimum: f32) -> bool {
    (0.0..=100_000.).contains(&minimum)
        && STATE.with_borrow_mut(|s| s.draw(view, kind, flags, minimum).is_some())
}
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn assist_rejected() -> u32 {
    STATE.with_borrow(|s| s.rejected)
}
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn assist_image(w: usize, h: usize) -> *mut u8 {
    STATE.with_borrow_mut(|s| s.source.resize(w, h))
}
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn assist_view_scale() -> f32 {
    STATE.with_borrow(|s| s.view_scale)
}
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn assist_output(index: u32) -> *const u8 {
    STATE.with_borrow(|s| match index {
        0 => s.mask.as_ptr(),
        1 => s.ids.as_ptr().cast(),
        2 => s.coords.as_ptr().cast(),
        4 => s.coverage.as_ptr(),
        5 if s.atlas.is_empty() => std::ptr::null(),
        5 => s.atlas.as_ptr().cast(),
        6 => s.surface.as_ptr().cast(),
        7 => s.behind.as_ptr(),
        8 => s.chart_xy.as_ptr().cast(),
        9 => s.under.as_ptr().cast(),
        10 => s.risk.as_ptr(),
        11 => s.safe_rect.as_ptr().cast(),
        12 => s.depth.as_ptr().cast(),
        13 => s.density.as_ptr().cast(),
        14 => s.hardware.as_ptr().cast(),
        15 => s.fitting_ids.as_ptr().cast(),
        _ => s.shade.as_ptr(),
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn same_diagonal_is_not_shared() {
        let p = |x, y| [x, y, 0., 0., 0.];
        let mut counts = [0; 16];
        let mut budget = 32;
        for tri in [
            [p(0., 0.), p(4., 0.), p(4., 4.)],
            [p(0., 0.), p(0., 4.), p(4., 4.)],
        ] {
            raster(tri, [4, 4], true, &mut budget, |i, _, _, _| counts[i] += 1).unwrap()
        }
        assert_eq!(counts, [1; 16]);
    }
    #[test]
    fn conflicts_always_win() {
        for bits in [MISS, PROTECTED, SHARED | MISS] {
            assert!(!allowed(HIT | bits, true, false))
        }
        assert!(!allowed(HIT | SHARED, false, false));
        assert!(allowed(HIT | SHARED, true, false));
        assert!(!allowed(HIT | SHARED | HIDDEN, true, true));
        assert!(allowed(HIT, true, true));
    }
}
