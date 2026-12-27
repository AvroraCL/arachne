//! Edit the existing mask, never the stroke pixels. Projected spans are
//! ordered by triangle, not by scanline. Overlapping UVs must not multiply
//! a single pen sample. Only one row of coverage is needed at a time.
use super::{scanlines, LAYER, MAX_FILE};
use std::io::{self, Cursor, Write};

type Span = (u16, u16, u8);

fn index(side: usize, runs: &[u8]) -> Option<Vec<Vec<Span>>> {
    if runs.is_empty() || runs.len() % 7 != 0 || runs.len() / 7 > 2_000_000 {
        return None;
    }
    let mut rows = vec![Vec::new(); side];
    let mut left = 260_000_000usize; // Same work budget as the viewport projector.
    for record in runs.chunks_exact(7) {
        let word = |i: usize| u16::from_le_bytes([record[i], record[i + 1]]);
        let (y, start, end) = (word(0), word(2), word(4));
        if start >= end || end as usize > side {
            return None;
        }
        left = left.checked_sub(usize::from(end - start))?;
        rows.get_mut(y as usize)?.push((start, end, record[6]));
    }
    Some(rows)
}

#[derive(Debug, PartialEq)]
enum Mask {
    Unchanged,
    White,
    Png(Vec<u8>),
}

fn edit(side: usize, runs: &[u8], source: &[u8], reveal: bool) -> Option<Mask> {
    if !matches!(side, 512 | 1024 | 2048 | 4096 | 8192) || source.len() > MAX_FILE {
        return None;
    }
    let rows = index(side, runs)?;
    if source.is_empty() && reveal {
        return Some(Mask::Unchanged);
    }
    let mut output = Vec::new();
    let mut encoder = png::Encoder::new(&mut output, side as u32, side as u32);
    encoder.set_depth(png::BitDepth::Sixteen);
    encoder.set_color(png::ColorType::Grayscale);
    encoder.set_filter(png::Filter::Up);
    encoder.set_compression(png::Compression::Fast);
    let mut writer = encoder.write_header().ok()?;
    let mut changed = false;
    let mut white = true;
    {
        let mut stream = writer.stream_writer().ok()?;
        let mut alpha = vec![0u8; side];
        let mut pixels = vec![255u8; side * 2];
        let mut y = 0;
        let mut emit = |row: &[u8]| -> io::Result<()> {
            match row.len() {
                0 => pixels.fill(255),
                n if n == side => {
                    for (p, &c) in pixels.chunks_exact_mut(2).zip(row) {
                        p.fill(c);
                    }
                }
                _ => pixels.copy_from_slice(row),
            }
            if !rows[y].is_empty() {
                alpha.fill(0);
                let mut first = side;
                let mut last = 0;
                for &(x, end, a) in &rows[y] {
                    let (x, end) = (usize::from(x), usize::from(end));
                    first = first.min(x);
                    last = last.max(end);
                    for k in &mut alpha[x..end] {
                        *k = (*k).max(a);
                    }
                }
                let target = if reveal { 65535 } else { 0 };
                for (p, &a) in pixels[2 * first..2 * last]
                    .chunks_exact_mut(2)
                    .zip(&alpha[first..last])
                {
                    let old = u32::from(u16::from_be_bytes([p[0], p[1]]));
                    let a = u32::from(a);
                    let new = (old * (255 - a) + target * a + 127) / 255;
                    changed |= old != new;
                    p.copy_from_slice(&(new as u16).to_be_bytes());
                }
            }
            if white && (reveal || !rows[y].is_empty()) {
                white = pixels.iter().all(|&c| c == 255);
            }
            y += 1;
            stream.write_all(&pixels)
        };
        if source.is_empty() {
            for _ in 0..side {
                emit(&[]).ok()?;
            }
        } else {
            let mut decoder = png::Decoder::new(Cursor::new(source));
            decoder.set_ignore_text_chunk(true);
            decoder.set_transformations(png::Transformations::EXPAND);
            let info = decoder.read_header_info().ok()?;
            if info.width.max(info.height) > 8192 || info.width.min(info.height) == 0 {
                return None;
            }
            let mut reader = decoder.read_info().ok()?;
            if reader.info().animation_control.is_some() || reader.info().frame_control.is_some() {
                return None;
            }
            scanlines::write_rows::<1, _>(&mut reader, side, true, &mut emit).ok()?;
            reader.finish().ok()?;
        }
        stream.finish().ok()?;
    }
    writer.finish().ok()?;
    Some(if !changed {
        Mask::Unchanged
    } else if white {
        Mask::White
    } else {
        Mask::Png(output)
    })
}

