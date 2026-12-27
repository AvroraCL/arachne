//! Registration's 4096² RGB fallback is derived from the internal colour map.
//! A full-size map can be copied verbatim. Smaller maps use the existing
//! fixed-point filter with scanlines instead of two full image allocations.

use super::{Result, MAP_SIDE};
use crate::bicubic_resize::{resize, Kernel};
use crate::document_png::encode_scanlines;
use png::{BitDepth, ColorType, Decoder, Info};
use std::fs::{self, File};
use std::io::{self, BufRead, BufReader, BufWriter, Error, Seek, Write};
use std::path::Path;

pub(super) fn write(source: &Path, output: &Path) -> Result<()> {
    let reader = Decoder::new(BufReader::new(File::open(source)?)).read_info()?;
    if reader.info().size() == (MAP_SIDE as u32, MAP_SIDE as u32) {
        fs::copy(source, output)?;
        return Ok(());
    }
    let mut file = BufWriter::new(File::create(output)?);
    scale(reader, &mut file, MAP_SIDE)?;
    file.flush()?;
    Ok(())
}

fn scale(
    mut reader: png::Reader<impl BufRead + Seek>,
    output: impl Write,
    side: usize,
) -> Result<()> {
    let info = reader.info();
    let [width, height] = [info.width as usize, info.height as usize];
    if width > side
        || height > side
        || info.color_type != ColorType::Rgb
        || info.bit_depth != BitDepth::Eight
        || info.interlaced
    {
        return Err("源材质底色图像无效".into());
    }
    let mut target = Info::with_size(side as u32, side as u32);
    target.color_type = ColorType::Rgb;
    encode_scanlines(target, output, |stream| {
        // For a whole-image enlargement resize requests each source row
        // once, in order, caching the neighbouring rows for interpolation.
        let mut next = 0;
        let mut read = Ok(());
        let mut written = Ok(());
        let mut line = vec![[0u8; 3]; side];
        resize(
            |y, row| {
                if read.is_ok() {
                    read = read_row(&mut reader, y, next, row);
                    next += 1;
                }
            },
            [width, height],
            [side; 2],
            [0., 0., width as f32, height as f32],
            Kernel::Bilinear,
            |i, pixel| {
                let x = i % side;
                line[x] = pixel;
                if x + 1 == side && written.is_ok() {
                    written = stream.write_all(line.as_flattened());
                }
            },
        );
        read?;
        written?;
        reader.finish().map_err(Error::other)
    })?;
    Ok(())
}

fn read_row(
    reader: &mut png::Reader<impl BufRead + Seek>,
    y: usize,
    next: usize,
    target: &mut [[u8; 3]],
) -> io::Result<()> {
    let row = reader
        .next_row()
        .map_err(Error::other)?
        .filter(|r| y == next && r.data().len() == target.len() * 3)
        .ok_or_else(|| Error::other("源材质底色扫描线无效"))?;
    target.as_flattened_mut().copy_from_slice(row.data());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bicubic_resize::bilinear_rgb;
    use crate::document_png::encode;
    use std::io::Cursor;

    fn rgb(data: &[[u8; 3]], [w, h]: [usize; 2]) -> Vec<u8> {
        let mut info = Info::with_size(w as u32, h as u32);
        info.color_type = ColorType::Rgb;
        encode(info, false, |y| data[y * w..(y + 1) * w].as_flattened()).unwrap()
    }

    #[test]
    fn base_scanlines_follow_the_full_frame_rgb_filter_exactly() {
        const SIDE: usize = 47;
        for size in [
            [1, 1],
            [1, 47],
            [47, 1],
            [47, 19],
            [23, 47],
            [20, 30],
            [46, 45],
            [3, 7],
        ] {
            let pixels: Vec<_> = (0..size[0] * size[1])
                .map(|v| [v as u8, (v * 13) as u8, (v * 113) as u8])
                .collect();
            let source = rgb(&pixels, size);
            let rgba: Vec<_> = pixels.into_iter().map(|[r, g, b]| [r, g, b, 255]).collect();
            let expected = rgb(&bilinear_rgb(&rgba, size, [SIDE; 2]), [SIDE; 2]);
            let reader = Decoder::new(Cursor::new(source)).read_info().unwrap();
            let mut actual = Vec::new();
            scale(reader, &mut actual, SIDE).unwrap();
            assert_eq!(actual, expected, "{size:?}");
        }
    }

    #[test]
    fn failure_reading_or_writing_a_scanline_is_not_a_successful_import() {
        let pixels = vec![[3, 17, 215]; 16];
        let source = rgb(&pixels, [4, 4]);
        let reader = Decoder::new(Cursor::new(&source)).read_info().unwrap();
        assert!(scale(reader, &mut [0u8; 32][..], 8).is_err());
        let reader = Decoder::new(Cursor::new(&source[..source.len() - 12]))
            .read_info()
            .unwrap();
        assert!(scale(reader, io::sink(), 8).is_err());
    }
}
