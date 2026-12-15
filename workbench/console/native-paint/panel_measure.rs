//! Measure a flat quad or nearly affine orthogonal patch on the evaluated
//! model. Pixel work remains available when a physical ruler would be unsafe.
use crate::{
    marking::PrintSurface,
    mesh_pick::face_components,
    mesh_vectors::{cross, difference, dot, unit, Point},
    registration_surface::Surface,
    registration_topology::adjacent,
    text_uv::basis,
};
use serde_json::{json, Value};
use std::collections::BTreeMap;

type Rect = [f64; 4];
type Uv = [[f64; 2]; 3];
const EDGE: f64 = 4096.;
const MIN: f64 = 1. / EDGE;

fn length(v: Point) -> f64 {
    dot(v, v).sqrt()
}
fn rounded(v: f64) -> f64 {
    (v * 1000.).round() / 1000.
}
fn face_normal([a, b, c]: [Point; 3]) -> Point {
    unit(cross(difference(b, a), difference(c, a)))
}
fn locate(out: &mut Value, center: Point, normal: Point) {
    out["centerMm"] = json!(center.map(|v| rounded(1000. * v)));
    out["normal"] = json!(normal.map(rounded));
}
fn bounds(uv: Uv) -> Rect {
    uv.into_iter().fold(
        [
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        ],
        |[l, t, r, b], [u, v]| [u.min(l), v.min(t), u.max(r), v.max(b)],
    )
}
fn valid([l, t, r, b]: Rect) -> bool {
    l >= 0. && t >= 0. && r <= 1. && b <= 1. && r - l >= MIN && b - t >= MIN
}
fn texture(mesh: &Surface, i: usize) -> Uv {
    mesh.uv[i].map(|[u, v]| [u, 1. - v])
}

// Sutherland–Hodgman, in local frame coordinates. A convex triangle clipped
// against a rectangle has at most seven vertices. Avoid per-face allocations.
fn fraction(uv: Uv, [l, t, r, b]: Rect) -> f64 {
    let mut points = [[0.; 2]; 8];
    points[..3].copy_from_slice(&uv.map(|[u, v]| [(u - l) / (r - l), (v - t) / (b - t)]));
    let mut n = 3;
    for (axis, edge) in [(0, 0.), (0, 1.), (1, 0.), (1, 1.)] {
        let mut out = [[0.; 2]; 8];
        let mut count = 0;
        let inside = |p: [f64; 2]| {
            if edge == 0. {
                p[axis] >= edge
            } else {
                p[axis] <= edge
            }
        };
        let mut a = points[n - 1];
        for &p in &points[..n] {
            if inside(a) != inside(p) {
                let t = (edge - a[axis]) / (p[axis] - a[axis]);
                let other = 1 - axis;
                out[count][axis] = edge;
                out[count][other] = a[other] + (p[other] - a[other]) * t;
                count += 1;
            }
            if inside(p) {
                out[count] = p;
                count += 1;
            }
            a = p;
        }
        if count < 3 {
            return 0.;
        }
        points = out;
        n = count;
    }
    (0..n)
        .map(|i| {
            let [x, y] = points[i];
            let [u, v] = points[(i + 1) % n];
            x * v - y * u
        })
        .sum::<f64>()
        .abs()
        * 0.5
}

