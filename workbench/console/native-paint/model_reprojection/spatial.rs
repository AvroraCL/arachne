//! Compact median BVH for both direct matches and partial overlaps. Split
//! by centroid spread so long parallel strips do not all share one bin.
use super::{Face, Point};

// UV transfer checks can index the encoded rows without allocating
// another full copy of the triangles and correspondence map.
pub(super) trait Triangle {
    fn points(&self) -> [Point; 3];
}
impl Triangle for Face {
    fn points(&self) -> [Point; 3] {
        self.p
    }
}

#[derive(Clone, Copy)]
struct Bounds {
    min: Point,
    max: Point,
}
impl Bounds {
    fn of(f: &impl Triangle) -> Self {
        let [a, b, c] = f.points();
        Self {
            min: std::array::from_fn(|k| a[k].min(b[k]).min(c[k])),
            max: std::array::from_fn(|k| a[k].max(b[k]).max(c[k])),
        }
    }
    fn intersects(self, b: Self) -> bool {
        (0..3).all(|k| {
            if self.min[k] == self.max[k] {
                self.max[k] >= b.min[k] && b.max[k] >= self.min[k]
            } else {
                self.max[k] > b.min[k] && b.max[k] > self.min[k]
            }
        })
    }
    fn covers_area(self, b: Self) -> bool {
        // A contact at an endpoint along a varying coordinate is at most
        // an edge, but two axis-aligned sheets may be constant there.
        (0..3).all(|k| {
            (self.max[k] > b.min[k] && b.max[k] > self.min[k])
                || (self.max[k] == b.min[k] && b.max[k] == self.min[k])
        })
    }
}
struct Cell {
    bounds: Bounds,
    start: usize,
    end: usize,
    after: usize,
}
pub(super) struct Index<'a, T> {
    old: &'a [T],
    ids: Vec<usize>,
    cells: Vec<Cell>,
}
impl<'a, T: Triangle> Index<'a, T> {
    pub(super) fn new(old: &'a [T]) -> Self {
        Self::subset(old, (0..old.len()).collect())
    }
    pub(super) fn subset(old: &'a [T], mut ids: Vec<usize>) -> Self {
        let mut cells = Vec::new();
        if !ids.is_empty() {
            build(old, &mut ids, 0, &mut cells)
        }
        Self { old, ids, cells }
    }
    pub(super) fn query(&self, face: &T) -> impl Iterator<Item = usize> + '_ {
        let target = Bounds::of(face);
        let mut next = 0;
        let mut leaf = 0..0;
        std::iter::from_fn(move || loop {
            for k in leaf.by_ref() {
                let i = self.ids[k];
                if target.covers_area(Bounds::of(&self.old[i])) {
                    return Some(i);
                }
            }
            let cell = self.cells.get(next)?;
            if target.intersects(cell.bounds) {
                next += 1;
                leaf = cell.start..cell.end;
            } else {
                next = cell.after;
            }
        })
    }
}
fn build(old: &[impl Triangle], ids: &mut [usize], start: usize, cells: &mut Vec<Cell>) {
    let mut bounds = Bounds::of(&old[ids[0]]);
    let center = |i: usize, k: usize| {
        let [a, b, c] = old[i].points();
        a[k] + b[k] + c[k]
    };
    let mut lo = [f64::INFINITY; 3];
    let mut hi = [f64::NEG_INFINITY; 3];
    for &i in ids.iter() {
        let bb = Bounds::of(&old[i]);
        for k in 0..3 {
            bounds.min[k] = bounds.min[k].min(bb.min[k]);
            bounds.max[k] = bounds.max[k].max(bb.max[k]);
            let m = center(i, k);
            lo[k] = lo[k].min(m);
            hi[k] = hi[k].max(m);
        }
    }
    let here = cells.len();
    cells.push(Cell {
        bounds,
        start,
        end: start,
        after: 0,
    });
    if ids.len() <= 12 {
        cells[here].end = start + ids.len();
    } else {
        let axis = (0..3)
            .max_by(|&a, &b| (hi[a] - lo[a]).total_cmp(&(hi[b] - lo[b])))
            .unwrap();
        let mid = ids.len() / 2;
        ids.select_nth_unstable_by(mid, |&a, &b| {
            center(a, axis).total_cmp(&center(b, axis)).then(a.cmp(&b))
        });
        let (left, right) = ids.split_at_mut(mid);
        build(old, left, start, cells);
        build(old, right, start + mid, cells);
    }
    cells[here].after = cells.len();
}
