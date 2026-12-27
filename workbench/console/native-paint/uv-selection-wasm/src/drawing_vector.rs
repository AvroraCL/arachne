//! Convert SVG curve segments in source units to editable drawing geometry.
//! The XML tree stays in the browser. No SVG markup is stored or executed.
use super::pen_path::{Anchor, PenPath, MAX_PATH_ANCHORS};
use super::{FillRule, FloatOverlay, OverlayRule, Point};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

mod import;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
enum Request {
    Viewport {
        size: Point,
        view: [f64; 4],
        aspect: Option<String>,
        output: Point,
        frame: [f64; 4],
        position: Option<Point>,
    },
    StrokeAxes {
        matrix: [f64; 4],
        axes: Point,
        thickness: f64,
        angle: Option<f64>,
    },
    Anchor {
        mutator: String,
        node: Anchor,
        point: Point,
        down: Option<Point>,
        #[serde(default)]
        snap: bool,
        #[serde(default)]
        independent: bool,
    },
    Project {
        paths: Vec<PenPath>,
        size: Point,
        angle: f64,
    },
    Convert {
        segments: Vec<Vec<Point>>,
        closed: bool,
        offset: Point,
        scale: f64,
    },
    Import {
        existing: Vec<String>,
        layers: Vec<import::Layer>,
        masks: Vec<String>,
    },
    Clip { shapes: Vec<ClipShape> },
    Decompose {
        paths: Vec<PenPath>,
        evenodd: bool,
    },
    Combine {
        paths: [PenPath; 2],
        #[serde(default)]
        contours: [Vec<PenPath>; 2],
        #[serde(default)]
        cutouts: [Vec<Vec<Point>>; 2],
        rule: Rule,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum Rule {
    Union,
    Difference,
    Intersect,
    Xor,
}

// Keep the temporary geometry uniformly scaled in a square, including for
// slice. Only after topology is established do we apply the document axes.
fn viewport(
    [width, height]: Point,
    [x, y, w, h]: [f64; 4],
    aspect: &str,
    [out_w, out_h]: Point,
    [left, top, fw, fh]: [f64; 4],
    position: Option<Point>,
) -> Result<Value, &'static str> {
    if [width, height, w, h, out_w, out_h, fw, fh].iter().any(|n| *n <= 0.) {
        return Err("SVG 视框尺寸无效");
    }
    let mut parts = aspect.split_ascii_whitespace();
    let align = parts.next().unwrap_or("xMidYMid");
    let fit = (out_w / width).min(out_h / height).min(1.);
    let (rx, ry) = (width / w, height / h);
    let mode = parts.next().unwrap_or("meet");
    let ratio = match mode {
        "meet" => rx.min(ry),
        "slice" => rx.max(ry),
        _ => return Err("SVG 视框缩放方式无效"),
    };
    if parts.next().is_some() {
        return Err("SVG 视框对齐方式无效");
    }
    let align_axis = |value| match value {
        "Min" => Ok(-0.5),
        "Mid" => Ok(0.),
        "Max" => Ok(0.5),
        _ => Err("SVG 视框对齐方式无效"),
    };
    let (tx, ty, ax, ay) = if align == "none" {
        (rx, ry, 0., 0.)
    } else {
        let (a, b) = align.strip_prefix('x').and_then(|s| s.split_once('Y')).ok_or("SVG 视框对齐方式无效")?;
        (ratio, ratio, align_axis(a)?, align_axis(b)?)
    };
    let grid = super::document_dimensions::GRID;
    let [px, py] = position.unwrap_or([(left + fw * 0.5) / grid, (top + fh * 0.5) / grid]);
    let (dx, dy) = (fw / out_w, fh / out_h);
    let cx = px + (width - w * tx) * ax * fit * dx / grid;
    let cy = py + (height - h * ty) * ay * fit * dy / grid;
    let unit = (fit * (w * tx).max(h * ty) / grid).max(1.);
    let zoom = fit * tx.min(ty) / unit;
    let sx = dx * tx * fit / zoom;
    let sy = dy * ty * fit / zoom;
    let scale = zoom / grid;
    let offset = [0.5 - (x + w * 0.5) * scale, 0.5 - (y + h * 0.5) * scale];
    if zoom <= 0. || [cx, cy, sx, sy, zoom, offset[0], offset[1]].iter().any(|n| !n.is_finite()) {
        return Err("SVG 视框超出可编辑范围");
    }
    Ok(json!({ "zoom":zoom, "scale":scale, "offset":offset, "sx":sx, "sy":sy, "cx":cx, "cy":cy }))
}

// A round stroke becomes an ellipse under a general affine transform.
// The eigenvectors of M Mᵀ give the two placement axes. The residual
// orthogonal transform belongs to the editable Bézier nodes.
fn stroke_axes(
    [a, b, c, d]: [f64; 4],
    [sx, sy]: Point,
    thickness: f64,
    angle: Option<f64>,
) -> Result<Value, &'static str> {
    let (a, b, c, d) = (a * sx, b * sy, c * sx, d * sy);
    let determinant = (a * d - b * c).abs();
    let (xx, yy, xy) = (a * a + c * c, b * b + d * d, a * b + c * d);
    let length = ((xx + yy + (xx - yy).hypot(2. * xy)) / 2.).sqrt();
    let root = determinant.sqrt();
    let rotation = if (xx - yy).abs() + xy.abs() < 1e-10 * determinant {
        0.
    } else {
        0.5 * (2. * xy).atan2(xx - yy)
    };
    let factor = length / root;
    if !factor.is_finite() || factor > 8. || thickness <= 0. {
        return Err("SVG 描边变换超出范围，请先将描边转为轮廓");
    }
    let width = (thickness * root).round().clamp(1., 512.);
    let unit = thickness * root / width / super::document_dimensions::GRID;
    let gradient = angle.map(|angle| {
        let (y, x) = angle.to_radians().sin_cos();
        let (x, y) = (x / sx, y / sy);
        let (sin, cos) = rotation.sin_cos();
        ((y * cos - x * sin) / factor).atan2((x * cos + y * sin) * factor).to_degrees()
    });
    Ok(json!({ "rotation":rotation.to_degrees(), "stretch":[factor,1./factor],
        "scale":unit, "strokeWidth":width, "angle":gradient }))
}

