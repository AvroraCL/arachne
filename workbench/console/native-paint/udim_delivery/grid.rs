//! Compact only whole rows and columns outside every UV accessor's bounds
//! and without any authored tile in the delivery copy.
//! Independent tiles can also be folded into a shorter rectangle. Triangles
//! that span several tiles must retain an affine transform. glTF V points down.
use std::collections::BTreeSet;

#[derive(Default)]
pub(super) struct Grid {
    cols: Vec<usize>,
    rows: Vec<usize>,
    packed: Option<Packed>,
}

struct Packed {
    size: [usize; 2],
    // Rows start at the lower left in increasing UDIM order. Zero means
    // unused padding and cannot collide with a valid UDIM.
    numbers: Vec<usize>,
    offsets: Vec<Option<[f64; 2]>>,
}

const EPS: f64 = 1e-6;

fn span(lo: f64, hi: f64, limit: usize) -> std::ops::Range<usize> {
    let start = ((lo + EPS).floor() as usize).min(limit - 1);
    let end = ((hi - EPS).ceil() as usize).max(start + 1).min(limit);
    start..end
}

fn cover(axis: &mut Vec<usize>, range: std::ops::Range<usize>) -> Option<usize> {
    let cell = (range.len() == 1).then_some(range.start);
    axis.extend(range);
    axis.sort_unstable();
    axis.dedup();
    cell
}

fn mapped(axis: &[usize], value: f64) -> f64 {
    let n = axis.partition_point(|&source| source as f64 + 1.0 <= value);
    let local = axis
        .get(n)
        .map_or(0.0, |&source| (value - source as f64).clamp(0., 1.));
    (n as f64 + local) / axis.len() as f64
}

