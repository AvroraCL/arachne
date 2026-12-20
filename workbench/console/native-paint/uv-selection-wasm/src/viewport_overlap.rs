//! Render-only diagnostics. The input is triangle soup in world metres, never UVs.
use crate::mesh_vectors::{cross, difference as sub, dot, unit, Point, Triangle};

const GAP: f64 = 0.0001;
const COS_ANGLE: f64 = 0.9999984769132877; // 0.1 degree

#[derive(Clone, Copy)]
struct Bounds {
    lo: Point,
    hi: Point,
}

impl Bounds {
    fn empty() -> Self {
        Self {
            lo: [f64::INFINITY; 3],
            hi: [f64::NEG_INFINITY; 3],
        }
    }

    fn add(&mut self, p: Point) {
        for (i, v) in p.into_iter().enumerate() {
            self.lo[i] = self.lo[i].min(v);
            self.hi[i] = self.hi[i].max(v);
        }
    }

    fn touches(self, other: Self) -> bool {
        (0..3).all(|i| self.lo[i] <= other.hi[i] + GAP && other.lo[i] <= self.hi[i] + GAP)
    }
}

struct Face {
    id: usize,
    normal: Point,
    bounds: Bounds,
}

// Clip the second triangle against the three inward planes of the first.
// Intersections at shared edges or vertices have no area and are discarded.
fn overlap(a: &Triangle, b: &Triangle, n: Point, polygon: &mut [Point; 8]) -> usize {
    polygon[..3].copy_from_slice(b);
    let mut count = 3;
    for i in 0..3 {
        let inward = cross(n, sub(a[(i + 1) % 3], a[i]));
        let input = *polygon;
        let mut p = input[count - 1];
        let mut u = dot(inward, sub(p, a[i]));
        let input_count = count;
        count = 0;
        for &q in &input[..input_count] {
            let v = dot(inward, sub(q, a[i]));
            if (u > 0. && v < 0.) || (u < 0. && v > 0.) {
                let t = u / (u - v);
                polygon[count] = std::array::from_fn(|k| p[k] + (q[k] - p[k]) * t);
                count += 1;
            }
            if v >= 0. {
                polygon[count] = q;
                count += 1;
            }
            p = q;
            u = v;
        }
        if count < 3 {
            return 0;
        }
    }
    let area: f64 = (2..count)
        .map(|i| {
            dot(
                n,
                cross(sub(polygon[i - 1], polygon[0]), sub(polygon[i], polygon[0])),
            )
        })
        .sum();
    if area.abs() <= 2e-12 {
        0
    } else {
        count
    }
}

struct Scan<'a> {
    triangles: &'a [Triangle],
    output: &'a mut [f64],
    used: usize,
    budget: usize,
}

impl Scan<'_> {
    fn pair(&mut self, a: &Face, b: &Face) -> Result<(), ()> {
        let alignment = dot(a.normal, b.normal);
        if alignment.abs() < COS_ANGLE {
            return Ok(());
        }
        let (x, y) = (&self.triangles[a.id], &self.triangles[b.id]);
        let mut gap = 0_f64;
        for i in 0..3 {
            gap = gap
                .max(dot(a.normal, sub(y[i], x[0])).abs())
                .max(dot(b.normal, sub(x[i], y[0])).abs());
            if gap > GAP {
                return Ok(());
            }
        }
        let mut polygon = [[0.; 3]; 8];
        let count = overlap(x, y, a.normal, &mut polygon);
        if count == 0 {
            return Ok(());
        }
        let end = self.used + 5 + count * 3;
        let out = self.output.get_mut(self.used..end).ok_or(())?;
        out[..5].copy_from_slice(&[a.id as f64, b.id as f64, gap, alignment, count as f64]);
        out[5..].copy_from_slice(polygon[..count].as_flattened());
        self.used = end;
        Ok(())
    }

    // Query both children only for faces straddling the split. Each pair is
    // evaluated once, in source order, independent of the spatial partition.
    fn scan(&mut self, faces: &mut [usize], queries: &[usize], all: &[Face]) -> Result<(), ()> {
        if faces.is_empty() || queries.is_empty() {
            return Ok(());
        }
        self.budget = self.budget.checked_sub(queries.len()).ok_or(())?;
        if faces.len() <= 8 {
            for &i in queries {
                let a = &all[i];
                for &j in faces.iter() {
                    let b = &all[j];
                    if a.id < b.id && a.bounds.touches(b.bounds) {
                        self.pair(a, b)?;
                    }
                }
            }
            return Ok(());
        }
        let mut bounds = Bounds::empty();
        for &i in faces.iter() {
            let f = &all[i];
            bounds.add(f.bounds.lo);
            bounds.add(f.bounds.hi);
        }
        let span = sub(bounds.hi, bounds.lo);
        let axis = (0..3).max_by(|&i, &j| span[i].total_cmp(&span[j])).unwrap();
        let mid = faces.len() / 2;
        let center = |&i: &usize| all[i].bounds.lo[axis] + all[i].bounds.hi[axis];
        faces.select_nth_unstable_by(mid, |a, b| center(a).total_cmp(&center(b)));
        let (left, right) = faces.split_at_mut(mid);
        for child in [left, right] {
            let mut bb = Bounds::empty();
            for &i in child.iter() {
                bb.add(all[i].bounds.lo);
                bb.add(all[i].bounds.hi);
            }
            let selected: Vec<_> = queries
                .iter()
                .copied()
                .filter(|&i| all[i].bounds.touches(bb))
                .collect();
            self.scan(child, &selected, all)?;
        }
        Ok(())
    }
}

/// # Safety
/// Input holds `count` triangles. Output is a disjoint writable slice of `capacity` doubles.
#[no_mangle]
pub unsafe extern "C" fn viewport_overlaps(
    input: *const Triangle,
    count: usize,
    output: *mut f64,
    capacity: usize,
) -> i32 {
    let triangles = std::slice::from_raw_parts(input, count);
    let output = std::slice::from_raw_parts_mut(output, capacity);
    let mut faces = Vec::with_capacity(count);
    for (id, t) in triangles.iter().enumerate() {
        if !t.as_flattened().iter().all(|x| x.is_finite()) {
            return -2;
        }
        let n = cross(sub(t[1], t[0]), sub(t[2], t[0]));
        if dot(n, n) <= 4e-24 {
            continue;
        }
        let mut bounds = Bounds::empty();
        for &p in t {
            bounds.add(p);
        }
        faces.push(Face {
            id,
            normal: unit(n),
            bounds,
        });
    }
    let mut scan = Scan {
        triangles,
        output,
        used: 0,
        budget: 40_000_000,
    };
    let queries: Vec<_> = (0..faces.len()).collect();
    if scan.scan(&mut queries.clone(), &queries, &faces).is_err() {
        return -1;
    }
    scan.used as i32
}