fn anchor(point: Point) -> Anchor {
    Anchor {
        point,
        incoming: None,
        outgoing: None,
    }
}

const INVALID: &str = "SVG 路径数据无效";
const COMPLEX: &str = "路径超过 256 个节点，请先简化轮廓";

fn convert(
    segments: Vec<Vec<Point>>,
    closed: bool,
    offset: Point,
    scale: f64,
    limit: usize,
) -> Result<PenPath, &'static str> {
    if segments.len() > limit {
        return Err(COMPLEX);
    }
    if scale <= 0. {
        return Err(INVALID);
    }
    let map = |p: Point| [p[0] * scale + offset[0], p[1] * scale + offset[1]];
    let delta = |p: Point, q: Point, k: f64| [(p[0] - q[0]) * k * scale, (p[1] - q[1]) * k * scale];
    let first = *segments.first().and_then(|v| v.first()).ok_or(INVALID)?;
    let mut anchors = vec![anchor(map(first))];
    for segment in segments {
        let (&a, &b) = segment.first().zip(segment.last()).ok_or(INVALID)?;
        let prev = anchors.last_mut().ok_or(INVALID)?;
        if (prev.point[0] - map(a)[0]).hypot(prev.point[1] - map(a)[1]) > 1e-8 {
            return Err(INVALID);
        }
        let mut next = anchor(map(b));
        match segment.as_slice() {
            [_, _] if a == b => continue,
            [_, _] => {}
            [_, q, _] => {
                prev.outgoing = Some(delta(*q, a, 2. / 3.));
                next.incoming = Some(delta(*q, b, 2. / 3.));
            }
            [_, p, q, _] => {
                prev.outgoing = Some(delta(*p, a, 1.));
                next.incoming = Some(delta(*q, b, 1.));
            }
            _ => return Err(INVALID),
        }
        anchors.push(next);
    }
    if closed && anchors.len() > 2 {
        let a = anchors[0].point;
        let b = anchors.last().ok_or(INVALID)?.point;
        if (a[0] - b[0]).hypot(a[1] - b[1]) < 1e-9 {
            anchors[0].incoming = anchors.pop().and_then(|p| p.incoming);
        }
    }
    if anchors.len() > limit {
        return Err(COMPLEX);
    }
    if anchors.len() < 2
        || anchors
            .iter()
            .flat_map(|a| a.controls())
            .flatten()
            .any(|v| !v.is_finite() || v.abs() > 8.)
    {
        return Err(INVALID);
    }
    Ok(PenPath { closed, anchors })
}

