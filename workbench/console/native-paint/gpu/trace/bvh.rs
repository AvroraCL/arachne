//! Binned surface-area splits for compute traversal. Keep the inexpensive
//! median tree for small previews and the hardware path independent.
use super::scene::{self, Node, Triangle};

const BINS: usize = 16;
const LEAF: usize = 4;

#[derive(Clone, Copy)]
struct Bounds {
    lo: [f32; 3],
    hi: [f32; 3],
}

impl Bounds {
    const EMPTY: Self = Self {
        lo: [f32::INFINITY; 3],
        hi: [f32::NEG_INFINITY; 3],
    };

    fn include(&mut self, other: Self) {
        for i in 0..3 {
            self.lo[i] = self.lo[i].min(other.lo[i]);
            self.hi[i] = self.hi[i].max(other.hi[i]);
        }
    }

    fn area(self) -> f32 {
        let [x, y, z] = std::array::from_fn(|k| self.hi[k] - self.lo[k]);
        x * y + y * z + z * x
    }
}

// Only move bounds and indices while searching for partitions. Each 144-byte
// triangle is put in its final slot once, after choosing the cheaper tree.
struct Primitive {
    bounds: Bounds,
    center: [f32; 3],
    original: u32,
}

impl Primitive {
    fn new(original: usize, t: &Triangle) -> Self {
        Self {
            bounds: Bounds {
                lo: std::array::from_fn(|k| t[0][k].min(t[1][k]).min(t[2][k])),
                hi: std::array::from_fn(|k| t[0][k].max(t[1][k]).max(t[2][k])),
            },
            center: std::array::from_fn(|k| (t[0][k] + t[1][k] + t[2][k]) / 3.),
            original: original as u32,
        }
    }
}

#[derive(Clone, Copy)]
struct Axis {
    index: usize,
    start: f32,
    scale: f32,
}

impl Axis {
    fn bin(self, p: &Primitive) -> usize {
        (((p.center[self.index] - self.start) * self.scale) as usize).min(BINS - 1)
    }
}

fn split(items: &mut [Primitive], centers: Bounds) -> usize {
    let mut best = f32::INFINITY;
    let mut plan = None;
    // Bound recursion even for exponentially spaced geometry. Coincident
    // centroids and very small ranges fall back to a balanced split.
    let min_side = (items.len() / 16).max(1);
    for index in 0..3 {
        let start = centers.lo[index];
        let scale = BINS as f32 / (centers.hi[index] - start);
        if !scale.is_finite() {
            continue;
        }
        let axis = Axis {
            index,
            start,
            scale,
        };
        let mut bins = [(Bounds::EMPTY, 0usize); BINS];
        for item in items.iter() {
            let (bounds, count) = &mut bins[axis.bin(item)];
            bounds.include(item.bounds);
            *count += 1;
        }
        let mut right = Bounds::EMPTY;
        let mut suffix = [0.; BINS];
        for i in (1..BINS).rev() {
            right.include(bins[i].0);
            suffix[i] = right.area();
        }
        let mut left = Bounds::EMPTY;
        let mut count = 0;
        for (i, &(bounds, weight)) in bins[..BINS - 1].iter().enumerate() {
            if weight == 0 {
                continue;
            }
            left.include(bounds);
            count += weight;
            let other = items.len() - count;
            if count < min_side || other < min_side {
                continue;
            }
            let cost = left.area() * count as f32 + suffix[i + 1] * other as f32;
            if cost < best {
                best = cost;
                plan = Some((axis, i));
            }
        }
    }
    let Some((axis, last)) = plan else {
        return items.len() / 2;
    };
    let mut mid = 0;
    for i in 0..items.len() {
        if axis.bin(&items[i]) <= last {
            items.swap(mid, i);
            mid += 1;
        }
    }
    mid
}