// Rounded housings often have one flat quad surrounded by bevel strips. Detect
// the two real triangle halves of a centered UV rectangle. No extrapolation
// over the bevel, no surface estimate from a single point at the center.
#[derive(Default)]
struct Quad {
    rect: Rect,
    object: i32,
    points: [Option<Point>; 4],
    half: Option<usize>,
    normal: Point,
    paired: bool,
}
impl Quad {
    fn collect(&mut self, [l, t, r, b]: Rect, uv: Uv, xyz: [Point; 3], object: i32) {
        let rect @ [a, d, e, f] = bounds(uv);
        let (cx, cy) = ((l + r) * 0.5, (t + b) * 0.5);
        if a < l
            || d < t
            || e > r
            || f > b
            || cx <= a
            || cx >= e
            || cy <= d
            || cy >= f
            || !valid(rect)
            || (e - a) * (f - d) < (r - l) * (b - t) * 0.1
        {
            return;
        }
        let corners = [[a, d], [e, d], [e, f], [a, f]];
        if !uv.iter().all(|p| corners.contains(p)) {
            return;
        }
        let Some(missing) = corners.iter().position(|p| !uv.contains(p)) else {
            return;
        };
        let continuing = self.half.is_some();
        if continuing
            && (self.object != object
                || self.rect != rect
                || self.half != Some((missing + 2) % 4)
                || self.paired)
        {
            return;
        }
        for i in 0..3 {
            let k = corners.iter().position(|p| *p == uv[i]).unwrap();
            if self.points[k].is_some_and(|p| length(difference(p, xyz[i])) > 1e-6) {
                return;
            }
        }
        for i in 0..3 {
            let k = corners.iter().position(|p| *p == uv[i]).unwrap();
            self.points[k] = Some(xyz[i]);
        }
        self.rect = rect;
        self.normal = face_normal(xyz);
        self.object = object;
        self.half = Some(missing);
        self.paired = continuing;
    }
    fn apply(self, frame: Rect, out: &mut Value) -> Option<()> {
        if !self.paired {
            return None;
        }
        let [Some(a), Some(b), Some(c), Some(d)] = self.points else {
            return None;
        };
        let right = unit(std::array::from_fn(|i| (b[i] - a[i]) + (c[i] - d[i])));
        let normal = unit(cross(right, difference(d, a)));
        let down = unit(cross(normal, right));
        let relative = [a, b, c, d].map(|p| difference(p, a));
        let [p, q, s, u] = relative.map(|v| [dot(v, right), dot(v, down)]);
        // Inscribed orthogonal rectangle. A trapezoid's narrow end sets the
        // shared width, so a constant physical stroke has room at either end.
        let l = p[0].max(u[0]);
        let t = p[1].max(q[1]);
        let w = q[0].min(s[0]) - l;
        let h = u[1].min(s[1]) - t;
        if w.min(h) < 1e-6
            || relative
                .iter()
                .any(|&v| dot(v, normal).abs() > w.min(h) * 1e-4)
        {
            return None;
        }
        let surface = PrintSurface {
            rect: self.rect,
            diagonal: 1 - self.half? % 2,
            corners: [p, q, s, u].map(|[x, y]| [(x - l) / w, (y - t) / h]),
        };
        surface.check(frame).ok()?;
        out["mm"] = json!([rounded(w * 1000.), rounded(h * 1000.)]);
        out["surface"] = json!(surface);
        out["axes"] = json!([right, down].map(|axis| axis.map(rounded)));
        locate(
            out,
            std::array::from_fn(|i| a[i] + right[i] * (l + w * 0.5) + down[i] * (t + h * 0.5)),
            self.normal,
        );
        out["reason"] = Value::Null;
        Some(())
    }
}

