//! Closest four finite segments. Bounding boxes include both endpoints:
//! a long bone may be nearest even when its midpoint is far away.
use super::{dot, mul, point, sub, Point};

struct Segment {
    id: usize,
    a: Point,
    b: Point,
    ab: Point,
    length2: f64,
}
type Best = [(f64, usize); 4];
struct Node {
    lo: Point,
    hi: Point,
    children: Option<Box<[Node; 2]>>,
    start: usize,
    end: usize,
}
impl Node {
    fn build(segments: &[Segment], start: usize) -> Self {
        let mut lo = [f64::INFINITY; 3];
        let mut hi = [f64::NEG_INFINITY; 3];
        for s in segments.iter() {
            for j in 0..3 {
                lo[j] = lo[j].min(s.a[j]).min(s.b[j]);
                hi[j] = hi[j].max(s.a[j]).max(s.b[j]);
            }
        }
        let children = if segments.len() > 8 {
            // Strict swaps make ties depend on traversal order, including
            // earlier displacements. Only prune contiguous source ranges.
            let middle = segments.len() / 2;
            let (a, b) = segments.split_at(middle);
            Some(Box::new([
                Self::build(a, start),
                Self::build(b, start + middle),
            ]))
        } else {
            None
        };
        Self {
            lo,
            hi,
            start,
            end: start + segments.len(),
            children,
        }
    }
    fn bound(&self, p: Point) -> f64 {
        let delta = std::array::from_fn(|j| (self.lo[j] - p[j]).max(p[j] - self.hi[j]).max(0.));
        dot(delta, delta)
    }
    fn visit(&self, p: Point, segments: &[Segment], best: &mut Best) {
        if let Some(children) = &self.children {
            for child in children.iter() {
                let d = child.bound(p);
                let max = best[3].0;
                if d <= max * max * (1. + 1e-12) + 1e-24 {
                    child.visit(p, segments, best);
                }
            }
        } else {
            for s in &segments[self.start..self.end] {
                let ap = sub(p, s.a);
                let d = sub(ap, mul(s.ab, (dot(ap, s.ab) / s.length2).clamp(0., 1.)));
                let mut pair = (dot(d, d).sqrt(), s.id);
                if pair.0 >= best[3].0 {
                    continue;
                }
                for slot in best.iter_mut() {
                    if pair.0 < slot.0 {
                        std::mem::swap(slot, &mut pair);
                    }
                }
            }
        }
    }
}

pub(super) fn weights(points: &[Point], bones: &[[f64; 6]], out: &mut [f64], radius: f64) {
    let segments: Vec<_> = bones
        .iter()
        .enumerate()
        .map(|(id, bone)| {
            let a = point(bone);
            let b = point(&bone[3..]);
            let ab = sub(b, a);
            Segment {
                id,
                a,
                b,
                ab,
                length2: dot(ab, ab).max(1e-24),
            }
        })
        .collect();
    let root = Node::build(&segments, 0);
    for (&p, row) in points.iter().zip(out.chunks_exact_mut(8)) {
        let mut best = [(f64::INFINITY, usize::MAX); 4];
        root.visit(p, &segments, &mut best);
        let mut total = 0.;
        row.fill(0.);
        for (dst, (d, id)) in row.chunks_exact_mut(2).zip(best) {
            let t = (1. - (d - best[0].0) / radius).max(0.);
            if t <= 0. {
                break;
            }
            let w = t * t * (3. - 2. * t);
            dst[0] = id as f64;
            dst[1] = w;
            total += w;
        }
        if total > 0. {
            for w in row.iter_mut().skip(1).step_by(2) {
                *w /= total;
            }
        }
    }
}
