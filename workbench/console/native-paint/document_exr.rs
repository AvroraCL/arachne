//! ZIP scanline EXR export from the document's top-down 8-bit RGBA pixels.

use crate::exr_scanlines::{image_header, pack_channels};
use std::fs::File;
use std::io::{self, BufWriter, Error, ErrorKind, Seek, SeekFrom, Write};
use std::slice::{from_raw_parts, from_raw_parts_mut};
use zlib_rs::{compress_bound, Deflate, DeflateFlush, Status};

const BLOCK_ROWS: usize = 16;
const IDENTITY: [[f32; 3]; 3] = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];

fn round_half(value: f32) -> u16 {
    let bits = value.to_bits();
    let sign = ((bits >> 16) & 0x8000) as u16;
    let exponent = ((bits >> 23) & 255) as i32 - 127;
    let fraction = bits & 0x7f_ffff;
    let (base, mantissa, shift) = match exponent {
        ..=-26 => return sign,
        -25..=-15 => (0, fraction | 0x80_0000, -exponent - 1),
        -14..=15 => (((exponent + 15) as u16) << 10, fraction, 13),
        128 if fraction != 0 => return sign | 0x7c00 | ((fraction >> 13) as u16).max(1),
        _ => return sign | 0x7c00,
    };
    let whole = mantissa >> shift;
    let remainder = mantissa & ((1 << shift) - 1);
    let half = 1 << (shift - 1);
    let round_up = remainder > half || (remainder == half && whole & 1 != 0);
    sign | (base + whole as u16 + u16::from(round_up))
}

fn predict_zip(raw: &[u8], packed: &mut [u8]) {
    // The predictor sees the even bytes followed by the odd bytes.
    let mut previous = 128_u8;
    for (dst, &value) in packed.iter_mut().zip(raw.iter().step_by(2).chain(raw[1..].iter().step_by(2))) {
        *dst = value.wrapping_sub(previous).wrapping_add(128);
        previous = value;
    }
}

struct Document<'a> {
    pixels: *const u8,
    pitch: isize,
    width: usize,
    height: usize,
    half: bool,
    linear: &'a [f32; 256],
    matrix: Option<&'a [[f32; 3]; 3]>,
    primaries: &'a [f32; 8],
    color_id: &'a [u8],
}

impl Document<'_> {
    fn row(&self, y: usize) -> impl Iterator<Item = [f32; 4]> + '_ {
        // The FFI caller lends a valid packed row, including for a crop or
        // a reversed view where pitch need not equal the row width.
        let pixels = unsafe { from_raw_parts(self.pixels.offset(y as isize * self.pitch).cast::<[u8; 4]>(), self.width) };
        pixels.iter().map(|&[r, g, b, alpha]| {
            let [r, g, b] = [r, g, b].map(|value| self.linear[value as usize]);
            let [r, g, b] = self.matrix.map_or([r, g, b], |matrix| {
                matrix.map(|[x, y, z]| b.mul_add(z, g.mul_add(y, r * x)))
            });
            let alpha = f32::from(alpha) / 255.0;
            [r * alpha, g * alpha, b * alpha, alpha]
        })
    }

    fn write(&self, output: File) -> io::Result<()> {
        let mut header = vec![0; 512 + self.color_id.len()];
        let header_len = image_header(&mut header, self.width as u32, self.height as u32,
            self.half, self.primaries, self.color_id, 3).used;
        let mut offsets = vec![0; self.height.div_ceil(BLOCK_ROWS) * 8];
        let mut offset = (header_len + offsets.len()) as u64;
        let mut file = BufWriter::new(output);
        file.write_all(&header[..header_len])?;
        file.write_all(&offsets)?;

        let stride = self.width * if self.half { 8 } else { 16 };
        let bytes = stride * BLOCK_ROWS;
        let mut raw = vec![0; bytes];
        let mut packed = vec![0; bytes];
        let mut compressed = vec![0; compress_bound(bytes)];
        let mut zip = Deflate::new(4, true, 15);
        for (top, entry) in (0..self.height).step_by(BLOCK_ROWS).zip(offsets.chunks_exact_mut(8)) {
            let rows = BLOCK_ROWS.min(self.height - top);
            let raw = &mut raw[..rows * stride];
            for (row, dst) in raw.chunks_exact_mut(stride).enumerate() {
                let pixels = self.row(top + row);
                if self.half {
                    pack_channels(dst, pixels, |value| round_half(value).to_le_bytes());
                } else {
                    pack_channels(dst, pixels, f32::to_le_bytes);
                }
            }
            let packed = &mut packed[..raw.len()];
            predict_zip(raw, packed);
            zip.reset();
            let status = zip.compress(packed, &mut compressed, DeflateFlush::Finish)
                .map_err(|error| Error::other(format!("OpenEXR ZIP: {error:?}")))?;
            if status != Status::StreamEnd {
                return Err(Error::other("OpenEXR ZIP stream was not completed"));
            }
            let size = zip.total_out() as usize;
            let content = if size < raw.len() { &compressed[..size] } else { raw };
            entry.copy_from_slice(&offset.to_le_bytes());
            offset += 8 + content.len() as u64;
            file.write_all(&(top as u32).to_le_bytes())?;
            file.write_all(&(content.len() as u32).to_le_bytes())?;
            file.write_all(content)?;
        }
        file.seek(SeekFrom::Start(header_len as u64))?;
        file.write_all(&offsets)?;
        file.flush()
    }
}

/// # Safety
/// Path and color ID have their supplied lengths. Source describes height
/// initialized rows of width RGBA bytes per channel at the signed pitch.
/// Tables have the named lengths. The writable error buffer holds capacity
/// bytes and does not alias inputs. A nonzero return is its error message size.
#[no_mangle]
pub unsafe extern "C" fn arachne_write_document_exr_v1(
    path: *const u8,
    path_len: usize,
    pixels: *const u8,
    pitch: isize,
    dimensions: &[usize; 2],
    half: bool,
    linear: &[f32; 256],
    matrix: &[[f32; 3]; 3],
    primaries: &[f32; 8],
    color_id: *const u8,
    id_len: usize,
    error: *mut u8,
    capacity: usize,
) -> usize {
    let path = unsafe { from_raw_parts(path, path_len) };
    let color_id = unsafe { from_raw_parts(color_id, id_len) };
    let [width, height] = *dimensions;
    let result = std::str::from_utf8(path)
        .map_err(|error| Error::new(ErrorKind::InvalidInput, error))
        .and_then(File::create)
        .and_then(|file| Document { pixels, pitch, width, height, half, linear,
            matrix: (*matrix != IDENTITY).then_some(matrix), primaries, color_id }.write(file));
    match result {
        Ok(()) => 0,
        Err(message) => {
            let message = message.to_string();
            let count = message.len().min(capacity);
            let dst = unsafe { from_raw_parts_mut(error, count) };
            dst.copy_from_slice(&message.as_bytes()[..count]);
            count
        }
    }
}
