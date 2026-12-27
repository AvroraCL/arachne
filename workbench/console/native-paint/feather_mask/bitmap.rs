//! Grayscale raster backing for editable image masks. The bitmap is stored
//! top-down, in its original pixel dimensions, with no color transform.
//! Query through the same inverse transforms as authored gradients and
//! brush strokes. Keep exactly one or two bytes per source sample.
use super::{texel, DocumentMask, MaskProjection, MaskWarpStep, DEFAULT_MASK_SPACE};
use crate::document_png::{self, tile_cache};
mod grid;
mod wide;
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::Value;
use std::{collections::HashMap, path::PathBuf, sync::Arc};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Clone, Copy, Default, Deserialize, Eq, Hash, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Channel {
    #[default]
    Gray,
    Alpha,
}

impl Channel {
    fn coverage(self, [r, g, b, a]: [u8; 4]) -> u8 {
        match self {
            Self::Alpha => a,
            Self::Gray => {
                let gray = u16::from(document_png::luma_byte([r, g, b]));
                ((gray * u16::from(a) + 127) / 255) as u8
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Record<'a> {
    asset: &'a str,
    rect: [f64; 4],
    #[serde(default)]
    channel: Channel,
    #[serde(default)]
    inverted: bool,
}

struct Plane {
    pixels: Vec<u8>,
    wide: bool,
    size: [usize; 2],
}

/// Immutable planes shared by every tile in one export. Keep the source
/// channel in the key, but apply each layer's own placement and inversion.
/// When the budget fills, read additional masks on demand without evicting
/// the first planes on every tile of a larger-than-memory document.
pub(crate) struct BitmapCache {
    remaining: usize,
    planes: HashMap<(usize, Channel), Arc<Plane>>,
}

impl BitmapCache {
    pub(crate) fn new() -> Self {
        let mib = (crate::capacity::memory_mib() / 128).clamp(64, 256);
        Self {
            remaining: mib << 20,
            planes: HashMap::new(),
        }
    }
}

pub(crate) struct Bitmap(Backing);

enum Backing {
    Full(Full),
    Grid(Vec<f32>),
}

struct Full {
    plane: Arc<Plane>,
    rect: [f64; 4],
    inverted: bool,
}

impl Bitmap {
    // Read once per raster. Data channels bypass the working-space transfer.
    // PSD export and brush replay must agree even for transparent color pixels.
    fn decode<const N: usize>(
        reader: &mut document_png::RasterReader,
        channel: Channel,
        invert: bool,
    ) -> Result<Vec<[u8; N]>> {
        let info = reader.info();
        if !(1..=8192).contains(&info.width)
            || !(1..=8192).contains(&info.height)
            || info.animation_control.is_some()
        {
            return Err("蒙版底图须为 1 至 8192 像素的静态 PNG".into());
        }
        if N == 2 && reader.output_color_type().1 == png::BitDepth::Sixteen {
            return wide::read(reader, channel, invert);
        }
        let xor = if invert { 255 } else { 0 };
        // Repeating a byte expands 8-bit codes to their exact 16-bit value.
        Ok(document_png::read_png_pixels(reader, false, |p| {
            [channel.coverage(p) ^ xor; N]
        })?)
    }

    pub(crate) fn original_samples<const N: usize>(
        reader: &mut document_png::RasterReader,
        raster: &Value,
    ) -> Result<Vec<[u8; N]>> {
        let record = Record::deserialize(raster)?;
        Self::decode(reader, record.channel, record.inverted)
    }

    #[cfg(test)]
    pub(crate) fn original(
        reader: &mut document_png::RasterReader,
        raster: &Value,
    ) -> Result<Vec<u8>> {
        Ok(Self::original_samples::<1>(reader, raster)?.into_flattened())
    }

    pub(crate) fn open(
        raw: &Value,
        assets: &IndexMap<String, PathBuf>,
        cache: Option<&std::cell::RefCell<BitmapCache>>,
        mask: Option<&super::AuthoredMask>,
    ) -> Result<Option<Self>> {
        let Some(value) = raw.get("maskRaster") else {
            return Ok(None);
        };
        let record = Record::deserialize(value)?;
        let Record {
            asset,
            rect,
            inverted,
            channel,
        } = record;
        if !rect.iter().all(|x| x.is_finite() && x.abs() <= 32.0)
            || rect[0] >= rect[2]
            || rect[1] >= rect[3]
        {
            return Err("位图蒙版的范围无效".into());
        }
        // The immutable asset map lives as long as this document's canvas.
        let (index, _, path) = assets.get_full(asset).ok_or("图层缺少蒙版底图")?;
        let key = (index, channel);
        let cached = cache.and_then(|c| c.borrow().planes.get(&key).cloned());
        let plane = if let Some(plane) = cached {
            plane
        } else {
            // Leave room for the pan cache's 64px margin on both sides
            // without exceeding the inverse-coordinate scratch limit.
            let local = cache.is_none()
                && mask.is_some_and(|m| {
                    m.grid[0] <= 512
                        && m.grid[0] < m.grid[1]
                        && (m.warps.is_empty() || (m.grid[0] <= 384 && m.warps.len() <= 64))
                });
            let (mut reader, stamp) = tile_cache::open(path, local)?;
            let (w, h) = reader.info().size();
            let wide = reader.output_color_type().1 == png::BitDepth::Sixteen;
            if let Some(mask) = mask.filter(|mask| {
                // A projected tap needs a pair of f64 coordinates, its
                // row-bin index and f32 coverage. Only precompute large
                // grids when this costs less than the source plane.
                let side = mask.grid[0];
                let minimum = if !mask.warps.is_empty() && side > 512 && !wide {
                    32
                } else {
                    16
                };
                cache.is_none()
                    && (1..=8192).contains(&w)
                    && (1..=8192).contains(&h)
                    && reader.info().animation_control.is_none()
                    && !reader.info().interlaced
                    && w as usize * h as usize >= minimum * side.pow(2)
                    // Smooth solvers depend on the previous sample in each
                    // replay band, so keep their original query order.
                    && mask.warps.iter().all(|step| {
                        step.inverse.knots == [0; 2] && step.forward.knots == [0; 2]
                    })
            }) {
                let stamp = stamp.filter(|_| w * h >= 512 * 512);
                let key = tile_cache::MaskKey {
                    resolution: mask.grid[1],
                    // Match the complete history, including intermediate
                    // coordinate spaces, even if two final warps look alike.
                    warps: if stamp.is_some() && !mask.warps.is_empty() {
                        serde_json::to_vec(&raw["maskWarpSteps"])?.into_boxed_slice()
                    } else {
                        Box::default()
                    },
                    current: mask.current,
                    rect,
                    alpha: channel == Channel::Alpha,
                    inverted,
                    base: mask.base as f32,
                };
                let samples = tile_cache::mask(stamp, mask.grid, key, |grid| {
                    grid::read(&mut reader, mask, grid, record)
                })?;
                return Ok(Some(Self(Backing::Grid(samples))));
            }
            let pixels = if wide {
                Self::decode::<2>(&mut reader, channel, false)?.into_flattened()
            } else {
                Self::decode::<1>(&mut reader, channel, false)?.into_flattened()
            };
            let plane = Arc::new(Plane {
                pixels,
                wide,
                size: [w as usize, h as usize],
            });
            if let Some(cache) = cache {
                let mut cache = cache.borrow_mut();
                // An 8K/16-bit plane is 128 MiB. Keep a single such plane
                // instead of decoding the entire PNG again for every tile.
                if wide && cache.planes.is_empty() {
                    cache.remaining = cache.remaining.max(plane.pixels.len());
                }
                if let Some(remaining) = cache.remaining.checked_sub(plane.pixels.len()) {
                    cache.planes.insert(key, Arc::clone(&plane));
                    cache.remaining = remaining;
                }
            }
            plane
        };
        Ok(Some(Self(Backing::Full(Full {
            plane,
            rect,
            inverted,
        }))))
    }
}

#[inline]
fn taps(value: f64, len: usize) -> (usize, usize, f32) {
    let f = (value * len as f64 - 0.5).clamp(0., (len - 1) as f64);
    let a = f as usize;
    (a, (a + 1).min(len - 1), (f - a as f64) as f32)
}

impl Full {
    #[inline]
    fn sample(&self, (u, v): (f64, f64), outside: f32) -> f32 {
        let [left, top, right, bottom] = self.rect;
        if !(left..right).contains(&u) || !(top..bottom).contains(&v) {
            return outside;
        }
        let [w, h] = self.plane.size;
        let (x, x1, tx) = taps((u - left) / (right - left), w);
        let (y, y1, ty) = taps((v - top) / (bottom - top), h);
        let read = |i: usize| {
            let p = &self.plane.pixels;
            if self.plane.wide {
                f32::from(u16::from_be_bytes([p[i * 2], p[i * 2 + 1]]))
            } else {
                f32::from(p[i])
            }
        };
        let row = |y: usize| {
            let base = y * w;
            let a = read(base + x);
            a + (read(base + x1) - a) * tx
        };
        let a = row(y);
        let value = (a + (row(y1) - a) * ty) / if self.plane.wide { 65535. } else { 255. };
        if self.inverted {
            1. - value
        } else {
            value
        }
    }
}

impl Bitmap {
    // Same lifetime and bounds as DocumentMask::replay. No editable layer
    // metadata needs to cross the external drawing-mask ABI.
    pub(super) unsafe fn fill(
        &self,
        plan: &DocumentMask,
        steps: &[MaskWarpStep],
        query: impl Fn(usize) -> isize,
        output: &mut [f32],
    ) {
        let full = match &self.0 {
            Backing::Grid(values) => {
                for (index, weight) in output.iter_mut().enumerate() {
                    *weight = values[query(index) as usize];
                }
                return;
            }
            Backing::Full(full) => full,
        };
        if steps.is_empty() && plan.current == DEFAULT_MASK_SPACE {
            let side = plan.grid[0];
            for (index, weight) in output.iter_mut().enumerate() {
                let id = query(index) as usize;
                *weight = full.sample(texel(plan.grid, id % side, id / side), plan.base);
            }
        } else {
            let mut projection =
                unsafe { MaskProjection::new(plan.grid, plan.current, DEFAULT_MASK_SPACE, steps) };
            projection.coordinates((0..output.len()).map(query), |i, uv| {
                output[i] = full.sample(uv, plan.base)
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::{cell::RefCell, fs};

    #[test]
    fn tile_cache_shares_placement_but_separates_channels_and_honors_budget() -> Result<()> {
        let info = document_png::document_png_info(1, 1, png::ColorType::Rgba, 0, &[]);
        let bytes = document_png::encode(info, false, |_| &[255, 0, 0, 128])?;
        let path = std::env::temp_dir().join(format!("mask-{}.png", uuid::Uuid::new_v4()));
        fs::write(&path, bytes)?;
        let assets = IndexMap::from([("source".into(), path.clone())]);
        let cache = RefCell::new(BitmapCache {
            remaining: 1,
            planes: HashMap::new(),
        });
        let layer = json!({"maskRaster":{"asset":"source","rect":[0.,0.,1.,1.]}});
        let mut copy = layer.clone();
        copy["maskRaster"]["inverted"] = json!(true);
        copy["maskRaster"]["rect"] = json!([0.5, 0., 1., 1.]);
        let mut alpha = layer.clone();
        alpha["maskRaster"]["channel"] = json!("alpha");
        let open = |layer| {
            Bitmap::open(layer, &assets, Some(&cache), None).map(|b| match b.unwrap().0 {
                Backing::Full(full) => full,
                Backing::Grid(_) => unreachable!(),
            })
        };
        let first = open(&layer)?;
        let alternate = open(&alpha)?;
        fs::remove_file(path)?;
        let placed = open(&copy)?;
        assert!(Arc::ptr_eq(&first.plane, &placed.plane));
        assert_eq!(cache.borrow().remaining, 0);
        assert_eq!(cache.borrow().planes.len(), 1);
        assert_eq!(first.plane.pixels, [38]);
        assert_eq!(alternate.plane.pixels, [128]);
        assert_eq!(placed.sample((0.25, 0.5), 0.), 0.);
        assert_eq!(placed.sample((0.75, 0.5), 0.), 1. - 38. / 255.);
        assert!(open(&alpha).is_err());
        assert!(Bitmap::open(&layer, &assets, None, None).is_err());
        Ok(())
    }
}
