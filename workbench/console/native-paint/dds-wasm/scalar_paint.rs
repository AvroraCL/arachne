//! Keep unassociated data above 8-bit precision while painting.
//! A worker owns a single big-endian page and receives one
//! compressed brush overlay and its optional mask at a time.
use std::{cell::RefCell, io::Cursor, ptr};
#[path = "../resize_windows.rs"]
#[allow(dead_code)]
mod filter;
#[path = "scalar_repair.rs"]
mod repair;
#[path = "../scalar_rows.rs"]
mod scanlines;
#[path = "stroke_mask.rs"]
mod stroke_mask;

#[derive(Default)]
struct Layer {
    side: usize,
    channels: usize,
    srgb: bool,
    pixels: Vec<u8>,
    file: Vec<u8>,
    done: bool,
    repair: Option<repair::Repair>,
}

thread_local! {static LAYER:RefCell<Layer>=RefCell::default();}

#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn paint16_file(size: usize) -> *mut u8 {
    LAYER.with_borrow_mut(|layer| {
        let limit = if layer.side == 0 {
            MAX_FILE
        } else {
            2 * MAX_FILE
        };
        if layer.done || !(1..=limit).contains(&size) {
            return ptr::null_mut();
        }
        layer.file.clear();
        if layer.file.try_reserve_exact(size).is_err() {
            return ptr::null_mut();
        }
        layer.file.resize(size, 0);
        layer.file.as_mut_ptr()
    })
}

// A matching 8K RGBA16 mask can occupy the full PNG upload allowance.
const MAX_FILE: usize = 8192 * 8192 * 8 + 16 * 1024 * 1024;

// Decode paired rows in lockstep. A canvas-side destination-in pass would
// quantize both alpha and red before the high-precision blend.
fn plane(bytes: &[u8], side: usize) -> Option<(png::Reader<Cursor<&[u8]>>, usize, usize)> {
    placed_plane(bytes, side, None, false)
}

fn placed_plane(
    bytes: &[u8],
    side: usize,
    origin: Option<[usize; 2]>,
    allow_interlaced: bool,
) -> Option<(png::Reader<Cursor<&[u8]>>, usize, usize)> {
    if bytes.is_empty() || bytes.len() > MAX_FILE {
        return None;
    }
    let mut decoder = png::Decoder::new(Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::EXPAND);
    let png = decoder.read_info().ok()?;
    let info = png.info();
    let (w, h) = (info.width as usize, info.height as usize);
    let fits = match origin {
        Some([x, y]) => x.checked_add(w)? <= side && y.checked_add(h)? <= side,
        None => w == side && h == side,
    };
    if !fits
        || (info.interlaced && !allow_interlaced)
        || info.animation_control.is_some()
        || info.frame_control.is_some()
    {
        return None;
    }
    let (color, depth) = png.output_color_type();
    let sample = match depth {
        png::BitDepth::Eight => 1,
        png::BitDepth::Sixteen => 2,
        _ => return None,
    };
    Some((png, color.samples() * sample, sample))
}

fn coverage(mask: &[u8], sample: usize) -> u64 {
    let value = |s: &[u8]| {
        if sample == 1 {
            u64::from(s[0]) * 257
        } else {
            u64::from(u16::from_be_bytes([s[0], s[1]]))
        }
    };
    let alpha = if mask.len() % (2 * sample) == 0 {
        value(&mask[mask.len() - sample..])
    } else {
        65535
    };
    value(mask) * alpha
}

impl Layer {
    fn load(&mut self, side: usize) -> Option<()> {
        self.load_page(side, false, false)
    }

