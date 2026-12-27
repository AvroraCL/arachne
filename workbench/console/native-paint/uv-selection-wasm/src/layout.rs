//! Canvas bounds, arranged layer offsets and snapping in the drawing workspace.

use super::{document_dimensions::GRID, placement::Affine, Point};
use serde::Deserialize;
use serde_json::{json, Value};
use std::f64::consts::PI;
use std::slice::{from_raw_parts, from_raw_parts_mut};

pub(super) type Bounds = [f64; 4];

pub(super) fn bounds_union(a: Bounds, b: Bounds) -> Bounds {
    [
        a[0].min(b[0]),
        a[1].min(b[1]),
        a[2].max(b[2]),
        a[3].max(b[3]),
    ]
}

pub(super) fn point_bounds([x, y]: Point) -> Bounds {
    [x, y, x, y]
}

fn corners([left, top, right, bottom]: Bounds) -> [Point; 4] {
    [[left, top], [right, top], [right, bottom], [left, bottom]]
}

fn center(bounds: Bounds, axis: usize) -> f64 {
    (bounds[axis] + bounds[axis + 2]) / 2.0
}

// Uniform scripts keep their scalar. New edits can carry both axes.
#[derive(Clone, Copy, Deserialize)]
#[serde(untagged)]
pub(super) enum LayoutScale {
    Uniform(f64),
    Axes(Point),
}
impl LayoutScale {
    pub(super) fn axes(self) -> Point {
        match self {
            Self::Uniform(n) => [n; 2],
            Self::Axes(pair) => pair,
        }
    }
}

pub(super) struct Transform {
    pivot: Point,
    origin: Point,
    scale: Point,
    trig: Point,
}

impl Transform {
    pub(super) fn new(pivot: Point, offset: Point, scale: Point, degrees: f64) -> Self {
        let angle = degrees * PI / 180.0;
        let origin = [pivot[0] + offset[0], pivot[1] + offset[1]];
        Self {
            pivot,
            origin,
            scale,
            trig: [angle.cos(), angle.sin()],
        }
    }

    fn apply(&self, [x, y]: Point) -> Point {
        let dx = (x - self.pivot[0]) * self.scale[0];
        let dy = (y - self.pivot[1]) * self.scale[1];
        let [c, s] = self.trig;
        [
            self.origin[0] + (dx * c - dy * s),
            self.origin[1] + (dx * s + dy * c),
        ]
    }

    fn bounds(&self, bounds: Bounds) -> Bounds {
        corners(bounds)
            .map(|point| point_bounds(self.apply(point)))
            .into_iter()
            .reduce(bounds_union)
            .unwrap()
    }

    pub(super) fn layer_pose(&self, [x, y, size, rotation]: [f64; 4], angle: f64) -> [f64; 4] {
        let [x, y] = self.apply([x, y]);
        let rotation = (((rotation + angle + 180.0) % 360.0 + 360.0) % 360.0) - 180.0;
        // Independent axes are stored in stretch, not applied twice.
        let uniform = if self.scale[0].abs() == self.scale[1].abs() {
            self.scale[0].abs()
        } else {
            1.
        };
        [x, y, size * uniform, rotation]
    }
}

/// # Safety
/// The buffer holds four writable coordinates followed by count bounds.
/// Count is positive. With pairs, each input entry is one point instead.
#[no_mangle]
pub unsafe extern "C" fn union_image_layout_bounds(data: *mut f64, count: usize, pairs: bool) {
    let entries = unsafe { data.add(4) };
    let bounds = if pairs {
        unsafe { from_raw_parts(entries.cast::<Point>(), count) }
            .iter()
            .copied()
            .map(point_bounds)
            .reduce(bounds_union)
    } else {
        unsafe { from_raw_parts(entries.cast::<Bounds>(), count) }
            .iter()
            .copied()
            .reduce(bounds_union)
    };
    unsafe { *data.cast::<Bounds>() = bounds.unwrap() };
}

#[no_mangle]
pub extern "C" fn center_image_layout_bounds(bounds: &mut Bounds) {
    bounds[0] = center(*bounds, 0);
    bounds[1] = center(*bounds, 1);
}

/// # Safety
/// Data has count writable xy pairs.
#[no_mangle]
pub unsafe extern "C" fn transform_image_layout_points(
    data: *mut Point,
    count: usize,
    px: f64,
    py: f64,
    dx: f64,
    dy: f64,
    sx: f64,
    sy: f64,
    angle: f64,
) {
    let transform = Transform::new([px, py], [dx, dy], [sx, sy], angle);
    for point in unsafe { from_raw_parts_mut(data, count) } {
        *point = transform.apply(*point);
    }
}