#[derive(Default)]
struct Measure {
    quad: Quad,
    total: f64,
    fan: usize,
    invalid_fan: bool,
    weighted: [f64; 2],
    axes: Option<[Point; 2]>,
    center: Point,
    normal: Point,
    reason: Option<&'static str>,
}
impl Measure {
    fn sample(&mut self, frame @ [l, t, r, b]: Rect, uv: Uv, xyz: [Point; 3]) {
        let weight = fraction(uv, frame);
        if weight < 1e-10 {
            return;
        }
        self.total += weight;
        // Circular end caps leave the corners of their atlas rectangle empty.
        // Require a centred fan with every rim vertex on the fitted ellipse.
        if !self.invalid_fan {
            let radii =
                uv.map(|[x, y]| ((2. * x - l - r) / (r - l)).hypot((2. * y - t - b) / (b - t)));
            if radii.iter().filter(|&&v| v < 0.0001).count() == 1
                && radii.iter().filter(|&&v| (v - 1.).abs() < 0.0001).count() == 2
            {
                self.fan += 1;
            } else {
                self.invalid_fan = true;
            }
        }
        if self.reason.is_some() {
            return;
        }
        let Some(axes @ [du, dv]) = basis(uv, xyz, None) else {
            self.reason = Some("degenerate");
            return;
        };
        let scale = axes.map(length);
        if scale.iter().any(|v| !(1e-10..1e10).contains(v))
            || dot(du, dv).abs() > 0.02 * scale[0] * scale[1]
        {
            self.reason = Some("shear");
            return;
        }
        // Adjacent triangles must describe the same surface, not two unrelated
        // faces that happen to touch in the atlas. Compare extrapolated centers.
        let center = std::array::from_fn(|j| {
            xyz[0][j] + ((l + r) * 0.5 - uv[0][0]) * du[j] + ((t + b) * 0.5 - uv[0][1]) * dv[j]
        });
        if let Some(previous) = self.axes {
            if (0..2).any(|i| length(difference(previous[i], axes[i])) > 0.025 * scale[i])
                || length(difference(self.center, center))
                    > 0.015 * ((r - l) * scale[0]).min((b - t) * scale[1])
            {
                self.reason = Some("nonuniform");
                return;
            }
        } else {
            self.axes = Some(axes);
            self.center = center;
            self.normal = face_normal(xyz);
        }
        for (sum, extent) in self.weighted.iter_mut().zip(scale) {
            *sum += weight * extent;
        }
    }
    fn finish(self, region @ [l, t, r, b]: Rect) -> Value {
        let size = [r - l, b - t];
        let disk = !self.invalid_fan
            && self.fan >= 12
            && self.reason.is_none()
            && (self.total
                - self.fan as f64 * (std::f64::consts::TAU / self.fan as f64).sin() / 8.)
                .abs()
                < 0.0001;
        let reason = if self.total < 0.999 && !disk {
            Some("partial")
        } else if self.total > 1.001 {
            Some("overlap")
        } else {
            self.reason
        };
        let mut out = json!({"region":region,"px":size.map(|s|rounded(s*EDGE)),
            "surfaceCoverage":rounded(self.total*100.),"mm":null,"reason":reason});
        if reason.is_none() {
            // glTF model positions are meters. Round the ruler to one micron.
            out["mm"] = json!([
                rounded(size[0] * self.weighted[0] * 1000. / self.total),
                rounded(size[1] * self.weighted[1] * 1000. / self.total)
            ]);
            out["axes"] = json!(self
                .axes
                .unwrap()
                .map(|axis| axis.map(|v| rounded(v / length(axis)))));
            locate(&mut out, self.center, self.normal);
            if disk {
                // A diameter is not a guarantee that all four corners are printable.
                out["diameterMm"] = out["mm"].take();
                out["reason"] = json!("disk");
                out["shape"] = json!("disk");
                let [u, v] = self.axes.unwrap();
                let normal = self.normal;
                // Project world up onto the face. For a horizontal cap use world -Z.
                let up = if normal[2].abs() < 0.999 {
                    [0., 0., 1.]
                } else {
                    [0., 1., 0.]
                };
                let x = dot(up, u) / (dot(u, u) * size[0]);
                let y = dot(up, v) / (dot(v, v) * size[1]);
                out["clock"] = json!({
                    "twelveDeg":rounded(y.atan2(x).to_degrees()),
                    "clockwiseSign":if dot(cross(u,v),normal)<0. {1} else {-1}
                });
            }
        } else if matches!(reason, Some("shear" | "nonuniform")) {
            self.quad.apply(region, &mut out);
        }
        out
    }
}

