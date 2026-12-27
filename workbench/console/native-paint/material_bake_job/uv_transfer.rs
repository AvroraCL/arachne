//! Pull authored samples through corresponding triangle corners. The input
//! pictures and stroke lists stay editable. Each paint revision remembers how
//! many strokes existed before that change of coordinates.
mod channels;
pub(super) use channels::{ChannelUvs, MapSource};
mod history;
mod tile;
pub use tile::prepare_uv_tile;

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
#[derive(Deserialize, PartialEq)]
struct Boundary {
    id: String,
    #[serde(default)]
    mask_only: bool,
    map_sources: Option<HashMap<String, String>>,
    #[serde(skip)]
    selected_maps: u8,
    mask: Option<String>,
    strokes: usize,
    paint: usize,
}
#[derive(Default)]
pub(super) struct Binding {
    pub image: Option<Arc<Lookup>>,
    pub maps: Vec<(u8, Arc<Lookup>)>,
    pub mask: Option<Arc<Lookup>>,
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
const LIMIT: u64 = 128 << 20;
fn decode(data: &str) -> Result<Vec<Point>> {
    let packed = STANDARD.decode(data)?;
    let mut raw = Vec::new();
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
// Accept only whole triangles on a single legal UDIM. The centroid
// resolves vertices exactly on the page boundary without a tolerance.
fn face_page(face: [Point; 3]) -> Option<u32> {
    let u = face.map(|xy| xy[0]);
    let v = face.map(|xy| 1. - xy[1]);
    let axis = |p: [f64; 3], max: f64| {
        let start = (p.iter().sum::<f64>() / 3.).floor();
        ((0.0..max).contains(&start) && p.iter().all(|x| (start..=start + 1.).contains(x)))
            .then_some(start as u32)
    };
    let tile = 1001 + axis(u, 10.)? + 10 * axis(v, 100.)?;
    (tile <= 1999).then_some(tile)
}
fn edge(a: Point, b: Point, p: Point) -> f64 {
    (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])
}
// Share the exact same texel-center and edge decisions between projection
// and the stationary-face protection used by free UV edits.
fn visit_face(
    to: &[Point],
    side: usize,
    mut emit: impl FnMut(usize, [f64; 3]) -> Result<()>,
) -> Result<()> {
    let s = side as f64;
    let [a, b, c] = [0, 1, 2].map(|i| [to[i][0] * s - 0.5, (1. - to[i][1]) * s - 0.5]);
    let det = edge(a, b, c);
    if det.abs() < 1e-12 {
        return Ok(());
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
            emit(y * side + x, [u, v, w])?;
        }
    }
    Ok(())
}
impl Lookup {
    fn new(src: &[Point], dst: &[Point], side: usize) -> Result<Self> {
        Self::mapped(src, dst, side, |_, _, _, _| Ok(()))
    }
    fn mapped(
        src: &[Point],
        dst: &[Point],
        side: usize,
        mut check: impl FnMut(usize, [f64; 3], [u16; 2], [u16; 2]) -> Result<()>,
    ) -> Result<Self> {
        if src.len() != dst.len() {
            return Err("UV 对应表面数不匹配".into());
        }
        let mut cells = vec![[EMPTY; 2]; side * side];
        for (from, to) in src.chunks_exact(3).zip(dst.chunks_exact(3)) {
            visit_face(to, side, |index, weights @ [u, v, w]| {
                let next = [0, 1].map(|j| {
                    let value = u * from[0][j] + v * from[1][j] + w * from[2][j];
                    (value.clamp(0., 1.) * SCALE).round() as u16
                });
                check(index, weights, cells[index], next)?;
                cells[index] = next;
                Ok(())
            })?;
        }
        Ok(Self { cells, side })
    }
    pub(super) fn uv(&self, id: usize) -> Option<Point> {
        let [u, v] = self.cells[id];
        (u != EMPTY).then(|| [u as f64 / SCALE, v as f64 / SCALE])
    }
    pub(super) fn source(&self, id: usize) -> Option<usize> {
        let [u, v] = self.cells[id];
        if u == EMPTY {
            return None;
        }
        // Maps store normalized coordinates on a 0..=65534 grid. Integer
        // division preserves floor at texel boundaries, including flipped V.
        let at = |q: u16| (q as usize * self.side / (EMPTY - 1) as usize).min(self.side - 1);
        Some(at(EMPTY - 1 - v) * self.side + at(u))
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
pub(super) struct Usage {
    pub maps: Vec<MapSource>,
    pub image: bool,
    pub mask: Option<String>,
    pub strokes: bool,
    pub paint: bool,
}

// Keep the earliest applicable image boundary, but leave every stroke boundary
// in order. A replacement mask must not inherit the mapping of a different asset.
fn select(changes: &mut [LayoutChange], mut uses: HashMap<String, Usage>) {
    let mut latest = HashMap::new();
    for (index, change) in changes.iter().enumerate() {
        for boundary in &change.layers {
            if !boundary.mask_only {
                if let Some(usage) = uses.get_mut(&boundary.id) {
                    for map in &mut usage.maps {
                        map.consider(index, boundary.map_sources.as_ref());
                    }
                }
            }
            if let Some(mask) = &boundary.mask {
                latest.insert(&boundary.id, mask);
            }
        }
    }
    for (id, usage) in &mut uses {
        if latest.get(id).copied() != usage.mask.as_ref() {
            usage.mask = None;
        }
    }
    for (index, change) in changes.iter_mut().enumerate() {
        change.layers.retain_mut(|boundary| {
            let Some(usage) = uses.get_mut(&boundary.id) else {
                return false;
            };
            if !boundary.mask_only {
                boundary.selected_maps = MapSource::selected(&usage.maps, index);
                boundary.mask_only =
                    !std::mem::take(&mut usage.image) && boundary.selected_maps == 0;
            }
            if boundary.mask.is_some() && boundary.mask == usage.mask {
                usage.mask = None;
            } else {
                boundary.mask = None;
            }
            if !usage.strokes {
                boundary.strokes = 0;
            }
            if !usage.paint {
                boundary.paint = 0;
            }
            !boundary.mask_only
                || boundary.mask.is_some()
                || boundary.strokes > 0
                || boundary.paint > 0
        });
    }
}

// Normalize before deciding whether this material needs a surface projection.
// This is a transient bake input only. Saved project history stays intact.
pub(super) fn read_history<'de, D: serde::Deserializer<'de>>(
    input: D,
) -> std::result::Result<Vec<LayoutChange>, D::Error> {
    history::reduce(Vec::deserialize(input)?).map_err(serde::de::Error::custom)
}

pub(super) fn bindings(
    mut changes: Vec<LayoutChange>,
    side: usize,
    uses: HashMap<String, Usage>,
) -> Result<HashMap<String, Binding>> {
    select(&mut changes, uses);
    let mut result = HashMap::<String, Binding>::new();
    let mut resolved: Option<Arc<Lookup>> = None;
    let mut destination: Option<Vec<Point>> = None;
    let mut previous = None;
    // A discontinuous history needs its intermediate projections for composition.
    let linked = changes.windows(2).all(|pair| pair[0].to == pair[1].from);
    for change in changes.into_iter().rev() {
        let old = decode(&change.from)?;
        let new = decode(&change.to)?;
        if old.len() != new.len() {
            return Err("UV 对应表面数不匹配".into());
        }
        let need_image = !linked
            || change
                .layers
                .iter()
                .any(|b| !b.mask_only || b.mask.is_some());
        let need_map = !linked
            || change.layers.iter().any(|b| b.strokes > 0 || b.paint > 0)
            || (need_image && previous.is_none());
        let map = need_map
            .then(|| Lookup::new(&old, &new, side).map(Arc::new))
            .transpose()?;
        let direct = destination
            .as_deref()
            .filter(|_| previous.as_ref() == Some(&change.to));
        let image = if previous.is_none() {
            destination = Some(new);
            map.clone()
        } else if !need_image {
            None
        } else if let Some(corners) = direct {
            // Jump to the final triangles without rounding intermediate texels.
            Some(Arc::new(Lookup::new(&old, corners, side)?))
        } else {
            destination = None;
            let next = resolved
                .as_ref()
                .expect("disconnected layouts retain every projection");
            let map = map
                .as_ref()
                .expect("disconnected layouts retain every step");
            let cells = (0..side * side)
                .map(|i| next.source(i).map_or([EMPTY; 2], |j| map.cells[j]))
                .collect();
            Some(Arc::new(Lookup { cells, side }))
        };
        previous = Some(change.from);
        for boundary in change.layers {
            let layer = result.entry(boundary.id).or_default();
            if !boundary.mask_only {
                if boundary.selected_maps != 0 {
                    layer
                        .maps
                        .push((boundary.selected_maps, image.clone().expect("map lookup")));
                }
                layer.image = image.clone();
            }
            if boundary.mask.is_some() {
                layer.mask = image.clone();
            }
            if boundary.strokes > 0 {
                layer
                    .strokes
                    .push((boundary.strokes, map.clone().expect("stroke mapping")));
            }
            if boundary.paint > 0 {
                layer
                    .paint
                    .push((boundary.paint, map.clone().expect("paint mapping")));
            }
        }
        resolved = if linked { None } else { image };
    }
    for item in result.values_mut() {
        item.strokes.reverse();
        item.paint.reverse();
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::super::mask_strokes::{MaskStroke, Rectangle, TileCoordinates};
    use super::*;
    use crate::mask_replay::MaskHistory;
    use serde_json::json;

    #[test]
    fn nearest_texel_matches_continuous_uv_at_all_supported_resolutions() {
        let cells: Vec<_> = (0..EMPTY).map(|q| [q, q]).collect();
        for side in [256, 512, 4096] {
            let lookup = Lookup {
                cells: cells.clone(),
                side,
            };
            let at = |t: f64| ((t * side as f64) as usize).min(side - 1);
            for id in 0..cells.len() {
                let [u, v] = lookup.uv(id).unwrap();
                assert_eq!(lookup.source(id), Some(at(1. - v) * side + at(u)));
            }
        }
    }

    #[test]
    fn rectangle_tile_reuses_only_identical_histories_and_masks_invalid_destinations() {
        let stroke = json!({"uv":true,"rect":[0.,0.,0.5,1.],"value":0.75,"opacity":0.5});
        let strokes: Vec<MaskStroke> = serde_json::from_value(json!([stroke])).unwrap();
        let rect = Rectangle::single(&strokes, 4).unwrap().unwrap();
        let tri = [[0., 1.], [1., 1.], [0., 0.]];
        let flip = tri.map(|[u, v]| [1. - u, v]);
        let map = Arc::new(Lookup::new(&flip, &tri, 4).unwrap());
        let mut cache = TileCoordinates::default();
        let allowed = [1, 0, 1, 1];
        let layers = [(1, map.clone())];
        let rows = [0, 1, 2, 3];
        for changes in [&layers[..], &layers, &[], &layers] {
            let xy = cache.coordinates(4, 4, &allowed, changes);
            let expected = if changes.is_empty() {
                [0.5, 0.25, 0.25, 0.25]
            } else {
                [0.25, 0.25, 0.5, 0.25]
            };
            assert_eq!(rect.coverage(xy, &rows, 0.25), expected);
        }
        let mut feathered = stroke;
        feathered["feather"] = json!(2);
        assert!(
            Rectangle::single(&[serde_json::from_value(feathered).unwrap()], 4)
                .unwrap()
                .is_none()
        );
    }

    #[test]
    fn sparse_transfer_can_resume_paint_without_losing_opacity() {
        let mut history = MaskHistory::new(16);
        history.append(vec![1, 3], vec![0.0, 0.5], 0.75);
        let moved = history
            .finish()
            .unwrap()
            .transfer(|_| (vec![4, 5, 7], vec![1, 0, 1]));
        assert_eq!(moved.samples().ids, [4, 7]);
        let mut history = MaskHistory::resume(16, moved);
        history.append(vec![4], vec![0.5], 0.0);
        let pixels = history.finish().unwrap();
        let mask = pixels.samples();
        assert_eq!(mask.ids, [4, 7]);
        assert_eq!(mask.alpha, [0.75, 0.5]);
        assert_eq!(mask.value, [0.1875, 0.375]);
    }

    #[test]
    fn layers_share_only_their_active_image_and_mask_sources() {
        let mut changes: Vec<LayoutChange> = serde_json::from_value(json!([
            {"from":"a","to":"b","layers":[
                {"id":"x","mask":"old","paint":1,"strokes":1},
                {"id":"hidden","paint":2,"strokes":3}]},
            {"from":"b","to":"c","layers":[
                {"id":"x","mask":"new","paint":3,"strokes":2}]}
        ]))
        .unwrap();
        let usage = Usage {
            maps: Vec::new(),
            image: true,
            mask: Some("new".into()),
            strokes: true,
            paint: false,
        };
        select(&mut changes, HashMap::from([("x".into(), usage)]));
        assert_eq!(changes[0].layers.len(), 1);
        let first = &changes[0].layers[0];
        let last = &changes[1].layers[0];
        assert!(!first.mask_only && first.mask.is_none());
        assert!(last.mask_only && last.mask.as_deref() == Some("new"));
        assert_eq!([first.paint, last.paint], [0, 0]);
        assert_eq!([first.strokes, last.strokes], [1, 2]);
    }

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