fn outline(path: &PenPath) -> Result<Vec<Point>, &'static str> {
    if !path.closed || !path.valid() {
        return Err("请选中两条在画布内的闭合路径");
    }
    flatten_ring(path)
}

fn flatten_ring(path: &PenPath) -> Result<Vec<Point>, &'static str> {
    let anchors: Vec<_> = path.anchors.iter().map(Anchor::controls).collect();
    let mut ring = Vec::new();
    super::pen_geometry::flatten(&anchors, true, |p| {
        if ring.len() <= 8192 {
            ring.push(p)
        }
    });
    if ring.len() > 8192 {
        return Err(COMPLEX);
    }
    if ring.first() == ring.last() {
        ring.pop();
    }
    if ring.len() < 3 {
        return Err("路径没有可计算的面积");
    }
    Ok(ring)
}

#[derive(Deserialize)]
struct ClipShape {
    // A clip element can contain multiple subpaths with a shared fill rule.
    paths: Vec<Vec<Vec<Point>>>,
    evenodd: bool,
}

// SVG first fills each child independently, then unions the resulting
// silhouettes. A single even-odd overlay would incorrectly cut out overlaps.
// Keep original ink and Bézier handles on the children of a masked group.
fn clip_shapes(shapes: Vec<ClipShape>) -> Result<Option<super::Selection>, &'static str> {
    const LIMIT: &str = "SVG 裁剪路径过于复杂，请先简化轮廓";
    if shapes.len() > super::MAX_RINGS
        || shapes.iter().map(|s| s.paths.len()).sum::<usize>() > super::MAX_RINGS
        || shapes.iter().flat_map(|s| &s.paths).map(Vec::len).sum::<usize>() > super::MAX_POINTS
    {
        return Err(LIMIT);
    }
    let mut count = 0;
    let mut outlines = Vec::new();
    let mut points = 0;
    for shape in shapes {
        let mut rings = Vec::new();
        for segments in shape.paths {
            let path = convert(segments, true, [0., 0.], 1., super::MAX_POINTS)?;
            let ring = flatten_ring(&path)?;
            count += ring.len();
            if count > 8192 {
                return Err(LIMIT);
            }
            rings.push(ring);
        }
        if !rings.is_empty() {
            let mut overlay = FloatOverlay::<Point, i64>::from_subj(&rings);
            let rule = if shape.evenodd { FillRule::EvenOdd } else { FillRule::NonZero };
            let result = overlay.overlay(OverlayRule::Subject, rule);
            points += result.iter().flatten().map(Vec::len).sum::<usize>();
            if points > 8192 {
                return Err(LIMIT);
            }
            outlines.extend(result);
        }
    }
    if outlines.is_empty() {
        return Ok(None);
    }
    let grid = vec![vec![super::rectangle([0., 0., 1., 1.])]];
    super::clip(&outlines, &grid, OverlayRule::Intersect, None, super::ClipMode::Region)
}