    fn load_page(&mut self, side: usize, rgb: bool, srgb: bool) -> Option<()> {
        if self.done || self.side != 0 || !matches!(side, 512 | 1024 | 2048 | 4096 | 8192) {
            return None;
        }
        let mut decoder = png::Decoder::new(Cursor::new(&self.file));
        decoder.set_ignore_text_chunk(true);
        decoder.set_transformations(png::Transformations::EXPAND);
        let mut png = decoder.read_info().ok()?;
        let info = png.info();
        let (color, depth) = png.output_color_type();
        if info.width != info.height
            || info.width as usize != side
            || info.animation_control.is_some()
            || info.frame_control.is_some()
            || depth != png::BitDepth::Sixteen
            || (!rgb && color != png::ColorType::Grayscale)
        {
            return None;
        }
        let src = color.samples();
        let channels = if rgb && src < 3 { src + 2 } else { src };
        let size = side * side * 2 * channels;
        self.pixels.try_reserve_exact(size).ok()?;
        self.pixels.resize(size, 0);
        let frame = png.next_frame(&mut self.pixels).ok()?;
        if frame.buffer_size() != side * side * 2 * src {
            return None;
        }
        png.finish().ok()?;
        // A gray image assigned to an RGB slot can receive colored strokes.
        // Expand backwards in place, preserving any separate alpha samples.
        if src != channels {
            for i in (0..side * side).rev() {
                let (a, b) = (i * src * 2, i * channels * 2);
                self.pixels.copy_within(a..a + src * 2, b + 4);
                self.pixels.copy_within(a..a + 2, b + 2);
                self.pixels.copy_within(a..a + 2, b);
            }
        }
        self.channels = channels;
        self.srgb = srgb;
        self.side = side;
        Some(())
    }

    fn stroke(&mut self, opacity: u32, mask_offset: usize) -> Option<()> {
        self.blend(opacity, mask_offset, None)
    }

    fn blend(
        &mut self,
        opacity: u32,
        mask_offset: usize,
        origin: Option<[usize; 2]>,
    ) -> Option<()> {
        if self.done || self.side == 0 || opacity > 100 || mask_offset >= self.file.len() {
            return None;
        }
        // A downloaded layer (and any mask) is always a complete page.
        // Only the fresh unmasked brush can be a cropped rectangle.
        if origin.is_some() && mask_offset != 0 {
            return None;
        }
        let split = if mask_offset == 0 {
            self.file.len()
        } else {
            mask_offset
        };
        let (overlay, mask) = self.file.split_at(split);
        let (mut png, stride, depth) = placed_plane(overlay, self.side, origin, false)?;
        let [left, top] = origin.unwrap_or_default();
        let (width, height) = (png.info().width as usize, png.info().height as usize);
        let mut mask = if mask.is_empty() {
            None
        } else {
            Some(plane(mask, self.side)?)
        };
        const FULL_MASK: u64 = 65535 * 65535;
        const MAX: u64 = 255 * 100 * FULL_MASK;
        let pixel = self.channels * 2;
        for row in self
            .pixels
            .chunks_exact_mut(self.side * pixel)
            .skip(top)
            .take(height)
        {
            let overlay = png.next_row().ok()??;
            if overlay.data().len() != width * stride {
                return None;
            }
            let mask_row = if let Some((reader, step, sample)) = &mut mask {
                let row = reader.next_row().ok()??;
                if row.data().len() != self.side * *step {
                    return None;
                }
                Some((row, *step, *sample))
            } else {
                None
            };
            for (x, (dst, src)) in row[left * pixel..(left + width) * pixel]
                .chunks_exact_mut(pixel)
                .zip(overlay.data().chunks_exact(stride))
                .enumerate()
            {
                let alpha = match (stride / depth, depth) {
                    (2 | 4, 2) => u64::from(u16::from_be_bytes([src[stride - 2], src[stride - 1]])),
                    (2 | 4, _) => u64::from(src[stride - 1]),
                    (_, 2) => 65535,
                    _ => 255,
                };
                if alpha == 0 {
                    continue;
                }
                let cover = match &mask_row {
                    Some((row, step, sample)) => {
                        coverage(&row.data()[x * step..(x + 1) * step], *sample)
                    }
                    None => FULL_MASK,
                };
                let a = alpha * u64::from(opacity) * cover;
                // RGB ink never overwrites the independent opacity channel.
                // As in the existing canvas, blend in the stored sample space.
                for (c, dst) in dst.chunks_exact_mut(2).take(3).enumerate() {
                    let src = if stride / depth >= 3 {
                        &src[c * depth..]
                    } else {
                        src
                    };
                    let base = u64::from(u16::from_be_bytes([dst[0], dst[1]]));
                    let value = if depth == 1 {
                        let ink = u64::from(src[0]) * 257;
                        ((ink * a + base * (MAX - a) + MAX / 2) / MAX) as u16
                    } else {
                        // A 16-bit overlay, opacity and two 16-bit mask terms
                        // can overflow u64. Quantize only the final value.
                        let ink = u16::from_be_bytes([src[0], src[1]]);
                        const TOTAL: u128 = (MAX as u128) * 257;
                        let a = u128::from(a);
                        if a == TOTAL {
                            ink
                        } else {
                            ((u128::from(ink) * a + u128::from(base) * (TOTAL - a) + TOTAL / 2)
                                / TOTAL) as u16
                        }
                    };
                    dst.copy_from_slice(&value.to_be_bytes());
                }
            }
        }
        png.finish().ok()?;
        if let Some((mut reader, _, _)) = mask {
            reader.finish().ok()?;
        }
        Some(())
    }

