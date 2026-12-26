//! Convert SVG curve segments in source units to editable drawing geometry.
//! The XML tree stays in the browser. No SVG markup is stored or executed.
use super::pen_path::{Anchor, PenPath, MAX_PATH_ANCHORS};
use super::{FillRule, FloatOverlay, OverlayRule, Point};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
enum Request {
    Convert {
        segments: Vec<Vec<Point>>,
        closed: bool,
        offset: Point,
        scale: f64,
    },
    Decompose {
        paths: Vec<PenPath>,
        evenodd: bool,
    },
    Combine {
        paths: [PenPath; 2],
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
) -> Result<PenPath, &'static str> {
    if segments.len() > MAX_PATH_ANCHORS {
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
    if anchors.len() > MAX_PATH_ANCHORS {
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

#[derive(Serialize)]
struct Region {
    path: PenPath,
    holes: Vec<Vec<Point>>,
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
            let outer = region.remove(0);
            if region.len() > super::MAX_RINGS
                || region.iter().map(Vec::len).sum::<usize>() > super::MAX_POINTS
            {
                return Err("内孔蒙版过于复杂，请先简化轮廓");
            }
            let path = if let Some((source, _)) = originals
                .iter()
                .find(|(_, points)| same_ring(&outer, points))
            {
                source.clone()
            } else {
                if outer.len() > MAX_PATH_ANCHORS {
                    return Err(COMPLEX);
                }
                PenPath {
                    closed: true,
                    anchors: outer.into_iter().map(anchor).collect(),
                }
            };
            Ok(Region {
                path,
                holes: region,
            })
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

fn combine([bottom, top]: [PenPath; 2], rule: Rule) -> Result<Vec<Region>, &'static str> {
    let mut overlay =
        FloatOverlay::<Point, i64>::from_subj_and_clip(&outline(&bottom)?, &outline(&top)?);
    let op = match rule {
        Rule::Union => OverlayRule::Union,
        Rule::Difference => OverlayRule::Difference,
        Rule::Intersect => OverlayRule::Intersect,
        Rule::Xor => OverlayRule::Xor,
    };
    let regions = overlay.overlay(op, FillRule::EvenOdd);
    editable(regions, &[])
}

pub(super) fn plan(bytes: &[u8]) -> Result<Value, &'static str> {
    match serde_json::from_slice(bytes).map_err(|_| INVALID)? {
        Request::Convert {
            segments,
            closed,
            offset,
            scale,
        } => Ok(json!(convert(segments, closed, offset, scale)?)),
        Request::Decompose { paths, evenodd } => Ok(json!(decompose(paths, evenodd)?)),
        Request::Combine { paths, rule } => Ok(json!(combine(paths, rule)?)),
    }
}