#[derive(Serialize)]
struct Region {
    path: PenPath,
    holes: Vec<PenPath>,
}

// Overlay may reverse or rotate rings. Reuse unchanged contours, so ordinary
// disjoint Bézier curves and the outline of a ring retain their control points.
fn same_ring(a: &[Point], b: &[Point]) -> bool {
    let near = |p: Point, q: Point| (p[0] - q[0]).abs().max((p[1] - q[1]).abs()) < 1e-10;
    if a.len() != b.len() || a.len() < 3 {
        return false;
    }
    let Some(start) = b.iter().position(|&p| near(a[0], p)) else {
        return false;
    };
    [1, b.len() - 1].into_iter().any(|step| {
        a.iter()
            .enumerate()
            .all(|(i, &p)| near(p, b[(start + step * i) % b.len()]))
    })
}

fn editable(
    regions: super::Regions,
    originals: &[(PenPath, Vec<Point>)],
) -> Result<Vec<Region>, &'static str> {
    if regions.is_empty() {
        return Err("布尔结果为空，已保留原图层");
    }
    regions
        .into_iter()
        .map(|mut region| {
            if region.is_empty() {
                return Err(INVALID);
            }
            let restore = |ring: Vec<Point>| -> Result<PenPath, &'static str> {
                if let Some((source, _)) = originals
                    .iter()
                    .find(|(_, points)| same_ring(&ring, points))
                {
                    return Ok(source.clone());
                }
                if ring.len() > MAX_PATH_ANCHORS {
                    return Err(COMPLEX);
                }
                Ok(PenPath {
                    closed: true,
                    anchors: ring.into_iter().map(anchor).collect(),
                })
            };
            let path = restore(region.remove(0))?;
            let holes = region
                .into_iter()
                .map(restore)
                .collect::<Result<Vec<_>, _>>()?;
            if !super::pen_path::valid_contours(&holes) {
                return Err("内轮廓过于复杂，请先简化轮廓");
            }
            Ok(Region { path, holes })
        })
        .collect()
}

fn decompose(paths: Vec<PenPath>, evenodd: bool) -> Result<Vec<Region>, &'static str> {
    if paths.is_empty() || paths.len() > super::MAX_RINGS {
        return Err("复合路径最多包含 64 个轮廓，请先拆分");
    }
    let mut contours = Vec::with_capacity(paths.len());
    let mut count = 0;
    for path in paths {
        let ring = outline(&path)?;
        count += ring.len();
        if count > 8192 {
            return Err("复合路径过于复杂，请先简化轮廓");
        }
        contours.push((path, ring));
    }
    let rings = contours
        .iter()
        .map(|(_, pts)| pts.clone())
        .collect::<Vec<_>>();
    let mut overlay = FloatOverlay::<Point, i64>::from_subj(&rings);
    let rule = if evenodd {
        FillRule::EvenOdd
    } else {
        FillRule::NonZero
    };
    let regions = overlay.overlay(OverlayRule::Subject, rule);
    if regions.is_empty() {
        return Err("SVG 复合路径没有填充面积");
    }
    editable(regions, &contours)
}

