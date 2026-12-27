//! Keep unassociated grayscale data above 8-bit precision while painting.
//! A worker owns a single big-endian grayscale plane and receives one
//! compressed brush overlay at a time. Never flatten the base in Canvas.
use std::{cell::RefCell, io::Cursor, ptr};

#[derive(Default)]
struct Layer {
    side: usize,
    pixels: Vec<u8>,
    file: Vec<u8>,
    done: bool,
}

thread_local! {static LAYER:RefCell<Layer>=RefCell::default();}

#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn paint16_file(size: usize) -> *mut u8 {
    LAYER.with_borrow_mut(|layer| {
        if layer.done || !(1..=320 * 1024 * 1024).contains(&size) {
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

impl Layer {
    fn load(&mut self, side: usize) -> Option<()> {
        if self.done || self.side != 0 || !matches!(side, 512 | 1024 | 2048 | 4096 | 8192) {
            return None;
        }
        let mut png = png::Decoder::new(Cursor::new(&self.file))
            .read_info()
            .ok()?;
        let info = png.info();
        if info.width != info.height
            || info.width as usize != side
            || png.output_color_type() != (png::ColorType::Grayscale, png::BitDepth::Sixteen)
        {
            return None;
        }
        let size = side * side * 2;
        self.pixels.try_reserve_exact(size).ok()?;
        self.pixels.resize(size, 0);
        let frame = png.next_frame(&mut self.pixels).ok()?;
        if frame.buffer_size() != size {
            return None;
        }
        png.finish().ok()?;
        self.side = side;
        Some(())
    }

    fn stroke(&mut self, opacity: u32) -> Option<()> {
        if self.done || self.side == 0 || opacity > 100 {
            return None;
        }
        let mut decoder = png::Decoder::new(Cursor::new(&self.file));
        decoder.set_transformations(png::Transformations::EXPAND);
        let mut png = decoder.read_info().ok()?;
        let info = png.info();
        let (color, depth) = png.output_color_type();
        if info.interlaced
            || info.width != info.height
            || info.width as usize != self.side
            || depth != png::BitDepth::Eight
            || info.frame_control.is_some()
        {
            return None;
        }
        let stride = color.samples();
        const MAX: u32 = 255 * 100;
        for row in self.pixels.chunks_exact_mut(self.side * 2) {
            let overlay = png.next_row().ok()??;
            if overlay.data().len() != self.side * stride {
                return None;
            }
            for (dst, src) in row
                .chunks_exact_mut(2)
                .zip(overlay.data().chunks_exact(stride))
            {
                let alpha = if stride % 2 == 0 {
                    src[stride - 1]
                } else {
                    255
                };
                if alpha == 0 {
                    continue;
                }
                let a = u32::from(alpha) * opacity;
                let base = u32::from(u16::from_be_bytes([dst[0], dst[1]]));
                let ink = u32::from(src[0]) * 257;
                let value = (ink * a + base * (MAX - a) + MAX / 2) / MAX;
                dst.copy_from_slice(&(value as u16).to_be_bytes());
            }
        }
        png.finish().ok()?;
        Some(())
    }

    fn finish(&mut self) -> Option<()> {
        if self.done || self.side == 0 {
            return None;
        }
        self.file.clear();
        let mut png = png::Encoder::new(&mut self.file, self.side as u32, self.side as u32);
        png.set_depth(png::BitDepth::Sixteen);
        png.set_color(png::ColorType::Grayscale);
        png.set_source_gamma(png::ScaledFloat::from_scaled(100_000));
        png.set_filter(png::Filter::Up);
        png.set_compression(png::Compression::Fast);
        let mut writer = png.write_header().ok()?;
        writer.write_image_data(&self.pixels).ok()?;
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
pub extern "C" fn paint16_stroke(opacity: u32) -> bool {
    LAYER.with_borrow_mut(|layer| layer.stroke(opacity).is_some())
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
    LAYER.with_borrow(|layer| if layer.done { layer.file.len() } else { 0 })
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
        assert!(layer.stroke(101).is_none());
        layer.stroke(47).unwrap();
        layer.finish().unwrap();
        assert!(layer.stroke(100).is_none());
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
}