    fn fit_mask(&mut self, side: usize) -> Option<()> {
        self.fit_layer(side, png::ColorType::Grayscale)
    }

    fn fit_layer(&mut self, side: usize, format: png::ColorType) -> Option<()> {
        if self.done
            || self.file.len() > MAX_FILE
            || !matches!(side, 512 | 1024 | 2048 | 4096 | 8192)
            || (self.side != 0 && self.side != side)
        {
            return None;
        }
        let mut decoder = png::Decoder::new(Cursor::new(&self.file));
        decoder.set_ignore_text_chunk(true);
        decoder.set_transformations(png::Transformations::EXPAND);
        let info = decoder.read_header_info().ok()?;
        if info.width.max(info.height) > 8192
            || info.width.min(info.height) == 0
            || info.bit_depth != png::BitDepth::Sixteen
        {
            return None;
        }
        let mut reader = decoder.read_info().ok()?;
        if reader.info().animation_control.is_some() || reader.info().frame_control.is_some() {
            return None;
        }
        let mut out = Vec::new();
        let mut encoder = png::Encoder::new(&mut out, side as u32, side as u32);
        encoder.set_depth(png::BitDepth::Sixteen);
        encoder.set_color(format);
        encoder.set_filter(png::Filter::Up);
        encoder.set_compression(png::Compression::Fast);
        let mut writer = encoder.write_header().ok()?;
        {
            let mut stream = writer.stream_writer().ok()?;
            if format != png::ColorType::Grayscale {
                scanlines::write_overlay(
                    &mut reader,
                    side,
                    format == png::ColorType::Rgba,
                    &mut stream,
                )
                .ok()?;
            } else {
                scanlines::write(&mut reader, side, true, &mut stream).ok()?;
            }
            stream.finish().ok()?;
        }
        writer.finish().ok()?;
        reader.finish().ok()?;
        drop(reader);
        self.file = out;
        Some(())
    }

    fn finish(&mut self) -> Option<()> {
        if self.done || self.side == 0 {
            return None;
        }
        self.file.clear();
        let mut png = png::Encoder::new(&mut self.file, self.side as u32, self.side as u32);
        png.set_depth(png::BitDepth::Sixteen);
        png.set_color(match self.channels {
            1 => png::ColorType::Grayscale,
            3 => png::ColorType::Rgb,
            4 => png::ColorType::Rgba,
            _ => return None,
        });
        if self.srgb {
            png.set_source_srgb(png::SrgbRenderingIntent::Perceptual);
        } else {
            png.set_source_gamma(png::ScaledFloat::from_scaled(100_000));
        }
        png.set_filter(png::Filter::Up);
        png.set_compression(png::Compression::Fast);
        let mut writer = png.write_header().ok()?;
        {
            use std::io::Write;
            let mut stream = writer.stream_writer().ok()?;
            for row in self.pixels.chunks_exact(self.side * self.channels * 2) {
                stream.write_all(row).ok()?;
            }
            stream.finish().ok()?;
        }
        writer.finish().ok()?;
        self.done = true;
        Some(())
    }
}

#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn paint16_load(side: usize) -> bool {
    LAYER.with_borrow_mut(|layer| layer.load(side).is_some())
}

#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn paint16_load_rgb(side: usize, srgb: bool) -> bool {
    LAYER.with_borrow_mut(|layer| layer.load_page(side, true, srgb).is_some())
}

