//! Projected clone and smear samples for high-depth tiles. The
//! destination is sparse. Decode one donor scanline at a time, then emit
//! gray+alpha or RGBA scanlines without an intermediate canvas.
use super::{placed_plane, LAYER};
use std::{io::Write, ptr};

const RECORD: usize = 11;
const LIMIT: usize = 4_000_000; // same as the UV projector

struct Sample {
    pixel: u32,
    order: u32,
    // Source tile and normalized U,V become R,G,B after sampling.
    // Reusing the same six bytes keeps the projector's memory budget.
    source: [u16; 3],
    alpha: u16,
}

pub(super) struct Repair {
    side: usize,
    rgb: bool,
    samples: Vec<Sample>,
    next: usize,
}

fn valid(side: usize) -> bool {
    matches!(side, 512 | 1024 | 2048 | 4096 | 8192)
}

impl Repair {
    fn begin(side: usize, smear: bool, data: &[u8]) -> Option<Self> {
        if !valid(side)
            || data.is_empty()
            || data.len() % RECORD != 0
            || data.len() / RECORD > LIMIT
        {
            return None;
        }
        let mut samples = Vec::new();
        samples.try_reserve_exact(data.len() / RECORD).ok()?;
        for (order, record) in data.chunks_exact(RECORD).enumerate() {
            let word = |i: usize| u16::from_le_bytes([record[i], record[i + 1]]);
            let (x, y, tile) = (usize::from(word(2)), usize::from(word(0)), word(4));
            if x >= side || y >= side || !(1001..=1999).contains(&tile) {
                return None;
            }
            let alpha = u16::from(record[10]) * 257;
            samples.push(Sample {
                pixel: (y * side + x) as u32,
                order: order as u32,
                source: [tile, word(6), word(8)],
                alpha: if smear {
                    ((u32::from(alpha) * 58 + 50) / 100) as u16
                } else {
                    alpha
                },
            });
        }
        samples.sort_unstable_by_key(|s| (s.source[0], s.source[2]));
        Some(Self {
            side,
            rgb: false,
            samples,
            next: 0,
        })
    }

    fn next_tile(&self) -> i32 {
        self.samples
            .get(self.next)
            .map_or(0, |s| i32::from(s.source[0]))
    }

    fn read(&mut self, tile: u16, side: usize, bytes: &[u8]) -> Option<i32> {
        if !valid(side) || self.samples.get(self.next)?.source[0] != tile {
            return None;
        }
        let (mut image, stride, depth) = placed_plane(bytes, side, None, true)?;
        // Adam7 is the only case requiring a full donor. The destination
        // page is loaded after all donors have been released.
        let mut frame = Vec::new();
        if image.info().interlaced {
            let size = stride * side * side;
            frame.try_reserve_exact(size).ok()?;
            frame.resize(size, 0);
            if image.next_frame(&mut frame).ok()?.buffer_size() != size {
                return None;
            }
        }
        for y in 0..side {
            let row;
            let data = if frame.is_empty() {
                row = image.next_row().ok()??;
                row.data()
            } else {
                &frame[y * side * stride..(y + 1) * side * stride]
            };
            if data.len() != side * stride {
                return None;
            }
            while let Some(sample) = self.samples.get_mut(self.next) {
                let [id, u, v] = sample.source;
                if id != tile || usize::from(v) * side >> 16 != y {
                    break;
                }
                let start = (usize::from(u) * side >> 16) * stride;
                for (c, dst) in sample
                    .source
                    .iter_mut()
                    .take(if self.rgb { 3 } else { 1 })
                    .enumerate()
                {
                    let at = start + if stride / depth >= 3 { c * depth } else { 0 };
                    *dst = if depth == 2 {
                        u16::from_be_bytes([data[at], data[at + 1]])
                    } else {
                        u16::from(data[at]) * 257
                    };
                }
                self.next += 1;
            }
        }
        image.finish().ok()?;
        Some(self.next_tile())
    }

    fn finish(mut self, file: &mut Vec<u8>) -> Option<()> {
        if self.next != self.samples.len() {
            return None;
        }
        // Match the canvas path's last-write-wins rule at overlapping seams.
        self.samples.sort_unstable_by_key(|s| (s.pixel, s.order));
        file.clear();
        let mut png = png::Encoder::new(file, self.side as u32, self.side as u32);
        let format = if self.rgb {
            png::ColorType::Rgba
        } else {
            png::ColorType::GrayscaleAlpha
        };
        let stride = format.samples() * 2;
        png.set_color(format);
        png.set_depth(png::BitDepth::Sixteen);
        png.set_source_gamma(png::ScaledFloat::from_scaled(100_000));
        png.set_filter(png::Filter::Up);
        png.set_compression(png::Compression::Fast);
        let mut writer = png.write_header().ok()?;
        let mut stream = writer.stream_writer().ok()?;
        let mut row = vec![0u8; stride * self.side];
        let mut pending = self.samples.into_iter().peekable();
        for y in 0..self.side {
            row.fill(0);
            while pending
                .peek()
                .is_some_and(|s| s.pixel as usize / self.side == y)
            {
                let sample = pending.next()?;
                let at = (sample.pixel as usize % self.side) * stride;
                for (c, dst) in row[at..at + stride - 2].chunks_exact_mut(2).enumerate() {
                    dst.copy_from_slice(&sample.source[c].to_be_bytes());
                }
                row[at + stride - 2..at + stride].copy_from_slice(&sample.alpha.to_be_bytes());
            }
            stream.write_all(&row).ok()?;
        }
        stream.finish().ok()?;
        writer.finish().ok()
    }
}