fn emit(items: &mut [Primitive], offset: usize, nodes: &mut Vec<Node>) {
    let mut bounds = Bounds::EMPTY;
    let mut centers = Bounds::EMPTY;
    for p in items.iter() {
        bounds.include(p.bounds);
        centers.include(Bounds {
            lo: p.center,
            hi: p.center,
        });
    }
    let i = nodes.len();
    let [x, y, z] = bounds.lo;
    let [u, v, w] = bounds.hi;
    nodes.push([[x, y, z, 0.], [u, v, w, 0.]]);
    if items.len() <= LEAF {
        nodes[i][0][3] = -(items.len() as f32);
        nodes[i][1][3] = (offset + 1) as f32;
    } else {
        let mid = split(items, centers);
        let (left, right) = items.split_at_mut(mid);
        emit(left, offset, nodes);
        emit(right, offset + mid, nodes);
        nodes[i][0][3] = nodes.len() as f32;
    }
}

fn cost(nodes: &[Node]) -> f64 {
    nodes
        .iter()
        .map(|[lo, hi]| {
            let bounds = Bounds {
                lo: [lo[0], lo[1], lo[2]],
                hi: [hi[0], hi[1], hi[2]],
            };
            f64::from(bounds.area()) * f64::from((-lo[3]).max(1.))
        })
        .sum()
}

pub(super) fn build(tris: &mut [Triangle], primary_rays: u64) -> Vec<Node> {
    let mut median = Vec::with_capacity(tris.len());
    // This also defines the existing winner of exact-distance ties. Changing
    // the order of coincident surfaces must not change decals or silhouettes.
    scene::build(tris, 0, &mut median);
    if tris.len() <= LEAF || primary_rays < 8 * tris.len() as u64 {
        return median;
    }
    let mut order: Vec<_> = tris
        .iter()
        .enumerate()
        .map(|(i, t)| Primitive::new(i, t))
        .collect();
    let mut nodes = Vec::with_capacity(median.len());
    emit(&mut order, 0, &mut nodes);
    if cost(&nodes) >= cost(&median) {
        return median;
    }
    // uv2.z is unused by materials. The storage limit keeps indices well
    // within f32's exact integer range. Never change the hardware BLAS.
    for (rank, tri) in tris.iter_mut().enumerate() {
        tri[8][2] = rank as f32;
    }
    // Follow each permutation cycle, marking visited positions in place.
    for start in 0..tris.len() {
        let mut dst = start;
        loop {
            let src = std::mem::replace(&mut order[dst].original, dst as u32) as usize;
            if src == start {
                break;
            }
            tris.swap(dst, src);
            dst = src;
        }
    }
    nodes
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn coincident_and_collinear_triangles_keep_the_original_order() {
        for n in [1, LEAF, LEAF + 1, 4097] {
            let mut tris = vec![[[0.; 4]; 9]; n];
            for (i, tri) in tris.iter_mut().enumerate() {
                let x = if i % 2 == 0 { 0. } else { i as f32 };
                tri[0][0] = -x;
                tri[1][0] = x;
                tri[6][0] = i as f32;
            }
            let mut expected = tris.clone();
            let mut nodes = Vec::new();
            scene::build(&mut expected, 0, &mut nodes);
            assert_eq!(build(&mut tris, u64::MAX), nodes);
            assert_eq!(tris, expected);
        }
    }

    #[test]
    fn split_bounds_depth_with_distant_outliers() {
        let mut primitives: Vec<_> = (0..2048)
            .map(|i| {
                let mut tri = [[0.; 4]; 9];
                tri[0][0] = if i == 0 { 10_000. } else { 0. };
                tri[1][1] = 1.;
                Primitive::new(i, &tri)
            })
            .collect();
        let mut nodes = Vec::new();
        emit(&mut primitives, 0, &mut nodes);
        // The isolated outlier would otherwise cause an unbalanced split.
        let right = nodes[1][0][3] as usize;
        let left_count: usize = nodes[1..right]
            .iter()
            .filter(|n| n[0][3] < 0.)
            .map(|n| (-n[0][3]) as usize)
            .sum();
        assert_eq!(left_count, primitives.len() / 2);
    }
}
