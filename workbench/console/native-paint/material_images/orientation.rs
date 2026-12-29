//! Apply EXIF orientation to packed samples before any color conversion.
use super::source_coordinates;
use std::io;

pub(crate) fn oriented_rows(
    bytes: &[u8],
    size: [usize; 2],
    step: usize,
    orientation: u8,
    mut write: impl FnMut(&[u8]) -> io::Result<()>,
) -> io::Result<()> {
    let stride = size[0] * step;
    if stride == 0 || bytes.len() != stride * size[1] {
        return Err(io::ErrorKind::InvalidData.into());
    }
    // Common, unrotated sources can be passed directly to the encoder.
    if !matches!(orientation, 2 | 3 | 5..=8) {
        for y in 0..size[1] {
            let row = if orientation == 4 { size[1] - y - 1 } else { y };
            write(&bytes[row * stride..(row + 1) * stride])?;
        }
        return Ok(());
    }
    match step {
        1 => reorder::<1>(bytes, size, orientation, &mut write),
        2 => reorder::<2>(bytes, size, orientation, &mut write),
        3 => reorder::<3>(bytes, size, orientation, &mut write),
        4 => reorder::<4>(bytes, size, orientation, &mut write),
        6 => reorder::<6>(bytes, size, orientation, &mut write),
        8 => reorder::<8>(bytes, size, orientation, &mut write),
        _ => Err(io::ErrorKind::InvalidData.into()),
    }
}

fn reorder<const STEP: usize>(
    bytes: &[u8],
    [w, h]: [usize; 2],
    orientation: u8,
    write: &mut dyn FnMut(&[u8]) -> io::Result<()>,
) -> io::Result<()> {
    let pixels = bytes.as_chunks::<STEP>().0;
    if orientation <= 3 {
        let mut row = vec![[0; STEP]; w];
        for y in 0..h {
            let [_, sy] = source_coordinates(orientation, [w, h], 0, y);
            row.copy_from_slice(&pixels[sy * w..(sy + 1) * w]);
            row.reverse();
            write(row.as_flattened())?;
        }
        return Ok(());
    }
    // Each output row reads an input column. Copy adjacent columns together
    // so each source cache line feeds multiple rows. At most 1 MiB for RGBA16.
    const ROWS: usize = 16;
    let mut band = vec![[0; STEP]; h * w.min(ROWS)];
    for y in (0..w).step_by(ROWS) {
        let count = ROWS.min(w - y);
        let rows = &mut band[..h * count];
        for x in 0..h {
            let [sx, sy] = source_coordinates(orientation, [w, h], x, y);
            let first = sy * w + sx;
            for (i, row) in rows.chunks_exact_mut(h).enumerate() {
                row[x] = pixels[if orientation < 7 {
                    first + i
                } else {
                    first - i
                }];
            }
        }
        for row in rows.chunks_exact(h) {
            write(row.as_flattened())?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn all_orientations_preserve_packed_samples_across_bands() {
        for [w, h] in [[1, 5], [7, 1], [16, 33], [35, 18]] {
            for step in [1, 2, 3, 4, 6, 8] {
                let bytes: Vec<u8> = (0..w * h * step).map(|n| n as u8).collect();
                for orientation in 1..=8 {
                    let [width, height] = if orientation >= 5 { [h, w] } else { [w, h] };
                    let mut y = 0;
                    oriented_rows(&bytes, [w, h], step, orientation, |row| {
                        assert_eq!(row.len(), width * step);
                        for (x, p) in row.chunks_exact(step).enumerate() {
                            let [sx, sy] = source_coordinates(orientation, [w, h], x, y);
                            let offset = (sy * w + sx) * step;
                            assert_eq!(p, &bytes[offset..offset + step]);
                        }
                        y += 1;
                        Ok(())
                    })
                    .unwrap();
                    assert_eq!(y, height);
                }
            }
        }
    }
}
