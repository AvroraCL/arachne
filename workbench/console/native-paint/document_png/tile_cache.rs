//! Bounded, worker-local cache of decoded source rectangles for canvas panning.
//! Store linear working pixels before placement, masks or layer effects. Changes
//! to those settings still go through the ordinary compositor on every request.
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
const MAX_BYTES: usize = 32 << 20;
const MAX_ENTRIES: usize = 64;

struct Entry {
    stamp: FileStamp,
    space: String,
    authored: bool,
    rect: Rect,
    pixels: Pixels,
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

fn cost(pixels: &Pixels) -> usize {
    pixels.capacity() * size_of::<[f32; 4]>()
}

impl Cache {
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
            self.bytes -= cost(&entry.pixels);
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
        let index = cache.entries.iter().rposition(|entry| {
            let [a, b, cw, ch] = entry.rect;
            entry.stamp == stamp
                && entry.space == space
                && entry.authored == authored
                && x >= a
                && y >= b
                && x + w <= a + cw
                && y + h <= b + ch
        });
        let hit = index
            .and_then(|i| cache.entries.remove(i))
            .map(|mut entry| {
                entry.touched = true;
                let [a, b, stride, _] = entry.rect;
                let result = (entry.pixels.clone(), [a, b, stride]);
                cache.entries.push_back(entry);
                result
            });
        (hit, cache.limit)
    });
    if let Some(hit) = hit {
        return Ok(hit);
    }
    // Inflate PNG just once for a short drag. Never turn an off-canvas
    // validation pixel into a large prefetch, or cache a giant zoomed-out layer.
    let margin = if w.min(h) <= 1 { 0 } else { 64 };
    let a = x.saturating_sub(margin);
    let b = y.saturating_sub(margin);
    let cw = (x + w).saturating_add(margin).min(width) - a;
    let ch = (y + h).saturating_add(margin).min(height) - b;
    let bytes = cw.saturating_mul(ch).saturating_mul(size_of::<[f32; 4]>());
    if bytes > limit / 2 || space.len() > 64 || !CACHE.with_borrow_mut(|cache| cache.reserve(bytes))
    {
        return Ok((
            Arc::new(placed_image_pixels(reader, space, authored, rect)?),
            [x, y, w],
        ));
    }
    let rect = [a, b, cw, ch];
    let pixels = Arc::new(placed_image_pixels(reader, space, authored, rect)?);
    CACHE.with_borrow_mut(|cache| {
        let bytes = cost(&pixels);
        if bytes <= cache.limit && cache.reserve(bytes) {
            cache.entries.push_back(Entry {
                stamp,
                space: space.into(),
                authored,
                rect,
                pixels: pixels.clone(),
                touched: true,
            });
            cache.bytes += bytes;
        }
    });
    Ok((pixels, [a, b, cw]))
}
