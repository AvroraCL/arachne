//! Return only split triangles, as rings of barycentric coordinates. All
//! per-corner data stays with the original triangle in the workbench.
use i_overlay::{
    core::{fill_rule::FillRule, overlay_rule::OverlayRule},
    float::overlay::FloatOverlay,
};
use serde::Deserialize;
use std::io;

type P = [f64; 2];
type Tri = [P; 3];
type Rings = Vec<Vec<P>>;
type Shapes = Vec<Rings>;
#[derive(Deserialize)]
struct Input {
    triangles: Vec<Tri>,
    outline: Option<Vec<Tri>>,
    plane: Option<Vec<[f64; 3]>>,
}

fn sub(a: P, b: P) -> P {
    [a[0] - b[0], a[1] - b[1]]
}
fn cross(a: P, b: P) -> f64 {
    a[0] * b[1] - a[1] * b[0]
}
fn area([a, b, c]: Tri) -> f64 {
    cross(sub(b, a), sub(c, a))
}
const UNIT: Tri = [[0., 0.], [1., 0.], [0., 1.]];

// Clip a convex polygon on one side of the zero contour.
fn clip(poly: &[P], w: [f64; 3], side: f64) -> Vec<P> {
    let distance = |p: P| side * (w[0] * (1. - p[0] - p[1]) + w[1] * p[0] + w[2] * p[1]);
    let mut out = Vec::new();
    for (i, &a) in poly.iter().enumerate() {
        let b = poly[(i + 1) % poly.len()];
        let (u, v) = (distance(a), distance(b));
        if u >= -1e-12 {
            out.push(a)
        }
        if (u > 1e-12 && v < -1e-12) || (u < -1e-12 && v > 1e-12) {
            out.push(std::array::from_fn(|k| a[k] + (b[k] - a[k]) * u / (u - v)));
        }
    }
    out
}
fn split(polys: &mut Shapes, w: [f64; 3]) {
    let scale = w.into_iter().map(f64::abs).fold(0., f64::max);
    if scale == 0. {
        return;
    }
    let w = w.map(|v| v / scale);
    for i in 0..polys.len() {
        let a = clip(&polys[i][0], w, 1.);
        let b = clip(&polys[i][0], w, -1.);
        if a.len() >= 3 && b.len() >= 3 {
            polys[i][0] = a;
            polys.push(vec![b]);
        }
    }
}
fn project(tri: Tri, outline: &Shapes) -> Shapes {
    let [a, b, c] = tri;
    let d = area(tri);
    if d.abs() < 1e-16 {
        // A wall parallel to the projection ray has a line for its footprint.
        // Each outline crossing still needs the same split as its neighbour.
        let mut pieces = vec![vec![UNIT.to_vec()]];
        let end = if sub(b, a).map(f64::abs).iter().sum::<f64>()
            > sub(c, a).map(f64::abs).iter().sum::<f64>()
        {
            b
        } else {
            c
        };
        for ring in outline.iter().flatten() {
            for (j, &p) in ring.iter().enumerate() {
                let q = ring[(j + 1) % ring.len()];
                if cross(sub(end, a), sub(p, a)) * cross(sub(end, a), sub(q, a)) <= 0. {
                    let w = tri.map(|x| cross(sub(q, p), sub(x, p)));
                    if w.iter().any(|&v| v > 1e-14) && w.iter().any(|&v| v < -1e-14) {
                        split(&mut pieces, w)
                    }
                }
            }
        }
        return pieces;
    }
    let subject = vec![vec![tri.to_vec()]];
    let mut graph = FloatOverlay::<P, i64>::from_subj_and_clip(&subject, outline);
    let mut inside = graph.overlay(OverlayRule::Intersect, FillRule::NonZero);
    if inside.is_empty() {
        return vec![];
    }
    let mut other = FloatOverlay::<P, i64>::from_subj_and_clip(&subject, outline);
    let outside = other.overlay(OverlayRule::Difference, FillRule::NonZero);
    if outside.is_empty() {
        return vec![];
    }
    inside.extend(outside);
    for p in inside.iter_mut().flatten().flatten() {
        *p = [
            cross(sub(*p, a), sub(c, a)) / d,
            cross(sub(b, a), sub(*p, a)) / d,
        ];
    }
    inside
}
pub fn run() -> Result<(), Box<dyn std::error::Error>> {
    let Input {
        triangles,
        outline,
        plane,
    } = serde_json::from_reader(io::stdin().lock())?;
    let limit = arachne_paint::capacity::current(2);
    if triangles.len() > limit * 2 || plane.as_ref().is_some_and(|p| p.len() != triangles.len()) {
        return Err("剖切输入超出预算".into());
    }
    let shapes = if let Some(input) = outline {
        let paths: Rings = input
            .into_iter()
            .filter(|&t| area(t).abs() > 1e-16)
            .map(|mut t| {
                if area(t) < 0. {
                    t.reverse()
                }
                t.to_vec()
            })
            .collect();
        let empty: Rings = vec![];
        let mut overlay = FloatOverlay::<P, i64>::from_subj_and_clip(&paths, &empty);
        let shapes = overlay.overlay(OverlayRule::Union, FillRule::NonZero);
        if shapes.is_empty() {
            return Err("投影轮廓为空，请换一个方向".into());
        }
        shapes
    } else {
        vec![]
    };
    let mut rows = Vec::new();
    let mut size = 0;
    for (i, t) in triangles.into_iter().enumerate() {
        let result = if let Some(w) = &plane {
            if !w[i].iter().any(|&v| v > 1e-12) || !w[i].iter().any(|&v| v < -1e-12) {
                continue;
            }
            let mut pieces = vec![vec![UNIT.to_vec()]];
            split(&mut pieces, w[i]);
            pieces
        } else {
            project(t, &shapes)
        };
        if result.len() > 1 {
            size += result.iter().flatten().map(Vec::len).sum::<usize>();
            if size > limit * 12 {
                return Err("切割结果超出面数预算".into());
            }
            rows.push((i, result));
        }
    }
    serde_json::to_writer(io::stdout().lock(), &rows)?;
    Ok(())
}
