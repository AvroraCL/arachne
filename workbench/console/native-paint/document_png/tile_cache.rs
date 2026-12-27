//! Bounded, worker-local cache of decoded source rectangles for canvas panning.
//! Source colors and raw bitmap mask taps share one LRU and one byte limit.
//! Brush replay, feather, density and layer effects still run on every request.
use super::{open_png, placed_image_pixels, RasterReader};
use crate::file_stamp::{file_stamp, FileStamp};
use std::cell::RefCell;
use std::collections::VecDeque;
use std::fs::File;
use std::io::BufReader;
use std::path::Path;
use std::sync::Arc;

type Pixels = Arc<Vec<[f32; 4]>>;
type Rect = [usize; 4];
pub(crate) const MAX_BYTES: usize = 32 << 20;
const MAX_ENTRIES: usize = 64;

#[derive(PartialEq)]
pub(crate) struct MaskKey {
    pub resolution: usize,
    pub warps: Box<[u8]>,
    pub current: [f64; 6],
    pub rect: [f64; 4],
    pub alpha: bool,
    pub inverted: bool,
    pub base: f32,
}

enum Plane {
    Color {
        space: String,
        authored: bool,
        pixels: Pixels,
    },
    Coverage {
        key: MaskKey,
        samples: Vec<f32>,
    },
}
impl Plane {
    fn cost(&self) -> usize {
        match self {
            Self::Color { pixels, .. } => pixels.capacity() * size_of::<[f32; 4]>(),
            Self::Coverage { key, samples } => {
                samples.capacity() * size_of::<f32>() + key.warps.len()
            }
        }
    }
}

struct Entry {
    stamp: FileStamp,
    rect: Rect,
    plane: Plane,
    touched: bool,
}

#[derive(Default)]
struct Cache {
    entries: VecDeque<Entry>,
    bytes: usize,
    limit: usize,
}

thread_local! {
    static CACHE: RefCell<Cache> = RefCell::default();
}

impl Cache {
    fn find<T>(
        &mut self,
        stamp: &FileStamp,
        [x, y, w, h]: Rect,
        read: impl Fn(&Plane, [usize; 3]) -> Option<T>,
    ) -> Option<T> {
        for i in (0..self.entries.len()).rev() {
            let entry = &self.entries[i];
            let [a, b, cw, ch] = entry.rect;
            if entry.stamp == *stamp && x >= a && y >= b && x + w <= a + cw && y + h <= b + ch {
                if let Some(value) = read(&entry.plane, [a, b, cw]) {
                    let mut entry = self.entries.remove(i)?;
                    entry.touched = true;
                    self.entries.push_back(entry);
                    return Some(value);
                }
            }
        }
        None
    }

    fn insert(&mut self, stamp: FileStamp, rect: Rect, plane: Plane) {
        let bytes = plane.cost();
        if bytes <= self.limit && self.reserve(bytes) {
            self.entries.push_back(Entry {
                stamp,
                rect,
                plane,
                touched: true,
            });
            self.bytes += bytes;
        }
    }

    fn reserve(&mut self, extra: usize) -> bool {
        while self.bytes + extra > self.limit || (extra > 0 && self.entries.len() >= MAX_ENTRIES) {
            // A stack larger than the budget must not evict every layer
            // just drawn, otherwise the same stack misses on every frame.
            if self.entries.front().is_some_and(|entry| entry.touched) {
                return false;
            }
            let Some(entry) = self.entries.pop_front() else {
                break;
            };
            self.bytes -= entry.plane.cost();
        }
        true
    }
}

pub(crate) fn set_limit(limit: u64) -> usize {
    CACHE.with_borrow_mut(|cache| {
        for entry in &mut cache.entries {
            entry.touched = false;
        }
        cache.limit = limit.min(MAX_BYTES as u64) as usize;
        cache.reserve(0);
        cache.bytes
    })
}

/// Borrow part of this worker's existing budget for decoded brush paths.
/// Active image sources cannot be displaced by another layer in this frame.
pub(crate) fn resize(limit: usize) -> bool {
    CACHE.with_borrow_mut(|cache| {
        let old = cache.limit;
        cache.limit = limit.min(MAX_BYTES);
        if cache.reserve(0) {
            return true;
        }
        cache.limit = old;
        false
    })
}

pub(crate) fn open(
    path: &Path,
    local: bool,
) -> Result<(RasterReader, Option<FileStamp>), png::DecodingError> {
    let file = File::open(path)?;
    // Match an already open handle, not the path. If identity cannot be
    // established, fall back to the normal uncached decoder.
    let stamp = if local && CACHE.with_borrow(|cache| cache.limit > 0) {
        file_stamp(&file).ok()
    } else {
        None
    };
    Ok((open_png(BufReader::new(file))?, stamp))
}