fn combine(
    paths: [PenPath; 2],
    contours: [Vec<PenPath>; 2],
    cutouts: [Vec<Vec<Point>>; 2],
    rule: Rule,
) -> Result<Vec<Region>, &'static str> {
    let mut originals = Vec::new();
    let mut operands = Vec::new();
    for ((path, holes), mask) in paths.into_iter().zip(contours).zip(cutouts) {
        if !super::pen_path::valid_contours(&holes)
            || mask.len() > super::MAX_RINGS
            || mask.iter().map(Vec::len).sum::<usize>() > super::MAX_POINTS
            || mask
                .iter()
                .any(|ring| ring.len() < 3 || ring.iter().flatten().any(|v| v.abs() > 8.))
        {
            return Err(INVALID);
        }
        let mut rings = Vec::new();
        let mut count = 0;
        for p in std::iter::once(path).chain(holes) {
            let ring = outline(&p)?;
            count += ring.len();
            if count > 8192 {
                return Err(COMPLEX);
            }
            originals.push((p, ring.clone()));
            rings.push(ring);
        }
        // Old SVG imports represented interior cutouts with an opaque base
        // and a single black vector mask. Clip, never toggle outside the path.
        if !mask.is_empty() {
            let mut clip = FloatOverlay::<Point, i64>::from_subj_and_clip(&rings, &mask);
            rings = clip
                .overlay(OverlayRule::Difference, FillRule::EvenOdd)
                .into_iter()
                .flatten()
                .collect();
            if rings.is_empty() {
                return Err("蒙版已隐藏整个轮廓");
            }
        }
        operands.push(rings);
    }
    let mut overlay = FloatOverlay::<Point, i64>::from_subj_and_clip(&operands[0], &operands[1]);
    let op = match rule {
        Rule::Union => OverlayRule::Union,
        Rule::Difference => OverlayRule::Difference,
        Rule::Intersect => OverlayRule::Intersect,
        Rule::Xor => OverlayRule::Xor,
    };
    let regions = overlay.overlay(op, FillRule::EvenOdd);
    editable(regions, &originals)
}

pub(super) fn plan(bytes: &[u8]) -> Result<Value, &'static str> {
    match serde_json::from_slice(bytes).map_err(|_| INVALID)? {
        Request::Viewport { size, view, aspect, output, frame, position } =>
            viewport(size, view, aspect.as_deref().unwrap_or_default(), output, frame, position),
        Request::StrokeAxes { matrix, axes, thickness, angle } =>
            stroke_axes(matrix, axes, thickness, angle),
        Request::Anchor {
            mutator,
            mut node,
            point,
            down,
            snap,
            independent,
        } => {
            use super::pen_gesture::AnchorDrag;
            let drag = match mutator.as_str() {
                "move" => AnchorDrag::Point,
                "incoming" => AnchorDrag::Incoming,
                "outgoing" => AnchorDrag::Outgoing,
                _ => return Err(INVALID),
            };
            let origin = node.point;
            drag.apply(
                &mut node,
                point,
                down.unwrap_or(origin),
                origin,
                snap,
                independent,
            );
            Ok(json!(node))
        }
        // Use the same flattened curve extrema as PathPaint when exporting a gradient.
        Request::Project { paths, size, angle } => {
            if paths.is_empty() || paths.iter().any(|p| !p.valid())
                || (paths.len() > 65 && !super::pen_path::valid_shape_contours(&paths[0], &paths[1..], false))
            {
                return Err(INVALID);
            }
            let (y, x) = angle.to_radians().sin_cos();
            let (mut lo, mut hi) = (f64::INFINITY, f64::NEG_INFINITY);
            for path in paths {
                let anchors: Vec<_> = path.anchors.iter().map(Anchor::controls).collect();
                super::pen_geometry::flatten(&anchors, path.closed, |[u, v]| {
                    let projection = x * u * size[0] + y * v * size[1];
                    lo = lo.min(projection);
                    hi = hi.max(projection);
                });
            }
            Ok(json!([[lo * x, lo * y], [hi * x, hi * y]]))
        }
        Request::Convert {
            segments,
            closed,
            offset,
            scale,
        } => Ok(json!(convert(segments, closed, offset, scale, MAX_PATH_ANCHORS)?)),
        Request::Import { existing, layers, masks } => import::plan(existing, layers, masks),
        Request::Clip { shapes } => Ok(json!(clip_shapes(shapes)?)),
        Request::Decompose { paths, evenodd } => Ok(json!(decompose(paths, evenodd)?)),
        Request::Combine {
            paths,
            contours,
            cutouts,
            rule,
        } => Ok(json!(combine(paths, contours, cutouts, rule)?)),
    }
}
