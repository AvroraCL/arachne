//! Compact only whole rows and columns outside every UV accessor's bounds
//! and without any authored tile in the delivery copy.
//! Inside a primitive the transform stays affine, including triangles which
//! span several otherwise empty tiles. V in a glTF file points down.
#[derive(Default)]
pub(super) struct Grid {
    cols: Vec<usize>,
    rows: Vec<usize>,
}

const EPS: f64 = 1e-6;

fn cover(axis: &mut Vec<usize>, lo: f64, hi: f64, limit: usize) -> Option<usize> {
    let start = ((lo + EPS).floor() as usize).min(limit - 1);
    let end = ((hi - EPS).ceil() as usize).max(start + 1).min(limit);
    axis.extend(start..end);
    axis.sort_unstable();
    axis.dedup();
    (end == start + 1).then_some(start)
}

fn mapped(axis: &[usize], value: f64) -> f64 {
    let n = axis.partition_point(|&source| source as f64 + 1.0 <= value);
    let local = axis
        .get(n)
        .map_or(0.0, |&source| (value - source as f64).clamp(0., 1.));
    (n as f64 + local) / axis.len() as f64
}

impl Grid {
    pub(super) fn include(
        &mut self,
        points: impl Iterator<Item = [f64; 2]>,
    ) -> Result<Option<usize>, &'static str> {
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
        let col = cover(&mut self.cols, lo[0], hi[0], 10);
        let row = cover(&mut self.rows, lo[1], hi[1], 100);
        Ok(col.zip(row).map(|(u, v)| 1001 + u + 10 * v))
    }

    pub(super) fn tile(number: usize) -> Self {
        Self {
            cols: vec![(number - 1001) % 10],
            rows: vec![(number - 1001) / 10],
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
        self.cols.contains(&((number - 1001) % 10)) && self.rows.contains(&((number - 1001) / 10))
    }

    pub(super) fn size(&self) -> [usize; 2] {
        [self.cols.len(), self.rows.len()]
    }

    pub(super) fn identity(&self) -> bool {
        self.cols == [0] && self.rows == [0]
    }

    pub(super) fn number(&self, col: usize, row: usize) -> usize {
        1001 + self.cols[col] + 10 * self.rows[self.rows.len() - 1 - row]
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
