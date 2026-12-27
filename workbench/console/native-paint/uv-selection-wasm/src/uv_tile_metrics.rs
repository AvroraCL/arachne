//! A texture set may mix a rectangular primary map and square UDIM pages.
//! Do not fold UVs into [0,1]: overlaps stay in authored coordinates.
use super::{area, minimum, stretch, Point, Uv};
use std::collections::BTreeSet;

pub(super) struct Pages {
    base: Uv,
    sides: Vec<u32>,
    pub outside: Vec<usize>,
    pub missing: BTreeSet<usize>,
    pub crossing: Vec<usize>,
    budget: usize,
}

type Metrics = (f64, f64, f64, f64); // worst ratio, surface, pixel area, weakest px/m

fn measure(xyz: [Point; 3], uv: [Uv; 3], [w, h]: Uv) -> Option<Metrics> {
    let s = stretch(xyz, uv.map(|[u, v]| [u * w, v * h]))?;
    Some((s.0, s.1, s.2, minimum(s)))
}

impl Pages {
    pub fn new(size: [u32; 2], tiles: &[[u32; 2]]) -> Result<Self, &'static str> {
        let mut sides = if tiles.is_empty() {
            Vec::new()
        } else {
            vec![0; 1000]
        };
        for &[id, side] in tiles {
            if !(1002..=1999).contains(&id)
                || !(1..=65536).contains(&side)
                || sides[id as usize - 1001] != 0
            {
                return Err("UV 检查瓦片编号或尺寸无效");
            }
            sides[id as usize - 1001] = side;
        }
        Ok(Self {
            base: size.map(f64::from),
            sides,
            outside: vec![],
            missing: BTreeSet::new(),
            crossing: vec![],
            budget: 24_000_000,
        })
    }

    pub fn face(
        &mut self,
        index: usize,
        xyz: [Point; 3],
        uv: [Uv; 3],
    ) -> Result<Option<Metrics>, &'static str> {
        // Preserve legacy diagnostics on ordinary / repeating materials.
        if uv.iter().flatten().all(|v| (0.0..=1.0).contains(v)) {
            return Ok(measure(xyz, uv, self.base));
        }
        if self.sides.is_empty()
            || uv
                .iter()
                .any(|&[u, v]| !(0.0..=10.0).contains(&u) || !(-99.0..=1.0).contains(&v))
        {
            self.outside.push(index);
            return Ok(measure(xyz, uv, self.base));
        }

        // An exact border belongs to the cell on the interior side of the face.
        let grid = uv.map(|[u, v]| [u, 1. - v]);
        let span = |axis: usize, limit: usize| {
            let a = grid.iter().map(|p| p[axis]).fold(f64::INFINITY, f64::min);
            let b = grid.iter().map(|p| p[axis]).fold(0., f64::max);
            let first = (a as usize).min(limit - 1);
            first..(b.ceil() as usize).max(first + 1).min(limit)
        };
        let cols = span(0, 10);
        let rows = span(1, 100);
        let cells = cols.len() * rows.len();
        if cells > 1 {
            self.budget = self
                .budget
                .checked_sub(cells)
                .ok_or("跨瓦片的面过多，无法完成 UV 检查")?;
        }
        let mut hit = 0;
        let (mut worst, mut surface, mut pixels, mut weak) = (0.0_f64, 0., 0., f64::INFINITY);
        let mut invalid = false;
        for row in rows {
            for col in cols.clone() {
                let cell = 10 * row + col;
                let cut = if cells > 1 {
                    clipped_area(grid, col as f64, row as f64)
                } else {
                    1.
                };
                if cut == 0. {
                    continue;
                }
                hit += 1;
                let dimensions = if cell == 0 {
                    self.base
                } else if self.sides[cell] != 0 {
                    [self.sides[cell] as f64; 2]
                } else {
                    if cell < 999 {
                        self.missing.insert(1001 + cell);
                    }
                    invalid = true;
                    continue;
                };
                let m = measure(xyz, uv, dimensions);
                if cells == 1 {
                    return Ok(m);
                }
                if let Some((s, a, _, min)) = m {
                    worst = worst.max(s);
                    surface = a;
                    pixels += cut * dimensions[0] * dimensions[1];
                    weak = weak.min(min);
                }
            }
        }
        if hit > 1 {
            self.crossing.push(index);
        }
        if invalid || hit == 0 {
            self.outside.push(index);
            return Ok(measure(xyz, uv, self.base));
        }
        Ok((surface > 0.).then_some((worst, surface, pixels, weak)))
    }
}

// Doubled area inside one cell. Convex clipping adds at most one vertex per
// plane. Test strict crossings so a corner touching a tile never counts twice.
fn clipped_area(triangle: [Uv; 3], x: f64, y: f64) -> f64 {
    let mut p = [[0.; 2]; 7];
    let mut scratch = p;
    p[..3].copy_from_slice(&triangle);
    let mut n = 3;
    for (axis, limit, sign) in [(0, x, 1.), (1, y, 1.), (0, x + 1., -1.), (1, y + 1., -1.)] {
        let mut a = p[n - 1];
        let mut da = (a[axis] - limit) * sign;
        let mut k = 0;
        for &b in &p[..n] {
            let db = (b[axis] - limit) * sign;
            if da * db < 0. {
                let t = da / (da - db);
                let mut c = std::array::from_fn(|i| a[i] + (b[i] - a[i]) * t);
                c[axis] = limit;
                scratch[k] = c;
                k += 1;
            }
            if db >= 0. {
                scratch[k] = b;
                k += 1;
            }
            a = b;
            da = db;
        }
        if k < 3 {
            return 0.;
        }
        std::mem::swap(&mut p, &mut scratch);
        n = k;
    }
    (2..n).map(|i| area(p[0], p[i - 1], p[i]).abs()).sum()
}
