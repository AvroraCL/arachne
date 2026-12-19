//! Map screen coordinates to perspective-correct, replayable edge fractions.
//! Ray casting chooses the visible polygon; this module never cuts a back face.
use serde::Deserialize;
use serde_json::{json, Value};

type Pixel = [f64; 2];
type Projected = [f64; 3]; // viewport x, y and clip-space w
#[derive(Deserialize)]
struct Request {
    edges: Vec<(u32, u32, Projected, Projected)>,
    cursor: Pixel,
    start: Option<Pixel>,
    #[serde(default)]
    midpoint: bool,
}

fn minus(a: Pixel, b: Pixel) -> Pixel {
    [a[0] - b[0], a[1] - b[1]]
}
fn dot(a: Pixel, b: Pixel) -> f64 {
    a[0] * b[0] + a[1] * b[1]
}
fn cross(a: Pixel, b: Pixel) -> f64 {
    a[0] * b[1] - a[1] * b[0]
}

fn calculate(req: Request) -> Value {
    let mut hits = Vec::new();
    for (a, b, [x, y, w], [u, v, z]) in req.edges {
        if w <= 0. || z <= 0. || a == b {
            continue;
        }
        let ab = [u - x, v - y];
        let len = dot(ab, ab);
        if len < 1e-10 {
            continue;
        }
        let (mut t, along) = if let Some(start) = req.start {
            let direction = minus(req.cursor, start);
            let det = cross(direction, ab);
            if det.abs() < 1e-9 {
                continue;
            }
            let offset = minus([x, y], start);
            let s = cross(offset, ab) / det;
            let t = cross(offset, direction) / det;
            if !(-1e-6..=1.000001).contains(&t) || !(-1e-6..=1.000001).contains(&s) {
                continue;
            }
            (t.clamp(0., 1.), s.clamp(0., 1.))
        } else {
            let t = (dot(minus(req.cursor, [x, y]), ab) / len).clamp(0., 1.);
            let d = minus(req.cursor, [x + t * ab[0], y + t * ab[1]]);
            (t, dot(d, d))
        };
        let threshold = if req.start.is_some() {
            1e-6
        } else {
            (7. / len.sqrt()).min(0.18)
        };
        t = if req.midpoint && req.start.is_none() {
            z / (w + z)
        } else if t <= threshold {
            0.
        } else if t >= 1. - threshold {
            1.
        } else {
            t
        };
        let fraction = t * w / ((1. - t) * z + t * w);
        let pos = [x + t * ab[0], y + t * ab[1]];
        hits.push((
            along,
            json!({"point":pos,"anchor":[a,b,fraction],"at":along}),
        ));
    }
    hits.sort_by(|a, b| a.0.total_cmp(&b.0));
    if req.start.is_some() {
        hits.dedup_by(|a, b| (a.0 - b.0).abs() < 1e-6);
    } else {
        hits.truncate(1);
    }
    Value::Array(hits.into_iter().map(|(_, v)| v).collect())
}
pub(super) fn process(bytes: &[u8]) -> Value {
    serde_json::from_slice(bytes)
        .map(calculate)
        .unwrap_or_else(|_| json!({"error":"切刀投影数据无效"}))
}

// Reuse the same perspective-correct intersection rules in through mode.
// One batch contains only the polygons of one visible material slot.
#[derive(Deserialize)]
struct Batch {
    points: Vec<Projected>,
    faces: Vec<(usize, Vec<u32>)>,
    start: Pixel,
    cursor: Pixel,
}
pub(super) fn through(bytes: &[u8]) -> Value {
    let Ok(req) = serde_json::from_slice::<Batch>(bytes) else {
        return json!({"error":"穿透投影数据无效"});
    };
    let mut cuts = Vec::new();
    for (row, ids) in req.faces {
        if ids.len() % 2 != 0 || ids.iter().any(|&v| v as usize >= req.points.len()) {
            return json!({"error":"切割面索引无效"});
        }
        let mut area = 0.;
        let mut edges = Vec::with_capacity(ids.len() / 2);
        for pair in ids.chunks_exact(2) {
            let (a, b) = (pair[0], pair[1]);
            let (u, v) = (req.points[a as usize], req.points[b as usize]);
            area += u[0] * v[1] - v[0] * u[1];
            edges.push((a, b, u, v));
        }
        if area.abs() < 1e-8 || edges.iter().any(|e| e.2[2] <= 0.) {
            continue;
        }
        let hits = calculate(Request {
            edges: edges.clone(),
            cursor: req.cursor,
            start: Some(req.start),
            midpoint: false,
        });
        let Some(list) = hits.as_array() else {
            continue;
        };
        if list.len() < 2 || list.len() % 2 != 0 {
            continue;
        }
        for pair in list.chunks_exact(2) {
            let anchor = |v: &Value| {
                let t = v["anchor"][2].as_f64()?;
                if t == 0. {
                    v["anchor"][0].as_u64()
                } else if t == 1. {
                    v["anchor"][1].as_u64()
                } else {
                    None
                }
            };
            if let (Some(i), Some(j)) = (anchor(&pair[0]), anchor(&pair[1])) {
                if edges
                    .iter()
                    .any(|&(a, b, _, _)| key(a, b) == key(i as u32, j as u32))
                {
                    continue;
                }
            }
            cuts.push(json!([row, pair[0]["anchor"], pair[1]["anchor"]]));
        }
    }
    Value::Array(cuts)
}
fn key(a: u32, b: u32) -> (u32, u32) {
    (a.min(b), a.max(b))
}