fn padded([width, height]: [usize; 2], [x, y, w, h]: Rect) -> (Rect, usize) {
    // Inflate PNG just once for a short drag. Never turn an off-canvas
    // validation pixel into a large prefetch, or cache a giant zoomed-out layer.
    let margin = if w.min(h) <= 1 { 0 } else { 64 };
    let a = x.saturating_sub(margin);
    let b = y.saturating_sub(margin);
    let cw = (x + w).saturating_add(margin).min(width) - a;
    let ch = (y + h).saturating_add(margin).min(height) - b;
    let bytes = cw.saturating_mul(ch).saturating_mul(size_of::<[f32; 4]>());
    ([a, b, cw, ch], bytes)
}

// For warped windows there is also a sequential decoder. Avoid allocating
// a full float crop if the current budget can't retain it between requests.
pub(crate) fn fits_color(size: [usize; 2], rect: Rect) -> bool {
    let (_, bytes) = padded(size, rect);
    CACHE.with_borrow(|cache| bytes <= cache.limit / 2)
}

pub(crate) fn read(
    reader: RasterReader,
    stamp: Option<FileStamp>,
    space: &str,
    authored: bool,
    rect @ [x, y, w, h]: Rect,
) -> Result<(Pixels, [usize; 3]), Box<dyn std::error::Error>> {
    let Some(stamp) = stamp else {
        return Ok((
            Arc::new(placed_image_pixels(reader, space, authored, rect)?),
            [x, y, w],
        ));
    };
    let width = reader.info().width as usize;
    let height = reader.info().height as usize;
    if w == 0 || h == 0 || w > width.saturating_sub(x) || h > height.saturating_sub(y) {
        return Err("置入图像取样范围无效".into());
    }
    let (hit, limit) = CACHE.with_borrow_mut(|cache| {
        let hit = cache.find(&stamp, rect, |plane, origin| match plane {
            Plane::Color {
                space: s,
                authored: a,
                pixels,
            } if s == space && *a == authored => Some((pixels.clone(), origin)),
            _ => None,
        });
        (hit, cache.limit)
    });
    if let Some(hit) = hit {
        return Ok(hit);
    }
    let (prefetch, bytes) = padded([width, height], rect);
    if bytes > limit / 2 || space.len() > 64 || !CACHE.with_borrow_mut(|cache| cache.reserve(bytes))
    {
        return Ok((
            Arc::new(placed_image_pixels(reader, space, authored, rect)?),
            [x, y, w],
        ));
    }
    let rect @ [a, b, cw, _] = prefetch;
    let pixels = Arc::new(placed_image_pixels(reader, space, authored, rect)?);
    CACHE.with_borrow_mut(|cache| {
        cache.insert(
            stamp,
            rect,
            Plane::Color {
                space: space.into(),
                authored,
                pixels: pixels.clone(),
            },
        );
    });
    Ok((pixels, [a, b, cw]))
}

/// Preserve an editing-grid margin around bitmap mask samples between mouse
/// moves. The keys describe all input to the raw taps, not the mask strokes.
pub(crate) fn mask(
    stamp: Option<FileStamp>,
    grid @ [side, resolution, x, y]: Rect,
    key: MaskKey,
    read: impl FnOnce(Rect) -> Result<Vec<f32>, Box<dyn std::error::Error>>,
) -> Result<Vec<f32>, Box<dyn std::error::Error>> {
    let Some(stamp) = stamp else {
        return read(grid);
    };
    let crop = |samples: &[f32], [a, b, stride]: [usize; 3]| {
        let mut out = Vec::with_capacity(side * side);
        for dy in 0..side {
            let pos = (y - b + dy) * stride + x - a;
            out.extend_from_slice(&samples[pos..pos + side]);
        }
        out
    };
    let hit = CACHE.with_borrow_mut(|cache| {
        cache.find(&stamp, [x, y, side, side], |plane, origin| match plane {
            Plane::Coverage { key: k, samples } if *k == key => Some(crop(samples, origin)),
            _ => None,
        })
    });
    if let Some(hit) = hit {
        return Ok(hit);
    }
    let span = (side + 128).min(resolution);
    let bytes = span * span * size_of::<f32>() + key.warps.len();
    if !CACHE.with_borrow_mut(|cache| bytes <= cache.limit / 2 && cache.reserve(bytes)) {
        return read(grid);
    }
    let a = x.saturating_sub(64).min(resolution - span);
    let b = y.saturating_sub(64).min(resolution - span);
    let samples = read([span, resolution, a, b])?;
    let out = crop(&samples, [a, b, span]);
    CACHE.with_borrow_mut(|cache| {
        cache.insert(stamp, [a, b, span, span], Plane::Coverage { key, samples })
    });
    Ok(out)
}
