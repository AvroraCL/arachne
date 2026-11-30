//! Packed scanlines for the legacy NeXT and ThunderScan grayscale TIFF codecs.
//!
//! Format reference: LibTIFF tif_next.c and tif_thunder.c, see Rust-TIFF-LICENSES.txt.

use std::io::{self, Read};

fn byte(input: &mut impl Read) -> io::Result<u8> {
    let mut value = [0];
    input.read_exact(&mut value)?;
    Ok(value[0])
}

fn store(row: &mut [u8], index: usize, bits: usize, gray: u8) {
    let pixels_per_byte = 8 / bits;
    let shift = bits * (pixels_per_byte - 1 - index % pixels_per_byte);
    let mask = ((1 << bits) - 1) << shift;
    let packed = &mut row[index / pixels_per_byte];
    *packed = (*packed & !mask) | (gray << shift);
}

pub(crate) fn read_next(input: &mut impl Read, output: &mut [u8], width: usize) -> io::Result<()> {
    for row in output.chunks_exact_mut(width.div_ceil(4)) {
        row.fill(255);
        match byte(input)? {
            0 => input.read_exact(row)?,
            0x40 => {
                let mut header = [0; 4];
                input.read_exact(&mut header)?;
                let offset = usize::from(u16::from_be_bytes([header[0], header[1]]));
                let count = usize::from(u16::from_be_bytes([header[2], header[3]]));
                let span = row.get_mut(offset..offset + count).ok_or_else(|| {
                    io::Error::new(
                        io::ErrorKind::InvalidData,
                        "NeXT literal span exceeds the scanline",
                    )
                })?;
                input.read_exact(span)?;
            }
            mut code => {
                let mut offset = 0;
                loop {
                    let gray = code >> 6;
                    let count = usize::from(code & 63).min(width - offset);
                    for index in offset..offset + count {
                        store(row, index, 2, gray);
                    }
                    offset += count;
                    if offset == width {
                        break;
                    }
                    code = byte(input)?;
                }
            }
        }
    }
    Ok(())
}

pub(crate) fn read_thunder(input: &mut impl Read, output: &mut [u8], width: usize) -> io::Result<()> {
    for row in output.chunks_exact_mut(width.div_ceil(2)) {
        row.fill(0);
        let mut offset = 0;
        let mut previous = 0u8;
        while offset < width {
            let code = byte(input)?;
            match code >> 6 {
                0 => {
                    let count = usize::from(code & 63);
                    if count > width - offset {
                        return Err(io::Error::new(
                            io::ErrorKind::InvalidData,
                            "ThunderScan run exceeds the scanline",
                        ));
                    }
                    for index in offset..offset + count {
                        store(row, index, 4, previous);
                    }
                    offset += count;
                }
                mode @ (1 | 2) => {
                    let bits = usize::from(mode) + 1;
                    let skip = 1u8 << (bits - 1);
                    for slot in (0..6 / bits).rev() {
                        let delta = (code >> (slot * bits)) & (2 * skip - 1);
                        if delta != skip {
                            let signed = if delta < skip {
                                delta as i8
                            } else {
                                delta as i8 - (2 * skip) as i8
                            };
                            previous = previous.wrapping_add_signed(signed) & 15;
                            store(row, offset, 4, previous);
                            offset += 1;
                            if offset == width {
                                break;
                            }
                        }
                    }
                }
                _ => {
                    previous = code & 15;
                    store(row, offset, 4, previous);
                    offset += 1;
                }
            }
        }
    }
    Ok(())
}