#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn paint16_stroke(opacity: u32, mask_offset: usize) -> bool {
    LAYER.with_borrow_mut(|layer| layer.stroke(opacity, mask_offset).is_some())
}

#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn paint16_patch(left: usize, top: usize) -> bool {
    LAYER.with_borrow_mut(|layer| layer.blend(100, 0, Some([left, top])).is_some())
}

#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn paint16_fit_mask(side: usize) -> *const u8 {
    LAYER.with_borrow_mut(|layer| {
        if layer.fit_mask(side).is_some() {
            layer.file.as_ptr()
        } else {
            ptr::null()
        }
    })
}

#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn paint16_fit_overlay(side: usize, rgb: bool) -> *const u8 {
    LAYER.with_borrow_mut(|layer| {
        let format = if rgb {
            png::ColorType::Rgba
        } else {
            png::ColorType::GrayscaleAlpha
        };
        if layer.fit_layer(side, format).is_some() {
            layer.file.as_ptr()
        } else {
            ptr::null()
        }
    })
}

#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn paint16_finish() -> *const u8 {
    LAYER.with_borrow_mut(|layer| {
        if layer.finish().is_some() {
            layer.file.as_ptr()
        } else {
            ptr::null()
        }
    })
}

#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn paint16_size() -> usize {
    LAYER.with_borrow(|layer| layer.file.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(pixels: &[u8], base: bool) -> Vec<u8> {
        let mut encoded = vec![];
        let mut png = png::Encoder::new(&mut encoded, 512, 512);
        if base {
            png.set_color(png::ColorType::Grayscale);
            png.set_depth(png::BitDepth::Sixteen);
        } else {
            png.set_color(png::ColorType::Rgba);
        }
        let mut writer = png.write_header().unwrap();
        writer.write_image_data(pixels).unwrap();
        writer.finish().unwrap();
        encoded
    }

    #[test]
    fn cropped_stroke_matches_a_whole_layer_and_rejects_overflow_before_writing() {
        let base = || {
            let mut layer = Layer {
                file: file(&[0x32, 0xcd].repeat(512 * 512), true),
                ..Layer::default()
            };
            layer.load(512).unwrap();
            layer
        };
        let mut small = base();
        small.file.clear();
        let mut png = png::Encoder::new(&mut small.file, 2, 1);
        png.set_color(png::ColorType::Rgba);
        let dots = [145, 0, 0, 25, 11, 12, 13, 255];
        png.write_header().unwrap().write_image_data(&dots).unwrap();
        let mut large = base();
        let mut overlay = vec![0; 512 * 512 * 4];
        overlay[512 * 512 * 4 - dots.len()..].copy_from_slice(&dots);
        large.file = file(&overlay, false);
        assert!(small.stroke(100, 0).is_none());
        for position in [[511, 511], [0, 512], [usize::MAX, 0]] {
            assert!(small.blend(100, 0, Some(position)).is_none());
        }
        assert_eq!(small.pixels, large.pixels);
        small.blend(100, 0, Some([510, 511])).unwrap();
        large.stroke(100, 0).unwrap();
        assert_eq!(small.pixels, large.pixels);
    }

    #[test]
    fn paint_rgb16_on_a_gray_page_preserving_transparency_and_png_tags() {
        let mut bytes = vec![];
        let mut png = png::Encoder::new(&mut bytes, 512, 512);
        png.set_color(png::ColorType::GrayscaleAlpha);
        png.set_depth(png::BitDepth::Sixteen);
        let mut writer = png.write_header().unwrap();
        writer
            .write_image_data(&[0x12, 0xab, 0x59, 0xfe].repeat(512 * 512))
            .unwrap();
        writer.finish().unwrap();
        let mut layer = Layer {
            file: bytes,
            ..Default::default()
        };
        layer.load_page(512, true, true).unwrap();
        layer.file.clear();
        let mut patch = png::Encoder::new(&mut layer.file, 1, 1);
        patch.set_color(png::ColorType::Rgba);
        let mut writer = patch.write_header().unwrap();
        writer.write_image_data(&[0x80, 0x62, 0x1f, 255]).unwrap();
        writer.finish().unwrap();
        layer.blend(100, 0, Some([511, 511])).unwrap();
        layer.finish().unwrap();
        let (mut png, stride, depth) = plane(&layer.file, 512).unwrap();
        assert_eq!((stride, depth), (8, 2));
        assert!(png.info().srgb.is_some());
        let mut pixels = vec![0; 512 * 512 * 8];
        png.next_frame(&mut pixels).unwrap();
        let (unchanged, ink) = pixels.split_at(pixels.len() - 8);
        assert!(unchanged
            .chunks_exact(8)
            .all(|p| p == [0x12, 0xab, 0x12, 0xab, 0x12, 0xab, 0x59, 0xfe]));
        assert_eq!(ink, [0x80, 0x80, 0x62, 0x62, 0x1f, 0x1f, 0x59, 0xfe]);
        let mut low = Layer {
            file: file(&[0; 4].repeat(512 * 512), false),
            ..Default::default()
        };
        assert_eq!(low.load_page(512, true, false), None);
    }

    #[test]
    fn preserve_low_bytes_and_blend_partial_coverage_at_full_depth() {
        let mut layer = Layer {
            file: file(&[0x32, 0xcd].repeat(512 * 512), true),
            ..Layer::default()
        };
        assert!(layer.load(1024).is_none());
        layer.load(512).unwrap();
        let mut overlay = vec![0; 512 * 512 * 4];
        overlay[0..8].copy_from_slice(&[0x91, 0x13, 0x4a, 255, 0x11, 0xff, 0xff, 98]);
        layer.file = file(&overlay, false);
        assert!(layer.stroke(101, 0).is_none());
        layer.stroke(47, 0).unwrap();
        layer.finish().unwrap();
        assert!(layer.stroke(100, 0).is_none());
        let mut png = png::Decoder::new(Cursor::new(&layer.file))
            .read_info()
            .unwrap();
        assert_eq!(
            png.output_color_type(),
            (png::ColorType::Grayscale, png::BitDepth::Sixteen)
        );
        let row = png.next_row().unwrap().unwrap();
        let samples = row
            .data()
            .chunks_exact(2)
            .take(3)
            .map(|x| u16::from_be_bytes([x[0], x[1]]))
            .collect::<Vec<_>>();
        let expected = |ink: u16, alpha: u8| {
            (0x32cd as f64 + (ink as f64 - 0x32cd as f64) * f64::from(alpha) * 0.47 / 255.).round()
                as u16
        };
        assert_eq!(
            samples,
            [expected(0x9191, 255), expected(0x1111, 98), 0x32cd]
        );
    }

    #[test]
    fn resample_coverage_at_full_precision_without_mutating_an_active_layer() {
        let mut layer = Layer {
            file: file(&[0x7e, 0xf5].repeat(512 * 512), true),
            ..Layer::default()
        };
        layer.load(512).unwrap();
        layer.file.clear();
        let mut png = png::Encoder::new(&mut layer.file, 17, 13);
        png.set_color(png::ColorType::Rgba);
        png.set_depth(png::BitDepth::Sixteen);
        let mut writer = png.write_header().unwrap();
        writer
            .write_image_data(&[0x18, 0x17, 0xfa, 0x00, 0xee, 0x77, 0xb2, 0x02].repeat(17 * 13))
            .unwrap();
        writer.finish().unwrap();
        assert!(layer.fit_mask(1024).is_none());
        layer.fit_mask(512).unwrap();
        assert_eq!(layer.pixels, [0x7e, 0xf5].repeat(512 * 512));
        let mut reader = png::Decoder::new(Cursor::new(&layer.file))
            .read_info()
            .unwrap();
        let expected = ((0x1817_u32 * 0xb202 + 32767) / 65535) as u16;
        let mut bytes = vec![0; 512 * 512 * 2];
        reader.next_frame(&mut bytes).unwrap();
        assert_eq!(bytes, expected.to_be_bytes().repeat(512 * 512));
    }

    #[test]
    fn resize_overlay_filters_coverage_before_unassociating_height() {
        let mut layer = Layer::default();
        let mut png = png::Encoder::new(&mut layer.file, 2, 1);
        png.set_color(png::ColorType::GrayscaleAlpha);
        png.set_depth(png::BitDepth::Sixteen);
        let mut writer = png.write_header().unwrap();
        writer
            .write_image_data(&[255, 255, 0, 0, 0x13, 0x5c, 255, 255])
            .unwrap();
        writer.finish().unwrap();
        layer
            .fit_layer(512, png::ColorType::GrayscaleAlpha)
            .unwrap();
        let (mut reader, stride, sample) = plane(&layer.file, 512).unwrap();
        assert_eq!((stride, sample), (4, 2));
        let mut edge = false;
        for px in reader.next_row().unwrap().unwrap().data().chunks_exact(4) {
            let a = u16::from_be_bytes([px[2], px[3]]);
            if a > 0 {
                assert_eq!(&px[..2], &[0x13, 0x5c]);
                edge |= a < 65535;
            }
        }
        assert!(edge);
    }

    #[test]
    fn resized_clone_avoids_fringes_from_hidden_rgb() {
        let mut layer = Layer::default();
        let mut png = png::Encoder::new(&mut layer.file, 2, 1);
        png.set_color(png::ColorType::Rgba);
        png.set_depth(png::BitDepth::Sixteen);
        let mut writer = png.write_header().unwrap();
        let color = [0x13, 0x5c, 0x7a, 0x25, 0xf1, 0xbc];
        writer
            .write_image_data(&[&[255; 6][..], &[0, 0], &color, &[255, 255]].concat())
            .unwrap();
        writer.finish().unwrap();
        layer.fit_layer(512, png::ColorType::Rgba).unwrap();
        let (mut reader, stride, sample) = plane(&layer.file, 512).unwrap();
        assert_eq!((stride, sample), (8, 2));
        let mut edge = false;
        for px in reader.next_row().unwrap().unwrap().data().chunks_exact(8) {
            let a = u16::from_be_bytes([px[6], px[7]]);
            if a > 0 {
                assert_eq!(&px[..6], &color);
                edge |= a < 65535;
            }
        }
        assert!(edge);
    }

    #[test]
    fn transparent_white_and_opaque_black_cannot_create_an_edge() {
        let mut layer = Layer::default();
        let mut png = png::Encoder::new(&mut layer.file, 2, 1);
        png.set_color(png::ColorType::GrayscaleAlpha);
        png.set_depth(png::BitDepth::Sixteen);
        let mut writer = png.write_header().unwrap();
        writer
            .write_image_data(&[255, 255, 0, 0, 0, 0, 255, 255])
            .unwrap();
        writer.finish().unwrap();
        layer.fit_mask(512).unwrap();
        let mut reader = png::Decoder::new(Cursor::new(&layer.file))
            .read_info()
            .unwrap();
        let mut out = vec![0; 512 * 512 * 2];
        reader.next_frame(&mut out).unwrap();
        assert!(out.iter().all(|v| *v == 0));
    }

    #[test]
    fn apply_data_masks_before_rounding_the_stroke() {
        let mut layer = Layer {
            file: file(&[0x7e, 0xf5].repeat(512 * 512), true),
            ..Layer::default()
        };
        layer.load(512).unwrap();
        let overlay = file(&[173, 173, 173, 255].repeat(512 * 512), false);
        let offset = overlay.len();
        layer.file = overlay.clone();
        assert!(layer.stroke(100, offset).is_none());
        assert!(layer.stroke(100, usize::MAX).is_none());
        layer
            .file
            .extend(file(&[1, 66, 55, 255].repeat(512 * 512), false));
        layer.stroke(100, offset).unwrap();
        assert_eq!(
            u16::from_be_bytes([layer.pixels[0], layer.pixels[1]]),
            32548
        );
        layer.file = overlay;
        layer
            .file
            .extend(file(&[0x18, 0x17].repeat(512 * 512), true));
        layer.stroke(100, offset).unwrap();
        let expected =
            (32548.0_f64 + (0xadad as f64 - 32548.0) * 0x1817 as f64 / 65535.).round() as u16;
        assert_eq!(
            u16::from_be_bytes([layer.pixels[0], layer.pixels[1]]),
            expected
        );
        assert_eq!(
            coverage(&[0x18, 0x17, 0x24, 0x22, 0x33, 0x99, 0xb2, 0x02], 2),
            0x1817 * 0xb202
        );
        assert_eq!(coverage(&[0x88, 0x11, 0, 0], 2), 0);
    }
}
