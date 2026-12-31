//! Binned surface-area splits for compute traversal. Keep the inexpensive
//! median tree for small previews and the hardware path independent.
use super::scene::{Node, Triangle};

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

fn split(items: &mut [Primitive], centers: Bounds, eye: Option<[f32; 3]>) -> usize {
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
    // Visit the bin range on the camera side first. A nearer hit shrinks
    // the distance limit for all following boxes without a GPU sorting stack.
    // Orthographic rays have no common origin, so keep the original order.
    let high_first =
        eye.is_some_and(|p| p[axis.index] > axis.start + (last + 1) as f32 / axis.scale);
    let mut mid = 0;
    for i in 0..items.len() {
        if (axis.bin(&items[i]) <= last) != high_first {
            items.swap(mid, i);
            mid += 1;
        }
    }
    mid
}

// Keep the original median partition over complete Triangle values. Changing
// the size of the sorted record can reorder equal centroids in select_nth.
fn median_split(tris: &mut [Triangle]) -> (Bounds, usize) {
    let mut bounds = Bounds::EMPTY;
    for tri in tris.iter() {
        for v in &tri[..3] {
            for i in 0..3 {
                bounds.lo[i] = bounds.lo[i].min(v[i]);
                bounds.hi[i] = bounds.hi[i].max(v[i]);
            }
        }
    }
    if tris.len() <= LEAF {
        return (bounds, 0);
    }
    let width = |axis: usize| bounds.hi[axis] - bounds.lo[axis];
    let axis = (0..3)
        .max_by(|&i, &j| width(i).total_cmp(&width(j)))
        .unwrap();
    let center = |t: &Triangle| t[0][axis] + t[1][axis] + t[2][axis];
    let mid = tris.len() / 2;
    tris.select_nth_unstable_by(mid, |a, b| center(a).total_cmp(&center(b)));
    (bounds, mid)
}

fn area_split(items: &mut [Primitive], eye: Option<[f32; 3]>) -> (Bounds, usize) {
    let mut bounds = Bounds::EMPTY;
    let mut centers = Bounds::EMPTY;
    for p in items.iter() {
        bounds.include(p.bounds);
        centers.include(Bounds {
            lo: p.center,
            hi: p.center,
        });
    }
    let mid = if items.len() <= LEAF {
        0
    } else {
        split(items, centers, eye)
    };
    (bounds, mid)
}

const MIN_BRANCH: usize = 8192;

