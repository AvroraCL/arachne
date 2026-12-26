//! Grayscale raster backing for editable image masks. The bitmap is stored
//! top-down, in its original pixel dimensions, with no color transform.
//! Query through the same inverse transforms as authored gradients and
//! brush strokes. Full-frame masks only need one byte per source sample.
use super::{texel, DocumentMask, MaskProjection, MaskWarpStep, DEFAULT_MASK_SPACE};
use crate::document_png;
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

pub(crate) struct Bitmap {
    plane: Arc<Plane>,
    rect: [f64; 4],
    inverted: bool,
}

impl Bitmap {
    // Read once per raster. Data channels bypass the working-space transfer.
    // PSD export and brush replay must agree even for transparent color pixels.
    fn decode(
        reader: &mut document_png::RasterReader,
        channel: Channel,
        invert: bool,
    ) -> Result<Vec<u8>> {
        let info = reader.info();
        if !(1..=8192).contains(&info.width)
            || !(1..=8192).contains(&info.height)
            || info.animation_control.is_some()
        {
            return Err("蒙版底图须为 1 至 8192 像素的静态 PNG".into());
        }
        let xor = if invert { 255 } else { 0 };
        Ok(
            document_png::read_png_pixels(reader, false, |p| [channel.coverage(p) ^ xor])?
                .into_flattened(),
        )
    }

    pub(crate) fn original(
        reader: &mut document_png::RasterReader,
        raster: &Value,
    ) -> Result<Vec<u8>> {
        let record = Record::deserialize(raster)?;
        Self::decode(reader, record.channel, record.inverted)
    }

    pub(crate) fn open(
        raw: &Value,
        assets: &IndexMap<String, PathBuf>,
        cache: Option<&std::cell::RefCell<BitmapCache>>,
    ) -> Result<Option<Self>> {
        let Some(value) = raw.get("maskRaster") else {
            return Ok(None);
        };
        let Record {
            asset,
            rect,
            inverted,
            channel,
        } = Record::deserialize(value)?;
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
            let mut reader = document_png::open_raster(path)?;
            let (w, h) = reader.info().size();
            let pixels = Self::decode(&mut reader, channel, false)?;
            let plane = Arc::new(Plane {
                pixels,
                size: [w as usize, h as usize],
            });
            if let Some(cache) = cache {
                let mut cache = cache.borrow_mut();
                if let Some(remaining) = cache.remaining.checked_sub(plane.pixels.len()) {
                    cache.planes.insert(key, Arc::clone(&plane));
                    cache.remaining = remaining;
                }
            }
            plane
        };
        Ok(Some(Self {
            plane,
            rect,
            inverted,
        }))
    }

    #[inline]
    fn sample(&self, (u, v): (f64, f64), outside: f32) -> f32 {
        let [left, top, right, bottom] = self.rect;
        if !(left..right).contains(&u) || !(top..bottom).contains(&v) {
            return outside;
        }
        let [w, h] = self.plane.size;
        let pos = |value: f64, len: usize| {
            let f = (value * len as f64 - 0.5).clamp(0., (len - 1) as f64);
            let a = f as usize;
            (a, (a + 1).min(len - 1), (f - a as f64) as f32)
        };
        let (x, x1, tx) = pos((u - left) / (right - left), w);
        let (y, y1, ty) = pos((v - top) / (bottom - top), h);
        let row = |y: usize| {
            let base = y * w;
            let a = f32::from(self.plane.pixels[base + x]);
            a + (f32::from(self.plane.pixels[base + x1]) - a) * tx
        };
        let a = row(y);
        let value = (a + (row(y1) - a) * ty) / 255.;
        if self.inverted {
            1. - value
        } else {
            value
        }
    }

    // Same lifetime and bounds as DocumentMask::replay. No editable layer
    // metadata needs to cross the external drawing-mask ABI.
    pub(super) unsafe fn fill(
        &self,
        plan: &DocumentMask,
        steps: &[MaskWarpStep],
        query: impl Fn(usize) -> isize,
        output: &mut [f32],
    ) {
        if steps.is_empty() && plan.current == DEFAULT_MASK_SPACE {
            let side = plan.grid[0];
            for (index, weight) in output.iter_mut().enumerate() {
                let id = query(index) as usize;
                *weight = self.sample(texel(plan.grid, id % side, id / side), plan.base);
            }
        } else {
            let mut projection =
                unsafe { MaskProjection::new(plan.grid, plan.current, DEFAULT_MASK_SPACE, steps) };
            projection.coordinates((0..output.len()).map(query), |i, uv| {
                output[i] = self.sample(uv, plan.base)
            });
        }
    }
}

/// Rust-only descriptor for the duration of the drawing callback. Older
/// callers continue to pass identical DocumentMask and DrawingMask records.
pub(super) struct BitmapPlan<'a> {
    pub(super) plan: &'a DocumentMask,
    pub(super) bitmap: &'a Bitmap,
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
        let open = |layer| Bitmap::open(layer, &assets, Some(&cache)).map(Option::unwrap);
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
        assert!(Bitmap::open(&layer, &assets, None).is_err());
        Ok(())
    }
}