// Use exactly the same seam and face connectivity as the native island fill.
fn islands(mesh: &Surface, slot: i32, limit: usize, near: Option<Point>) -> (usize, Vec<Value>) {
    if limit == 0 {
        return (0, Vec::new());
    }
    let eligible = |i: usize| mesh.materials[i] == slot && mesh.valid[i] != 0;
    let edges: Vec<_> = adjacent(
        &mesh.positions,
        &mesh.uv,
        &mesh.normals,
        &mesh.objects,
        &mesh.materials,
    )
    .filter_map(|(pair, seam)| {
        (seam == 0 && pair.iter().all(|&i| eligible(i as usize))).then_some(pair)
    })
    .collect();
    let mut labels = vec![0; mesh.uv.len()];
    if !face_components(&edges, None, &mut labels) {
        return (0, Vec::new());
    }
    let mut charts = BTreeMap::new();
    for (i, label) in labels.into_iter().enumerate().filter(|(i, _)| eligible(*i)) {
        let [l, t, r, b] = bounds(texture(mesh, i));
        let (rect, _, count, candidate) =
            charts
                .entry(label)
                .or_insert(([l, t, r, b], mesh.objects[i], 0usize, near.is_none()));
        if let Some(center) = near {
            // Filter before measurement. Only a triangle whose world bounds
            // contain the reflected center can belong to the opposite patch.
            let points = mesh.positions[i];
            *candidate |= (0..3).all(|k| {
                points.iter().any(|p| p[k] * 1000. <= center[k] + 0.1)
                    && points.iter().any(|p| p[k] * 1000. >= center[k] - 0.1)
            });
        }
        *rect = [
            rect[0].min(l),
            rect[1].min(t),
            rect[2].max(r),
            rect[3].max(b),
        ];
        *count += 1;
    }
    let area = |[l, t, r, b]: Rect| (b - t) * (r - l);
    let mut list: Vec<_> = charts.into_values().filter(|c| c.3 && valid(c.0)).collect();
    list.sort_by(|a, b| area(b.0).total_cmp(&area(a.0)));
    let count = list.len();
    (
        count,
        list.into_iter()
            .take(limit)
            .map(
                |(region, object, faces, _)| json!({"region":region,"object":object,"faces":faces}),
            )
            .collect(),
    )
}

pub(crate) fn inspect(
    mesh: &Surface,
    slot: i32,
    regions: &[Rect],
    limit: usize,
) -> Result<Value, &'static str> {
    if regions.len() > 128 || limit > 512 {
        return Err("最多同时测量 128 个区域、列出 512 个 UV 岛");
    }
    if !regions.iter().copied().all(valid) {
        return Err("请指定贴图内至少 1 个 4K 像素的区域");
    }
    let mut samples: Vec<_> = (0..regions.len()).map(|_| Measure::default()).collect();
    if !samples.is_empty() {
        for i in 0..mesh.uv.len() {
            if mesh.materials[i] != slot || mesh.valid[i] == 0 {
                continue;
            }
            let uv = texture(mesh, i);
            let [x, y, u, v] = bounds(uv);
            for (&frame @ [l, t, r, b], sample) in regions.iter().zip(&mut samples) {
                if u > l && x < r && v > t && y < b {
                    sample
                        .quad
                        .collect(frame, uv, mesh.positions[i], mesh.objects[i]);
                    sample.sample(frame, uv, mesh.positions[i]);
                }
            }
        }
    }
    let items: Vec<_> = samples
        .into_iter()
        .zip(regions)
        .map(|(s, &rect)| s.finish(rect))
        .collect();
    let (count, islands) = islands(mesh, slot, limit, None);
    Ok(json!({"regions":items,"islands":islands,"islandCount":count}))
}

fn reflect(mut v: Point, axis: usize) -> Point {
    v[axis] = -v[axis];
    v
}
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Plane {
    center_mm: Point,
    axes: [Point; 2],
    normal: Point,
    mm: [f64; 2],
}
impl Plane {
    fn match_reflection(&self, other: &Plane, axis: usize) -> Option<[bool; 2]> {
        let center = reflect(self.center_mm, axis);
        if self.center_mm[axis].abs() < 0.1
            || length(difference(center, other.center_mm)) > 0.1
            || dot(reflect(self.normal, axis), other.normal) < 0.998
        {
            return None;
        }
        let mut flips = [false; 2];
        for (k, flip) in flips.iter_mut().enumerate() {
            if (self.mm[k] - other.mm[k]).abs() > 0.01f64.max(self.mm[k] * 0.001) {
                return None;
            }
            let direction = dot(reflect(self.axes[k], axis), other.axes[k]);
            if direction.abs() < 0.998 {
                return None;
            }
            *flip = direction < 0.;
        }
        Some(flips)
    }
}