// The staging buffer contains the compact runs and an optional old PNG.
// Status 0 rejects invalid input, 1 skips a no-op, 2 removes an all-white
// mask, and 3 exposes a new grayscale PNG in the worker's output buffer.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn paint16_edit_mask(side: usize, split: usize, reveal: bool) -> u32 {
    LAYER.with_borrow_mut(|layer| {
        if layer.done || layer.side != 0 || layer.repair.is_some() || split > layer.file.len() {
            return 0;
        }
        let (runs, source) = layer.file.split_at(split);
        match edit(side, runs, source, reveal) {
            None => 0,
            Some(Mask::Unchanged) => 1,
            Some(Mask::White) => 2,
            Some(Mask::Png(output)) => {
                layer.file = output;
                layer.done = true;
                3
            }
        }
    })
}

#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn paint16_mask_bytes() -> *const u8 {
    LAYER.with_borrow(|layer| layer.file.as_ptr())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn runs(segments: &[(u16, u16, u16, u8)]) -> Vec<u8> {
        let mut bytes = Vec::new();
        for &(y, start, end, a) in segments {
            for n in [y, start, end] {
                bytes.extend(n.to_le_bytes());
            }
            bytes.push(a);
        }
        bytes
    }
    fn data(mask: &Mask) -> Vec<u16> {
        let Mask::Png(png) = mask else {
            panic!("expected mask PNG")
        };
        let mut read = png::Decoder::new(Cursor::new(png)).read_info().unwrap();
        assert_eq!(
            read.output_color_type(),
            (png::ColorType::Grayscale, png::BitDepth::Sixteen)
        );
        let mut frame = vec![0; read.output_buffer_size().unwrap()];
        read.next_frame(&mut frame).unwrap();
        frame
            .chunks_exact(2)
            .map(|v| u16::from_be_bytes([v[0], v[1]]))
            .collect()
    }
    #[test]
    fn one_segment_per_pixel_even_on_overlapping_uvs() {
        let r = runs(&[
            (511, 511, 512, 255),
            (0, 0, 2, 64),
            (0, 1, 3, 128),
            (0, 0, 2, 64),
        ]);
        let first = edit(512, &r, &[], false).unwrap();
        let d = data(&first);
        assert_eq!(&d[..4], &[191 * 257, 127 * 257, 127 * 257, 65535]);
        assert_eq!(d[512 * 512 - 1], 0);
        let Mask::Png(ref f) = first else {
            unreachable!()
        };
        assert!(matches!(
            edit(512, &runs(&[(511, 511, 512, 255)]), f, false),
            Some(Mask::Unchanged)
        ));
        let r = runs(&[(0, 0, 3, 255), (511, 511, 512, 255)]);
        assert!(matches!(edit(512, &r, f, true), Some(Mask::White)));
        assert!(matches!(edit(512, &r, &[], true), Some(Mask::Unchanged)));
    }
    #[test]
    fn preserve_low_bytes_when_revising_an_existing_mask() {
        let mut base = Vec::new();
        let mut encoder = png::Encoder::new(&mut base, 512, 512);
        encoder.set_color(png::ColorType::GrayscaleAlpha);
        encoder.set_depth(png::BitDepth::Sixteen);
        encoder
            .write_header()
            .unwrap()
            .write_image_data(&[0x12, 0x35, 0xff, 0xff].repeat(512 * 512))
            .unwrap();
        let d = data(&edit(512, &runs(&[(23, 112, 113, 64)]), &base, false).unwrap());
        let modified = 23 * 512 + 112;
        assert_eq!(d[modified], ((0x1235u32 * 191 + 127) / 255) as u16);
        assert_eq!(d.iter().filter(|&&v| v == 0x1235).count(), 512 * 512 - 1);
        let d = data(&edit(1024, &runs(&[(0, 0, 1, 255)]), &base, true).unwrap());
        assert_eq!(d[0], 65535);
        assert_eq!(d[1], 0x1235);
        assert_eq!(d[1024 * 1024 - 1], 0x1235);
    }
    #[test]
    fn reject_bad_spans_and_malformed_source() {
        for span in [(512, 1, 2, 1), (0, 4, 4, 1), (0, 5, 4, 2), (0, 4, 513, 3)] {
            assert!(edit(512, &runs(&[span]), &[], false).is_none());
        }
        assert!(edit(512, &[0; 6], &[], true).is_none());
        assert!(edit(512, &runs(&[(0, 0, 1, 255)]), b"broken", false).is_none());
    }
}