// Preorder traversal. A miss skips to the end of the current subtree. Leaves
// store the first triangle plus one and the negative length of the run.
fn emit<T: Send>(
    items: &mut [T],
    offset: usize,
    nodes: &mut Vec<Node>,
    workers: usize,
    partition: impl Fn(&mut [T]) -> (Bounds, usize) + Copy + Sync,
) {
    let (bounds, mid) = partition(items);
    let index = nodes.len();
    let [x, y, z] = bounds.lo;
    let [u, v, w] = bounds.hi;
    nodes.push([[x, y, z, 0.], [u, v, w, 0.]]);
    if mid == 0 {
        nodes[index][0][3] = -(items.len() as f32);
        nodes[index][1][3] = (offset + 1) as f32;
        return;
    }
    let (left, right) = items.split_at_mut(mid);
    if workers > 1 && left.len().min(right.len()) >= MIN_BRANCH {
        // Subtrees sort disjoint slices. Fork only at the top, with a fixed
        // shared thread budget; when spawning fails finish locally instead.
        let mut rhs = Vec::with_capacity(right.len());
        let mut second = || emit(right, offset + mid, &mut rhs, workers / 2, partition);
        let started = std::thread::scope(|scope| {
            let started = std::thread::Builder::new()
                .spawn_scoped(scope, &mut second)
                .is_ok();
            emit(left, offset, nodes, workers - workers / 2, partition);
            started
        });
        if !started {
            second();
        }
        // Right subtree internal jumps are local. Leaf offsets already point
        // into the final triangle array. All indices fit exactly in f32.
        let base = nodes.len() as f32;
        for node in &mut rhs {
            if node[0][3] > 0. {
                node[0][3] += base;
            }
        }
        nodes.append(&mut rhs);
    } else {
        emit(left, offset, nodes, workers, partition);
        emit(right, offset + mid, nodes, workers, partition);
    }
    nodes[index][0][3] = nodes.len() as f32;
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

pub(super) fn build(tris: &mut [Triangle], primary_rays: u64, eye: Option<[f32; 3]>) -> Vec<Node> {
    let workers = if tris.len() < 2 * MIN_BRANCH {
        1
    } else {
        std::thread::available_parallelism().map_or(1, |n| n.get().min(8))
    };
    build_with_workers(tris, primary_rays, workers, eye)
}

fn build_with_workers(
    tris: &mut [Triangle],
    primary_rays: u64,
    workers: usize,
    eye: Option<[f32; 3]>,
) -> Vec<Node> {
    let mut median = Vec::with_capacity(tris.len());
    // This also defines the existing winner of exact-distance ties. Changing
    // the order of coincident surfaces must not change decals or silhouettes.
    emit(tris, 0, &mut median, workers, median_split);
    if tris.len() <= LEAF || primary_rays < 8 * tris.len() as u64 {
        return median;
    }
    let mut order: Vec<_> = tris
        .iter()
        .enumerate()
        .map(|(i, t)| Primitive::new(i, t))
        .collect();
    let mut nodes = Vec::with_capacity(median.len());
    emit(&mut order, 0, &mut nodes, workers, |items| {
        area_split(items, eye)
    });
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
    fn parallel_subtree_jumps_and_tie_priorities_match_serial_order() {
        let input: Vec<Triangle> = (0..MIN_BRANCH * 8 + 3)
            .map(|i| {
                // Repeated centroids, odd node counts and nested forks on both sides.
                let mut tri = [[0.; 4]; 9];
                let x = (i % 127) as f32;
                let y = ((i / 127) % 89) as f32;
                tri[0] = [x, y, 0., 0.];
                tri[1] = [x + 0.5, y, 0., 0.];
                tri[2] = [x, y + 0.25, 0., 0.];
                tri[6][0] = i as f32;
                tri
            })
            .collect();
        for rays in [1, u64::MAX] {
            let mut serial = input.clone();
            let mut parallel = input.clone();
            let eye = Some([60., 130., -1.]);
            let expected = build_with_workers(&mut serial, rays, 1, eye);
            let actual = build_with_workers(&mut parallel, rays, 5, eye);
            assert_eq!(actual.len(), expected.len());
            for (a, b) in actual.iter().zip(expected) {
                assert_eq!(*a, b);
            }
            for (a, b) in parallel.iter().zip(serial) {
                assert_eq!(*a, b);
            }
        }
    }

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
            emit(&mut expected, 0, &mut nodes, 1, median_split);
            assert_eq!(build(&mut tris, u64::MAX, Some([100.; 3])), nodes);
            assert_eq!(tris, expected);
        }
    }

    #[test]
    fn perspective_order_follows_the_eye_without_moving_the_split() {
        for axis in 0..3 {
            let input = || {
                (0..9)
                    .map(|i| {
                        let mut tri = [[0.; 4]; 9];
                        for v in &mut tri[..3] {
                            v[axis] = if i < 3 { -4. } else { 6. };
                        }
                        tri[0][(axis + 1) % 3] = 1.;
                        tri[1][(axis + 2) % 3] = 1.;
                        Primitive::new(i, &tri)
                    })
                    .collect::<Vec<_>>()
            };
            for (eye, high) in [
                (None, false),
                (Some([-15.; 3]), false),
                (Some([12.; 3]), true),
            ] {
                let mut items = input();
                let (_, mid) = area_split(&mut items, eye);
                assert_eq!(mid, if high { 6 } else { 3 });
                assert!(items[..mid].iter().all(|item| (item.original >= 3) == high));
                assert!(items[mid..].iter().all(|item| (item.original >= 3) != high));
            }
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
        emit(&mut primitives, 0, &mut nodes, 1, |items| {
            area_split(items, None)
        });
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