/// Only pair a unique geometric match. A rim or the rear of a thin panel
/// may have identical width and height but a different center or winding.
pub(crate) fn opposite(
    mesh: &Surface,
    slot: i32,
    from: &Value,
    axis: &str,
) -> Result<Value, &'static str> {
    let index = match axis {
        "x" => 0,
        "y" => 1,
        "z" => 2,
        _ => return Err("镜像轴须为 x、y 或 z"),
    };
    let source: Plane =
        serde_json::from_value(from.clone()).map_err(|_| "请先选择可测量的平整区域")?;
    let (count, charts) = islands(mesh, slot, 128, Some(reflect(source.center_mm, index)));
    if count > charts.len() {
        return Err("对侧重叠区域太多，请手动选择");
    }
    let rects: Vec<Rect> = charts
        .iter()
        .map(|item| serde_json::from_value(item["region"].clone()).unwrap())
        .collect();
    let mut info = inspect(mesh, slot, &rects, 0)?;
    let mut matched = Value::Null;
    for (chart, patch) in charts.iter().zip(info["regions"].as_array_mut().unwrap()) {
        let Ok(plane) = serde_json::from_value(patch.clone()) else {
            continue;
        };
        let Some([x, y]) = source.match_reflection(&plane, index) else {
            continue;
        };
        if !matched.is_null() {
            return Err("找到多块重合的对侧面，请手动选择");
        }
        patch["object"] = chart["object"].clone();
        patch["flipX"] = json!(x);
        patch["flipY"] = json!(y);
        matched = patch.take();
    }
    Ok(matched)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn opposite_checks_winding_and_position_before_uv_direction() {
        let left = Plane {
            center_mm: [-105., 40., 75.],
            mm: [80., 35.],
            normal: [-1., 0., 0.],
            axes: [[0., 1., 0.], [0., 0., -1.]],
        };
        let mut right = Plane {
            center_mm: [105., 40., 75.],
            mm: left.mm,
            normal: [1., 0., 0.],
            axes: [[0., -1., 0.], [0., 0., -1.]],
        };
        assert_eq!(left.match_reflection(&right, 0), Some([true, false]));
        assert_eq!(left.match_reflection(&right, 1), None);
        right.normal = left.normal;
        assert_eq!(left.match_reflection(&right, 0), None);
        right.center_mm[0] = 104.5;
        right.normal = [1., 0., 0.];
        assert_eq!(left.match_reflection(&right, 0), None);
    }
    #[test]
    fn clipped_rectangle_uses_both_triangles_and_rejects_inconsistent_faces() {
        let frame = [0.2, 0.4, 0.8, 0.6];
        let mut m = Measure::default();
        for uv in [
            [[0., 0.], [1., 0.], [0., 1.]],
            [[1., 0.], [1., 1.], [0., 1.]],
        ] {
            m.sample(frame, uv, uv.map(|[u, v]| [-0.5 * u, 0., 0.2 * v]));
        }
        let metrics = m.finish(frame);
        assert_eq!(metrics["surfaceCoverage"], json!(100.));
        assert_eq!(metrics["axes"], json!([[-1., 0., 0.], [0., 0., 1.]]));
        assert!((metrics["mm"][0].as_f64().unwrap() - 300.).abs() < 1e-6);
        assert!((metrics["mm"][1].as_f64().unwrap() - 40.).abs() < 1e-6);
        let mut m = Measure::default();
        let uv = [[0., 0.], [1., 0.], [0., 1.]];
        m.sample(frame, uv, uv.map(|[u, v]| [u, v, 0.]));
        m.sample(frame, uv, uv.map(|[u, v]| [u, v, 0.1]));
        assert_eq!(m.finish(frame)["reason"], "nonuniform");
    }
    #[test]
    fn no_ruler_for_holes_or_overlaps() {
        let uv = [[0., 0.], [1., 0.], [0., 1.]];
        for n in [1, 3] {
            let mut m = Measure::default();
            let frame = [0., 0., 1., 1.];
            for _ in 0..n {
                m.sample(frame, uv, uv.map(|[u, v]| [u, v, 0.]));
            }
            let result = m.finish(frame);
            assert!(result["mm"].is_null());
            assert_eq!(result["reason"], if n == 1 { "partial" } else { "overlap" });
        }
    }
}