impl Grid {
    fn bounds(
        points: impl Iterator<Item = [f64; 2]>,
    ) -> Result<[std::ops::Range<usize>; 2], &'static str> {
        let mut lo = [f64::INFINITY; 2];
        let mut hi = [f64::NEG_INFINITY; 2];
        for [u, v] in points {
            if !(-EPS..=10.0 + EPS).contains(&u) || !(-99.0 - EPS..=1.0 + EPS).contains(&v) {
                return Err("UDIM 网格 UV 超出有效瓦片范围");
            }
            for (i, x) in [u, 1.0 - v].into_iter().enumerate() {
                lo[i] = lo[i].min(x);
                hi[i] = hi[i].max(x);
            }
        }
        if !lo[0].is_finite() {
            return Err("UDIM 网格缺少 UV");
        }
        Ok([span(lo[0], hi[0], 10), span(lo[1], hi[1], 100)])
    }

    /// Use exactly the same integer-edge convention for an island or a
    /// single triangle as for the whole accessor.
    pub(super) fn owner(points: impl Iterator<Item = [f64; 2]>) -> Option<u16> {
        let [u, v] = Self::bounds(points).ok()?;
        if u.len() != 1 || v.len() != 1 {
            return None;
        }
        let tile = 1001 + u.start + 10 * v.start;
        (tile <= 1999).then_some(tile as u16)
    }

    pub(super) fn include(
        &mut self,
        points: impl Iterator<Item = [f64; 2]>,
    ) -> Result<Option<usize>, &'static str> {
        let [u, v] = Self::bounds(points)?;
        let col = cover(&mut self.cols, u);
        let row = cover(&mut self.rows, v);
        Ok(col.zip(row).map(|(u, v)| 1001 + u + 10 * v))
    }

    pub(super) fn tile(number: usize) -> Self {
        Self {
            cols: vec![(number - 1001) % 10],
            rows: vec![(number - 1001) / 10],
            packed: None,
        }
    }

    pub(super) fn retain_tile(&mut self, number: usize) {
        let col = (number - 1001) % 10;
        let row = (number - 1001) / 10;
        for (axis, coordinate) in [(&mut self.cols, col), (&mut self.rows, row)] {
            if let Err(pos) = axis.binary_search(&coordinate) {
                axis.insert(pos, coordinate);
            }
        }
    }

    pub(super) fn contains(&self, number: usize) -> bool {
        if let Some(packed) = &self.packed {
            return packed.offsets[number - 1001].is_some();
        }
        self.cols.contains(&((number - 1001) % 10)) && self.rows.contains(&((number - 1001) / 10))
    }

    pub(super) fn touches_final_corner(&self) -> bool {
        self.cols.last() == Some(&9) && self.rows.last() == Some(&99)
    }

    pub(super) fn folded(&self) -> bool {
        self.packed.is_some()
    }

    /// Only fold when this increases resolution. Keep existing placements
    /// at equal density, including single columns and hand-arranged squares.
    pub(super) fn pack(&mut self, used: BTreeSet<usize>) -> bool {
        let count = used.len();
        if count == 0 || used.iter().any(|n| !(1001..=1999).contains(n)) {
            return false;
        }
        let w = (count - 1).isqrt() + 1;
        if w >= self.cols.len().max(self.rows.len()) {
            return false;
        }
        let h = count.div_ceil(w);
        let mut numbers = vec![0; w * h];
        let mut offsets = vec![None; 999];
        for (slot, tile) in used.into_iter().enumerate() {
            let id = tile - 1001;
            numbers[slot] = tile;
            offsets[id] = Some([
                (slot % w) as f64 - (id % 10) as f64,
                (h - 1 - slot / w + id / 10) as f64,
            ]);
        }
        self.packed = Some(Packed {
            size: [w, h],
            numbers,
            offsets,
        });
        true
    }

    pub(super) fn size(&self) -> [usize; 2] {
        if let Some(packed) = &self.packed {
            return packed.size;
        }
        [self.cols.len(), self.rows.len()]
    }

    pub(super) fn identity(&self) -> bool {
        self.packed.is_none() && self.cols == [0] && self.rows == [0]
    }

    pub(super) fn number(&self, col: usize, row: usize) -> usize {
        if let Some(packed) = &self.packed {
            let [w, h] = packed.size;
            return packed.numbers[(h - 1 - row) * w + col];
        }
        1001 + self.cols[col] + 10 * self.rows[self.rows.len() - 1 - row]
    }

    pub(super) fn place(
        &self,
        uv: [f64; 2],
        tile: Option<usize>,
    ) -> Result<[f64; 2], &'static str> {
        let Some(packed) = &self.packed else {
            return Ok(self.remap(uv));
        };
        let offset = tile
            .and_then(|n| n.checked_sub(1001))
            .and_then(|i| packed.offsets.get(i))
            .copied()
            .flatten()
            .ok_or("UDIM 瓦片定位失败")?;
        Ok(std::array::from_fn(|i| {
            ((uv[i] + offset[i]) / packed.size[i] as f64).clamp(0., 1.)
        }))
    }

    pub(super) fn remap(&self, [u, v]: [f64; 2]) -> [f64; 2] {
        [mapped(&self.cols, u), 1.0 - mapped(&self.rows, 1.0 - v)]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_localize_an_accessor_wholly_in_one_tile() {
        let mut grid = Grid::default();
        let tile = grid.include([[9., -50.], [10., -49.]].into_iter()).unwrap();
        assert_eq!(tile, Some(1510));
        let local = Grid::tile(1510);
        assert!(local.contains(1510));
        assert!(!local.contains(1501));
        assert_eq!(local.remap([9.25, -49.5]), [0.25, 0.5]);
        assert_eq!(grid.include([[0.9, 0.5], [1.1, 0.5]].into_iter()), Ok(None));
    }

    #[test]
    fn folding_eight_tiles_keeps_integer_edges_on_their_owner() {
        let mut grid = Grid::default();
        for tile in 1501..=1508 {
            grid.retain_tile(tile);
        }
        grid.pack((1501..=1508).collect());
        assert_eq!(grid.size(), [3, 3]);
        assert_eq!(grid.number(2, 0), 0);
        assert_eq!(grid.number(0, 0), 1507);
        assert_eq!(grid.number(2, 2), 1503);
        assert_eq!(grid.place([3., -49.], Some(1503)).unwrap(), [1., 1.]);
        assert_eq!(grid.place([3., -49.], Some(1504)).unwrap(), [0., 2. / 3.]);
        assert!(grid.place([3., -49.], Some(1509)).is_err());
        assert!(grid.place([3., -49.], None).is_err());
    }

    #[test]
    fn authored_but_unmapped_tiles_survive_delivery() {
        let mut grid = Grid::tile(1002);
        grid.retain_tile(1001);
        grid.retain_tile(1001);
        assert_eq!(grid.size(), [2, 1]);
        assert_eq!(grid.remap([1., 0.]), [0.5, 0.]);
        assert_eq!(grid.number(0, 0), 1001);
    }

    #[test]
    fn preserve_affine_interpolation_through_intermediate_cells() {
        let mut grid = Grid::default();
        grid.include([[2., -6.], [5., -6.], [5., -2.]].into_iter())
            .unwrap();
        assert_eq!(grid.size(), [3, 4]);
        assert_eq!(grid.number(0, 0), 1063);
        assert_eq!(grid.number(2, 3), 1035);
        assert_eq!(grid.remap([3.5, -4.]), [0.5, 0.5]);
        assert_eq!(grid.remap([5., -2.]), [1., 1.]);
    }

    #[test]
    fn remove_gaps_without_consuming_exact_integer_edges() {
        let mut grid = Grid::default();
        grid.include([[9., -98.], [10., -99.]].into_iter()).unwrap();
        assert!(!grid.identity());
        assert_eq!(grid.remap([9., -99.]), [0., 0.]);
        grid.include([[0., 0.], [1., 1.]].into_iter()).unwrap();
        assert_eq!(grid.size(), [2, 2]);
        assert_eq!(grid.remap([1., 0.]), [0.5, 0.5]);
        assert_eq!(grid.remap([9., -98.]), [0.5, 0.5]);
        assert_eq!(grid.number(0, 1), 1001);
        assert!(grid.include([[f64::NAN, 1.]].into_iter()).is_err());
    }
}