#[no_mangle]
pub extern "C" fn transform_image_layout_bounds(
    bounds: &mut Bounds,
    px: f64,
    py: f64,
    dx: f64,
    dy: f64,
    sx: f64,
    sy: f64,
    angle: f64,
) {
    let transform = Transform::new([px, py], [dx, dy], [sx, sy], angle);
    *bounds = transform.bounds(*bounds);
}

#[no_mangle]
pub extern "C" fn map_image_layout_clip(values: &mut [f64; 10]) {
    let clip: Bounds = values[..4].try_into().unwrap();
    let matrix = Affine(values[4..].try_into().unwrap());
    values[..4].copy_from_slice(&clip_bounds(clip, matrix));
}

pub(super) fn clip_bounds(clip: Bounds, matrix: Affine) -> Bounds {
    corners(clip)
        .map(|point| point_bounds(matrix.apply(point)))
        .into_iter()
        .reduce(bounds_union)
        .unwrap()
}

fn arrange_layout(
    offsets: &mut [f64],
    bounds: &[Bounds],
    axis: usize,
    mode: usize,
    reference: Option<Bounds>,
    gap: Option<(f64, GapOrigin)>,
) {
    let count = bounds.len();
    if mode == 3 || mode == 4 {
        let mut indices: Vec<_> = (0..count).collect();
        // Equal centers keep selection order, matching the workbench layer list.
        indices.sort_unstable_by(|&i, &j| {
            let (a, b) = (center(bounds[i], axis), center(bounds[j], axis));
            a.partial_cmp(&b).unwrap().then_with(|| i.cmp(&j))
        });
        let fixed = gap.map(|(value, origin)| {
            let pin = match origin {
                GapOrigin::First => indices[0],
                GapOrigin::Last => indices[count - 1],
                GapOrigin::Layer(index) => index,
            };
            (value, pin)
        });
        super::arrangement::distribute(
            &indices,
            |i| [bounds[i][axis], bounds[i][axis + 2]],
            mode == 4,
            fixed,
            offsets,
        );
    } else {
        let measure = |bounds: Bounds| match mode {
            0 => bounds[axis],
            1 => center(bounds, axis),
            _ => bounds[axis + 2],
        };
        let target = measure(
            reference.unwrap_or_else(|| bounds.iter().copied().reduce(bounds_union).unwrap()),
        );
        for (offset, &bounds) in offsets.iter_mut().zip(bounds) {
            *offset = target - measure(bounds);
        }
    }
}