// A positive return value requests a donor; zero means all samples have
// arrived. On failure discard this stroke, never publish a partial overlay.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn paint16_repair_begin(side: usize, smear: bool, rgb: bool) -> i32 {
    LAYER.with_borrow_mut(|layer| {
        if layer.done || layer.repair.is_some() || layer.side != 0 {
            return -1;
        }
        layer.repair = Repair::begin(side, smear, &layer.file);
        if let Some(state) = &mut layer.repair {
            state.rgb = rgb;
        }
        layer.repair.as_ref().map_or(-1, Repair::next_tile)
    })
}

#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn paint16_repair_read(tile: u16, side: usize) -> i32 {
    LAYER.with_borrow_mut(|layer| {
        let Some(repair) = layer.repair.as_mut() else {
            return -1;
        };
        if let Some(next) = repair.read(tile, side, &layer.file) {
            return next;
        }
        layer.repair = None;
        -1
    })
}

#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn paint16_repair_finish() -> *const u8 {
    LAYER.with_borrow_mut(|layer| {
        let Some(repair) = layer.repair.take() else {
            return ptr::null();
        };
        if repair.finish(&mut layer.file).is_some() {
            layer.file.as_ptr()
        } else {
            ptr::null()
        }
    })
}

#[cfg(test)]
mod tests {
    use super::super::plane;
    use super::*;

    fn request(tile: u16, alpha: u8) -> [u8; RECORD] {
        let mut point = [0u8; RECORD];
        point[4..6].copy_from_slice(&tile.to_le_bytes());
        point[6..10].fill(255);
        point[10] = alpha;
        point
    }

    fn donor(value: u16) -> Vec<u8> {
        let mut file = Vec::new();
        let mut png = png::Encoder::new(&mut file, 512, 512);
        png.set_color(png::ColorType::Grayscale);
        png.set_depth(png::BitDepth::Sixteen);
        let mut writer = png.write_header().unwrap();
        let mut bytes = vec![0u8; 512 * 512 * 2];
        let last = bytes.len() - 2;
        bytes[last..].copy_from_slice(&value.to_be_bytes());
        writer.write_image_data(&bytes).unwrap();
        writer.finish().unwrap();
        file
    }

    #[test]
    fn sample_lossless_last_texel_in_stroke_order_across_two_pages() {
        let runs = [request(1012, 255), request(1001, 71)].concat();
        let mut repair = Repair::begin(512, false, &runs).unwrap();
        assert_eq!(repair.next_tile(), 1001);
        assert_eq!(repair.read(1001, 512, &donor(0xffff)), Some(1012));
        assert_eq!(repair.read(1012, 512, &donor(0x3311)), Some(0));
        let mut file = Vec::new();
        repair.finish(&mut file).unwrap();
        let (mut image, stride, depth) = plane(&file, 512).unwrap();
        assert_eq!((stride, depth), (4, 2));
        let row = image.next_row().unwrap().unwrap();
        assert_eq!(&row.data()[..4], &[255, 255, 71, 71]);
        assert!(row.data()[4..].iter().all(|v| *v == 0));
        // Full dynamic range, full 16-bit alpha, and a data mask. Even
        // opacity close to 100 must not overflow the blend accumulator.
        let mut layer = super::super::Layer {
            file: donor(0),
            ..Default::default()
        };
        layer.load(512).unwrap();
        let mut fully_opaque = Repair::begin(512, false, &request(1001, 255)).unwrap();
        fully_opaque.read(1001, 512, &donor(65535)).unwrap();
        fully_opaque.finish(&mut layer.file).unwrap();
        let split = layer.file.len();
        let mut mask = vec![];
        let mut png = png::Encoder::new(&mut mask, 512, 512);
        png.set_color(png::ColorType::GrayscaleAlpha);
        png.set_depth(png::BitDepth::Sixteen);
        let mut writer = png.write_header().unwrap();
        writer.write_image_data(&vec![255; 512 * 512 * 4]).unwrap();
        writer.finish().unwrap();
        layer.file.extend(mask);
        layer.stroke(99, split).unwrap();
        assert_eq!(&layer.pixels[..2], &64880u16.to_be_bytes());
    }

    #[test]
    fn reject_invalid_or_partial_repair_without_publishing() {
        let mut data = request(1001, 255);
        assert!(Repair::begin(512, false, &data[..10]).is_none());
        assert!(Repair::begin(512, false, &request(2000, 255)).is_none());
        assert!(Repair::begin(0, false, &data).is_none());
        let mut repair = Repair::begin(512, true, &data).unwrap();
        assert!(repair.read(1012, 512, &[]).is_none());
        assert!(repair.read(1001, 512, &[0; 64]).is_none());
        let mut out = vec![42];
        assert!(repair.finish(&mut out).is_none());
        assert_eq!(out, [42]);
        data[1] = 2;
        assert!(Repair::begin(512, false, &data).is_none());
    }
}
