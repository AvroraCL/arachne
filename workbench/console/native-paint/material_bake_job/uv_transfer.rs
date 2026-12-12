//! Pull authored samples through corresponding triangle corners. The input
//! pictures and stroke lists stay editable. Each paint revision remembers how
//! many strokes existed before that change of coordinates.
use super::Result;
use base64::{engine::general_purpose::STANDARD, Engine};
use flate2::read::ZlibDecoder;
use serde::Deserialize;
use std::{collections::HashMap, io::Read, sync::Arc};

#[derive(Deserialize)]
pub(super) struct LayoutChange {
    from: String,
    to: String,
    layers: Vec<Boundary>,
}
#[derive(Deserialize)]
struct Boundary {
    id: String,
    #[serde(default)]
    mask_only: bool,
    mask: Option<String>,
    strokes: usize,
    paint: usize,
}
#[derive(Default)]
pub(super) struct Binding {
    pub image: Option<Arc<Lookup>>,
    pub mask: Option<(String, Arc<Lookup>)>,
    pub strokes: Vec<(usize, Arc<Lookup>)>,
    pub paint: Vec<(usize, Arc<Lookup>)>,
}
pub(super) struct Lookup {
    // Fixed-point UVs use 1/16 of a texel at 4K, with one sentinel for empty space.
    cells: Vec<[u16; 2]>,
    side: usize,
}
const EMPTY: u16 = u16::MAX;
const SCALE: f64 = (EMPTY - 1) as f64;
type Point = [f64; 2];
fn decode(data: &str) -> Result<Vec<Point>> {
    let packed = STANDARD.decode(data)?;
    let mut raw = Vec::new();
    const LIMIT: u64 = 128 << 20;
    ZlibDecoder::new(&packed[..])
        .take(LIMIT + 1)
        .read_to_end(&mut raw)?;
    if raw.is_empty() || raw.len() as u64 > LIMIT || raw.len() % 24 != 0 {
        return Err("UV 对应表长度无效".into());
    }
    raw.chunks_exact(8)
        .map(|pair| {
            let point =
                [0, 4].map(|i| f32::from_le_bytes(pair[i..i + 4].try_into().unwrap()) as f64);
            if point.iter().any(|v| !v.is_finite()) {
                return Err("UV 对应表坐标无效".into());
            }
            Ok(point)
        })
        .collect()
}
fn edge(a: Point, b: Point, p: Point) -> f64 {
    (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])
}
impl Lookup {
    fn new(src: &[Point], dst: &[Point], side: usize) -> Result<Self> {
        if src.len() != dst.len() {
            return Err("UV 对应表面数不匹配".into());
        }
        let mut cells = vec![[EMPTY; 2]; side * side];
        let s = side as f64;
        for (from, to) in src.chunks_exact(3).zip(dst.chunks_exact(3)) {
            let [a, b, c] = [0, 1, 2].map(|i| [to[i][0] * s - 0.5, (1. - to[i][1]) * s - 0.5]);
            let det = edge(a, b, c);
            if det.abs() < 1e-12 {
                continue;
            }
            let span = |i: usize| {
                let low = a[i].min(b[i]).min(c[i]).ceil() as usize;
                let high = a[i].max(b[i]).max(c[i]).floor().min(s - 1.) as usize;
                low..=high
            };
            for y in span(1) {
                for x in span(0) {
                    let p = [x as f64, y as f64];
                    let u = edge(b, c, p) / det;
                    let v = edge(c, a, p) / det;
                    let w = 1. - u - v;
                    if u.min(v).min(w) < -1e-8 {
                        continue;
                    }
                    cells[y * side + x] = [0, 1].map(|j| {
                        let value = u * from[0][j] + v * from[1][j] + w * from[2][j];
                        (value.clamp(0., 1.) * SCALE).round() as u16
                    });
                }
            }
        }
        Ok(Self { cells, side })
    }
    pub(super) fn uv(&self, id: usize) -> Option<Point> {
        let [u, v] = self.cells[id];
        (u != EMPTY).then(|| [u as f64 / SCALE, v as f64 / SCALE])
    }
    pub(super) fn source(&self, id: usize) -> Option<usize> {
        self.uv(id).map(|[u, v]| {
            let at = |v: f64| ((v * self.side as f64) as usize).min(self.side - 1);
            at(1. - v) * self.side + at(u)
        })
    }
    // Transfer already-composited sparse ink once at its edit boundary. Later
    // strokes and erasers work normally against the new layout.
    pub(crate) fn sparse(&self, ids: &[i32], allowed: &[u8]) -> (Vec<i32>, Vec<usize>) {
        if ids.is_empty() {
            return Default::default();
        }
        let mut table = vec![0u32; self.cells.len()];
        for (i, &id) in ids.iter().enumerate() {
            table[id as usize] = i as u32 + 1;
        }
        let mut dest = Vec::new();
        let mut rows = Vec::new();
        for (id, &ok) in allowed.iter().enumerate() {
            if ok == 0 {
                continue;
            }
            if let Some(row) = self.source(id).map(|src| table[src]).filter(|&r| r != 0) {
                dest.push(id as i32);
                rows.push(row as usize - 1);
            }
        }
        (dest, rows)
    }
}
pub(super) fn bindings(
    changes: Vec<LayoutChange>,
    side: usize,
) -> Result<HashMap<String, Binding>> {
    let mut result = HashMap::<String, Binding>::new();
    let mut resolved: Option<Arc<Lookup>> = None;
    let mut destination: Option<Vec<Point>> = None;
    let mut previous = None;
    // Compose backwards, retaining continuous coordinates for the original
    // image even if a later packing operation rotates the island again.
    for change in changes.into_iter().rev() {
        let old = decode(&change.from)?;
        let new = decode(&change.to)?;
        let map = Arc::new(Lookup::new(&old, &new, side)?);
        let direct = destination
            .as_deref()
            .filter(|_| previous.as_ref() == Some(&change.to));
        let image = if let Some(corners) = direct {
            // Consecutive layouts have the same corner order. Go directly
            // to the final triangles without rounding intermediate texels.
            Arc::new(Lookup::new(&old, corners, side)?)
        } else if let Some(next) = resolved {
            destination = None;
            let mut combined = Vec::with_capacity(side * side);
            for i in 0..side * side {
                combined.push(next.source(i).map_or([EMPTY; 2], |j| map.cells[j]));
            }
            Arc::new(Lookup {
                cells: combined,
                side,
            })
        } else {
            destination = Some(new);
            Arc::clone(&map)
        };
        previous = Some(change.from);
        for boundary in change.layers {
            let layer = result.entry(boundary.id).or_default();
            if !boundary.mask_only {
                layer.image = Some(Arc::clone(&image));
            }
            if let Some(id) = boundary.mask {
                if layer
                    .mask
                    .as_ref()
                    .is_none_or(|(current, _)| *current == id)
                {
                    layer.mask = Some((id, Arc::clone(&image)));
                }
            }
            if boundary.strokes > 0 {
                layer.strokes.push((boundary.strokes, Arc::clone(&map)));
            }
            if boundary.paint > 0 {
                layer.paint.push((boundary.paint, Arc::clone(&map)));
            }
        }
        resolved = Some(image);
    }
    for item in result.values_mut() {
        item.strokes.reverse();
        item.paint.reverse();
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mirrored_island_keeps_v_orientation_and_clips_sparse_paint() {
        let dst = [[0., 1.], [1., 1.], [0., 0.]];
        let src = dst.map(|[u, v]| [1. - u, v]);
        let map = Lookup::new(&src, &dst, 4).unwrap();
        assert_eq!(map.source(0), Some(3));
        assert_eq!(map.source(4), Some(7));
        assert_eq!(map.source(15), None);
        let mut allowed = [1; 16];
        allowed[4] = 0;
        assert_eq!(map.sparse(&[2, 3, 7], &allowed), (vec![0, 1], vec![1, 0]));
        assert!(Lookup::new(&src, &[], 4).is_err());
    }
}