#[derive(Clone, Copy)]
enum GapOrigin {
    First,
    Last,
    Layer(usize),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum GapAnchor {
    First,
    Last,
    Layer(String),
}

#[derive(Deserialize)]
struct AlignmentItem {
    id: String,
    bounds: Bounds,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum AlignReference {
    Board {
        bounds: Bounds,
    },
    Selection {
        bounds: Bounds,
    },
    Active {
        id: String,
    },
    Gap {
        pixels: f64,
        size: Point,
        frame: Bounds,
        anchor: GapAnchor,
    },
}

#[derive(Deserialize)]
struct Alignment {
    items: Vec<AlignmentItem>,
    action: String,
    reference: Option<AlignReference>,
}

impl Alignment {
    fn plan(self) -> Result<Value, &'static str> {
        let (mode, axes): (&str, &[usize]) = match self.action.as_str() {
            "center" => ("center", &[0, 1]),
            s if s.ends_with('X') => (&s[..s.len() - 1], &[0]),
            s if s.ends_with('Y') => (&s[..s.len() - 1], &[1]),
            _ => return Err("不支持的对齐方式"),
        };
        let mode = match mode {
            "start" => 0,
            "center" => 1,
            "end" => 2,
            "space" => 3,
            "centers" => 4,
            _ => return Err("不支持的对齐方式"),
        };
        let mut gap = None;
        let (reference, together) = match self.reference {
            Some(AlignReference::Gap {
                pixels,
                size,
                frame,
                anchor,
            }) => {
                if mode != 3
                    || self.items.len() < 2
                    || !super::document::valid_document_dimensions(size[0], size[1])
                    || !super::document::valid_document_frame(&frame)
                {
                    return Err("请选择至少两个图层并输入像素间距");
                }
                let origin = match anchor {
                    GapAnchor::First => GapOrigin::First,
                    GapAnchor::Last => GapOrigin::Last,
                    GapAnchor::Layer(id) => GapOrigin::Layer(
                        self.items
                            .iter()
                            .position(|item| item.id == id)
                            .ok_or("间距基准图层不存在")?,
                    ),
                };
                // Canvas crops and image resizing are independent. Convert from
                // output pixels to actual frame extents on the shared edit grid.
                let axis = axes[0];
                let delta = pixels * (frame[axis + 2] / size[axis] / GRID);
                gap = Some((delta, origin));
                (None, false)
            }
            Some(_) if mode >= 3 => return Err("等距分布需要以所选图层为基准"),
            None => (None, false),
            Some(AlignReference::Board { bounds } | AlignReference::Selection { bounds }) => {
                if bounds[2] <= bounds[0] || bounds[3] <= bounds[1] {
                    return Err("请指定有效的对齐范围");
                }
                (Some(bounds), true)
            }
            Some(AlignReference::Active { id }) => {
                let key = self
                    .items
                    .iter()
                    .find(|item| item.id == id)
                    .ok_or("请选择活动图层")?;
                (Some(key.bounds), false)
            }
        };
        if self.items.is_empty() || mode >= 3 && self.items.len() < 3 && gap.is_none() {
            return Ok(json!([]));
        }
        // A board or marquee is a placement target. Preserve the composition
        // as one transform, including each group's child and linked mask.
        let mut bounds: Vec<_> = self.items.iter().map(|item| item.bounds).collect();
        if together {
            let combined = bounds.iter().copied().reduce(bounds_union).unwrap();
            bounds.clear();
            bounds.push(combined);
        }
        let mut offsets = vec![[0.; 2]; bounds.len()];
        let mut deltas = vec![0.; bounds.len()];
        for &axis in axes {
            arrange_layout(&mut deltas, &bounds, axis, mode, reference, gap);
            for (offset, delta) in offsets.iter_mut().zip(&deltas) {
                offset[axis] = *delta;
            }
        }
        let mut transforms = vec![];
        for (i, offset) in offsets.into_iter().enumerate() {
            if offset.iter().any(|n| !n.is_finite() || n.abs() > 8.) {
                return Err("图层移动超出范围，请缩小间距");
            }
            if offset.iter().any(|n| n.abs() > 1e-8) {
                let targets = if together {
                    &self.items[..]
                } else {
                    &self.items[i..=i]
                };
                let ids: Vec<_> = targets.iter().map(|item| &item.id).collect();
                transforms.push(
                    json!({"layerIds":ids, "pivot":[0,0], "offset":offset, "scale":1, "angle":0}),
                );
            }
        }
        Ok(Value::Array(transforms))
    }
}

pub(super) fn alignment(bytes: &[u8]) -> Value {
    match serde_json::from_slice::<Alignment>(bytes)
        .map_err(|_| "图层对齐参数无效")
        .and_then(Alignment::plan)
    {
        Ok(plan) => plan,
        Err(error) => json!({"error": error}),
    }
}

/// # Safety
/// Data contains two writable entries, followed by the moving bounds,
/// limit, count guide coordinates, then nearby_count bounds for the given axis.
#[no_mangle]
pub unsafe extern "C" fn snap_image_layout_axis(
    data: *mut f64,
    count: usize,
    nearby_count: usize,
    axis: usize,
) {
    let bound = unsafe { *data.add(2).cast::<Bounds>() };
    let limit = unsafe { *data.add(6) };
    let guides = unsafe { from_raw_parts(data.add(7), count) };
    let nearby = unsafe { from_raw_parts(data.add(7 + count).cast::<Bounds>(), nearby_count) };
    let [snap, delta] = snap_layout_axis(bound, guides, nearby, axis, limit, [0., 0., 1., 1.]);
    unsafe {
        *data = snap;
        *data.add(1) = delta;
    }
}

fn snap_layout_axis(
    bound: Bounds,
    guides: &[f64],
    nearby: &[Bounds],
    axis: usize,
    limit: f64,
    frame: Bounds,
) -> Point {
    let positions = [bound[axis], bound[axis + 2], center(bound, axis)];
    let mut best = limit;
    let mut snap = f64::NAN;
    for candidate in guides
        .iter()
        .copied()
        .chain([frame[axis], center(frame, axis), frame[axis + 2]])
        .chain(
            nearby
                .iter()
                .flat_map(|&bounds| [bounds[axis], bounds[axis + 2], center(bounds, axis)]),
        )
    {
        for position in positions {
            let distance = candidate - position;
            // Keep the earliest guide on ties, and leave the limit exclusive.
            if distance.abs() < best.abs() {
                best = distance;
                snap = candidate;
            }
        }
    }
    [snap, best]
}

/// Match the two nearest facing edges on either side of the dragged layer.
/// The other axis must cross the moving centre: avoid snapping between rows.
/// One pass, no pairwise searches, even when the document has many layers.
fn equal_spacing(
    bound: Bounds,
    nearby: &[Bounds],
    axis: usize,
    limit: f64,
) -> Option<(f64, Bounds)> {
    let line = center(bound, 1 - axis);
    let (start, end) = (bound[axis], bound[axis + 2]);
    let mut sides = [[None::<Bounds>; 2]; 2];
    for &item in nearby {
        if line < item[1 - axis] || line > item[3 - axis] || item[axis] >= item[axis + 2] {
            continue;
        }
        let side = if item[axis + 2] <= start {
            0
        } else if item[axis] >= end {
            1
        } else {
            continue;
        };
        let distance = |b: Bounds| {
            if side == 0 {
                start - b[axis + 2]
            } else {
                b[axis] - end
            }
        };
        let mut pending = item;
        for slot in &mut sides[side] {
            if slot.is_none_or(|old| distance(pending) < distance(old)) {
                let Some(old) = slot.replace(pending) else {
                    break;
                };
                pending = old;
            }
        }
    }
    let [[left, prev], [right, next]] = sides;
    let mut best = None;
    let mut tolerance = limit;
    let mut offer = |delta: f64, edges: Bounds| {
        if delta.abs() < tolerance
            && edges[1] > edges[0]
            && edges[3] > edges[2]
            && left.is_none_or(|l| l[axis + 2] <= start + delta)
            && right.is_none_or(|r| r[axis] >= end + delta)
        {
            best = Some((delta, edges));
            tolerance = delta.abs();
        }
    };
    if let (Some(l), Some(r)) = (left, right) {
        let delta = (l[axis + 2] + r[axis] - start - end) * 0.5;
        offer(delta, [l[axis + 2], start + delta, end + delta, r[axis]]);
    }
    if let (Some(a), Some(b)) = (prev, left) {
        let target = b[axis + 2] + b[axis] - a[axis + 2];
        offer(target - start, [a[axis + 2], b[axis], b[axis + 2], target]);
    }
    if let (Some(a), Some(b)) = (right, next) {
        let target = a[axis] - b[axis] + a[axis + 2];
        offer(target - end, [target, a[axis], a[axis + 2], b[axis]]);
    }
    best
}

#[repr(C)]
pub struct LayoutGesture {
    offset: Point,
    scale: f64,
    angle: f64,
    pivot: Point,
    start: Point,
    pointer: Point,
    bounds: Bounds,
    tolerance: Point,
    snapped: Point,
    scale_y: f64,
}

/// # Safety
/// The source contains x_count X guides, y_count Y guides, then nearby_count
/// rectangles. Optional spacing holds the document frame and two writable
/// dimension pairs. Neither buffer overlaps the writable gesture or the other.
#[no_mangle]
pub unsafe extern "C" fn update_image_layout_gesture(
    gesture: &mut LayoutGesture,
    mode: usize,
    shift: bool,
    snapping: bool,
    from_center: bool,
    source: *const f64,
    x_count: usize,
    y_count: usize,
    nearby_count: usize,
    spacing: *mut [Bounds; 3],
    pixels_x: f64,
    pixels_y: f64,
) {
    gesture.snapped = [f64::NAN; 2];
    if mode == 0 || mode == 3 {
        let [dx, dy] = std::array::from_fn(|i| gesture.pointer[i] - gesture.start[i]);
        let axis = usize::from(dx.abs() <= dy.abs());
        for (i, delta) in [dx, dy].into_iter().enumerate() {
            if !shift || i == axis {
                gesture.offset[i] += delta;
            }
        }
        if snapping {
            let bounds = Transform::new(
                gesture.pivot,
                gesture.offset,
                [gesture.scale, gesture.scale_y],
                gesture.angle,
            )
            .bounds(gesture.bounds);
            let guides = unsafe { from_raw_parts(source, x_count + y_count) };
            let guides = guides.split_at(x_count);
            let nearby = unsafe {
                from_raw_parts(source.add(x_count + y_count).cast::<Bounds>(), nearby_count)
            };
            let mut spacing = unsafe { spacing.as_mut() };
            let frame = spacing.as_ref().map_or([0., 0., 1., 1.], |data| data[0]);
            for (i, guides) in [guides.0, guides.1].into_iter().enumerate() {
                if shift && i != axis {
                    continue;
                }
                let limit = gesture.tolerance[i];
                let [guide, delta] = snap_layout_axis(bounds, guides, nearby, i, limit, frame);
                if let Some(data) = spacing.as_mut() {
                    if let Some((shift, gaps)) = equal_spacing(bounds, nearby, i, limit) {
                        // Edges and explicit guides win a tie; also mark exact equal gaps.
                        if shift.abs() + 1e-12 < delta.abs() || (shift - delta).abs() < 1e-12 {
                            data[1 + i] = gaps;
                            gesture.offset[i] += shift;
                            gesture.snapped[i] = center(bounds, i) + shift;
                            continue;
                        }
                    }
                }
                if !guide.is_nan() {
                    gesture.snapped[i] = guide;
                    gesture.offset[i] += delta;
                }
            }
        }
        // Snap to whole *output* pixels, even on a half-size preview or
        // resized board. A snapped guide keeps its exact coordinate.
        if mode == 3 {
            for (axis, delta) in gesture.offset.iter_mut().enumerate() {
                if gesture.snapped[axis].is_nan() {
                    let axis_pixels = [pixels_x, pixels_y][axis];
                    let pixels = if axis_pixels.is_finite() && axis_pixels > 0. {
                        axis_pixels
                    } else {
                        GRID
                    };
                    *delta = (*delta * pixels + 0.5).floor() / pixels;
                }
            }
        }
        return;
    }
    let center: Point = std::array::from_fn(|i| gesture.pivot[i] + gesture.offset[i]);
    let [fx, fy] = std::array::from_fn(|i| gesture.start[i] - center[i]);
    let [tx, ty] = std::array::from_fn(|i| gesture.pointer[i] - center[i]);
    if mode == 1 || mode >= 4 {
        // Handles use the rotated box axes. Keep the opposite corner or
        // side fixed unless Alt requests a resize about the center.
        let (s, c) = gesture.angle.to_radians().sin_cos();
        let local = |x: f64, y: f64| [c * x + s * y, c * y - s * x];
        let start = local(fx, fy);
        let end = local(tx, ty);
        let old = [gesture.scale, gesture.scale_y];
        let mut next = old;
        let center_resize = mode == 1 || from_center;
        let mut arm = [0.; 2];
        for i in 0..2 {
            // 4 = corner, 5 = horizontal side, 6 = vertical side.
            if mode == 5 + i || mode == 4 || mode == 1 {
                let half = (gesture.bounds[i + 2] - gesture.bounds[i]) * old[i] * 0.5;
                arm[i] = if mode == 1 {
                    start[i]
                } else {
                    half.copysign(start[i])
                };
            }
        }
        let delta: Point =
            std::array::from_fn(|i| (end[i] - start[i]) * if center_resize { 1. } else { 0.5 });
        if mode == 1 || shift {
            let factor = if mode == 1 {
                tx.hypot(ty) / fx.hypot(fy).max(1e-6)
            } else {
                1. + (arm[0] * delta[0] + arm[1] * delta[1])
                    / (arm[0] * arm[0] + arm[1] * arm[1]).max(1e-16)
            };
            let factor = factor.clamp(0.05 / old[0].min(old[1]), 8. / old[0].max(old[1]));
            next = old.map(|v| (v * factor).clamp(0.05, 8.));
        } else {
            for i in 0..2 {
                if arm[i].abs() > 1e-10 {
                    next[i] = (old[i] * (1. + delta[i] / arm[i])).clamp(0.05, 8.);
                }
            }
        }
        if !center_resize {
            let [x, y] = std::array::from_fn(|i| arm[i] * (next[i] / old[i] - 1.));
            gesture.offset[0] += c * x - s * y;
            gesture.offset[1] += s * x + c * y;
        }
        [gesture.scale, gesture.scale_y] = next;
    } else {
        let mut angle = gesture.angle + (ty.atan2(tx) - fy.atan2(fx)) * 180.0 / PI;
        if shift {
            angle = ((angle / 15.0) + 0.5).floor() * 15.0;
        }
        gesture.angle = ((angle + 180.0) % 360.0 + 360.0) % 360.0 - 180.0;
    }
}

#[no_mangle]
pub extern "C" fn image_layout_nudge(out: &mut Point, axis: usize, sign: f64, shift: bool) {
    *out = [0.0; 2];
    out[axis] = sign * (if shift { 10.0 } else { 1.0 }) / GRID;
}

#[no_mangle]
pub extern "C" fn image_layout_guide(value: f64) -> f64 {
    (value.clamp(0.0, 1.0) * GRID).round() / GRID
}
