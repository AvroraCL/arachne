//! Grayscale raster backing for editable image masks. The bitmap is stored
//! top-down, in its original pixel dimensions, with no color transform.
//! Query through the same inverse transforms as authored gradients and
//! brush strokes. Full-frame masks only need one byte per source sample.
use super::{texel, DocumentMask, MaskProjection, MaskWarpStep, DEFAULT_MASK_SPACE};
use crate::document_png;
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::Value;
use std::path::PathBuf;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Clone, Copy, Default, Deserialize)]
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

pub(crate) struct Bitmap {
    pixels: Vec<u8>,
    size: [usize; 2],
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

    pub(crate) fn open(raw: &Value, assets: &IndexMap<String, PathBuf>) -> Result<Option<Self>> {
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
        let mut reader = document_png::open_raster(assets.get(asset).ok_or("图层缺少蒙版底图")?)?;
        let (w, h) = reader.info().size();
        let pixels = Self::decode(&mut reader, channel, false)?;
        Ok(Some(Self {
            pixels,
            size: [w as usize, h as usize],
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
        let [w, h] = self.size;
        let pos = |value: f64, len: usize| {
            let f = (value * len as f64 - 0.5).clamp(0., (len - 1) as f64);
            let a = f as usize;
            (a, (a + 1).min(len - 1), (f - a as f64) as f32)
        };
        let (x, x1, tx) = pos((u - left) / (right - left), w);
        let (y, y1, ty) = pos((v - top) / (bottom - top), h);
        let row = |y: usize| {
            let base = y * w;
            let a = f32::from(self.pixels[base + x]);
            a + (f32::from(self.pixels[base + x1]) - a) * tx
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
