//! ZIP scanline EXR export from packed RGBA8 or linear composition bands.

use crate::color_pixels::working_decode_table;
use crate::exr_scanlines::{image_header, pack_channels};
use crate::registration_cache::write_error;
use serde::Deserialize;
use std::fs::File;
use std::io::{self, BufWriter, Error, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::slice::from_raw_parts;
use zlib_rs::{compress_bound, Deflate, DeflateFlush, Status};

const BLOCK_ROWS: usize = 16;
type ColorMatrix = [[f64; 3]; 3];
const IDENTITY: ColorMatrix = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];

pub(crate) fn inverse([[a, b, c], [d, e, f], [g, h, i]]: ColorMatrix) -> ColorMatrix {
    let adj = [
        [e * i - f * h, c * h - b * i, b * f - c * e],
        [f * g - d * i, a * i - c * g, c * d - a * f],
        [d * h - e * g, b * g - a * h, a * e - b * d],
    ];
    let det = a * adj[0][0] + b * adj[1][0] + c * adj[2][0];
    adj.map(|row| row.map(|value| value / det))
}

fn color_matrix(
    source: Option<&ColorMatrix>, inverse_source: bool, target: Option<&ColorMatrix>,
) -> Option<[[f32; 3]; 3]> {
    let source = *source?;
    let source = if inverse_source { inverse(source) } else { source };
    let target = target.unwrap_or(&IDENTITY);
    // Compose in f64 before rounding once to the EXR scanline precision.
    let matrix = target.map(|[r, g, b]| std::array::from_fn(|column| {
        (r * source[0][column] + g * source[1][column] + b * source[2][column]) as f32
    }));
    (matrix != IDENTITY.map(|row| row.map(|value| value as f32))).then_some(matrix)
}

#[cfg(unix)]
fn destination_path(bytes: &[u8]) -> PathBuf {
    use std::{ffi::OsStr, os::unix::ffi::OsStrExt};
    PathBuf::from(OsStr::from_bytes(bytes))
}

#[cfg(windows)]
fn destination_path(bytes: &[u8]) -> PathBuf {
    use std::{ffi::OsString, os::windows::ffi::OsStringExt};
    let wide: Vec<_> = bytes.chunks_exact(2).map(|b| u16::from_le_bytes([b[0], b[1]])).collect();
    PathBuf::from(OsString::from_wide(&wide))
}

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

fn rgba8_row<'a>(
    pixels: &'a [[u8; 4]], linear: &'a [f32; 256], matrix: Option<&'a [[f32; 3]; 3]>,
) -> impl Iterator<Item = [f32; 4]> + 'a {
    pixels.iter().map(move |&[r, g, b, alpha]| {
        let [r, g, b] = [r, g, b].map(|value| linear[value as usize]);
        let [r, g, b] = matrix.map_or([r, g, b], |matrix| {
            matrix.map(|[x, y, z]| b.mul_add(z, g.mul_add(y, r * x)))
        });
        let alpha = f32::from(alpha) / 255.0;
        [r * alpha, g * alpha, b * alpha, alpha]
    })
}

impl Document<'_> {
    fn write(&self, output: File) -> io::Result<()> {
        let mut file = BufWriter::new(output);
        let mut writer = ZipRows::new(&mut file, [self.width, self.height], self.half, self.primaries, self.color_id)?;
        for y in 0..self.height {
            // The FFI caller lends a packed row, possibly with negative pitch.
            let pixels = unsafe { from_raw_parts(self.pixels.offset(y as isize * self.pitch).cast::<[u8; 4]>(), self.width) };
            writer.row(rgba8_row(pixels, self.linear, self.matrix))?;
        }
        writer.finish()
    }
}

// The compositor can produce arbitrary band heights. Retain one ZIP block,
// including across band boundaries, and finalize the table after the last row.
struct ZipRows<'a> {
    file: &'a mut BufWriter<File>,
    half: bool,
    height: usize,
    y: usize,
    stride: usize,
    header_len: usize,
    offsets: Vec<u8>,
    offset: u64,
    raw: Vec<u8>,
    packed: Vec<u8>,
    compressed: Vec<u8>,
    zip: Deflate,
}

impl<'a> ZipRows<'a> {
    fn new(file: &'a mut BufWriter<File>, [width, height]: [usize; 2], half: bool,
        primaries: &[f32; 8], color_id: &[u8]) -> io::Result<Self> {
        if width == 0 || height == 0 {
            return Err(Error::other("OpenEXR 尺寸无效"));
        }
        let mut header = vec![0; 512 + color_id.len()];
        let header_len = image_header(&mut header, width as u32, height as u32,
            half, primaries, color_id, 3).used;
        let offsets = vec![0; height.div_ceil(BLOCK_ROWS) * 8];
        file.write_all(&header[..header_len])?;
        file.write_all(&offsets)?;
        let stride = width * if half { 8 } else { 16 };
        let bytes = stride * BLOCK_ROWS;
        Ok(Self {
            file, half, height, y: 0, stride, header_len,
            offset: (header_len + offsets.len()) as u64, offsets,
            raw: vec![0; bytes], packed: vec![0; bytes],
            compressed: vec![0; compress_bound(bytes)], zip: Deflate::new(4, true, 15),
        })
    }

    fn row(&mut self, pixels: impl Iterator<Item = [f32; 4]>) -> io::Result<()> {
        if self.y >= self.height {
            return Err(Error::other("OpenEXR 行数超过画板高度"));
        }
        let index = self.y % BLOCK_ROWS;
        let dst = &mut self.raw[index * self.stride..][..self.stride];
        if self.half {
            pack_channels(dst, pixels, |value| round_half(value).to_le_bytes());
        } else {
            pack_channels(dst, pixels, f32::to_le_bytes);
        }
        let top = self.y - index;
        self.y += 1;
        if index + 1 < BLOCK_ROWS && self.y < self.height {
            return Ok(());
        }
        let raw = &self.raw[..(index + 1) * self.stride];
        let packed = &mut self.packed[..raw.len()];
        predict_zip(raw, packed);
        self.zip.reset();
        let status = self.zip.compress(packed, &mut self.compressed, DeflateFlush::Finish)
            .map_err(|error| Error::other(format!("OpenEXR ZIP: {error:?}")))?;
        if status != Status::StreamEnd {
            return Err(Error::other("OpenEXR ZIP stream was not completed"));
        }
        let size = self.zip.total_out() as usize;
        let content = if size < raw.len() { &self.compressed[..size] } else { raw };
        self.offsets[top / BLOCK_ROWS * 8..][..8].copy_from_slice(&self.offset.to_le_bytes());
        self.offset += 8 + content.len() as u64;
        self.file.write_all(&(top as u32).to_le_bytes())?;
        self.file.write_all(&(content.len() as u32).to_le_bytes())?;
        self.file.write_all(content)
    }

    fn finish(self) -> io::Result<()> {
        if self.y != self.height {
            return Err(Error::other("OpenEXR 行数不足"));
        }
        self.file.seek(SeekFrom::Start(self.header_len as u64))?;
        self.file.write_all(&self.offsets)?;
        self.file.flush()
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ExrOutput {
    space: String,
    bit_depth: u8,
    primaries: [f32; 8],
    source_matrix: Option<[f64; 9]>,
    inverse_source: bool,
    target_matrix: Option<[f64; 9]>,
}

impl ExrOutput {
    fn matrix(&self) -> Option<[[f32; 3]; 3]> {
        let matrix = |flat: [f64; 9]| std::array::from_fn(|i| [flat[i * 3], flat[i * 3 + 1], flat[i * 3 + 2]]);
        let source = self.source_matrix.map(matrix);
        let target = self.target_matrix.map(matrix);
        color_matrix(source.as_ref(), self.inverse_source, target.as_ref())
    }

    pub(crate) fn write_linear(
        &self, path: &Path, size: [usize; 2],
        compose: impl FnOnce(&mut dyn FnMut(&[u8]) -> io::Result<()>) -> Result<(), Box<dyn std::error::Error>>,
    ) -> Result<(), Box<dyn std::error::Error>> {
        let matrix = self.matrix();
        crate::new_output::write_new(path, |out| {
            let mut writer = ZipRows::new(out, size, self.bit_depth == 16, &self.primaries, self.space.as_bytes())?;
            compose(&mut |band| {
                let stride = size[0] * 16;
                if !band.len().is_multiple_of(stride) {
                    return Err(Error::other("OpenEXR 行宽不匹配"));
                }
                for row in band.chunks_exact(stride) {
                    writer.row(row.as_chunks::<16>().0.iter().map(|bytes| {
                        let [r, g, b, a] = std::array::from_fn(|i| f32::from_ne_bytes(bytes.as_chunks::<4>().0[i]));
                        // RGB is already linear and premultiplied. Conversion
                        // between RGB primaries is linear too.
                        let [r, g, b] = matrix.map_or([r, g, b], |m| {
                            m.map(|[x, y, z]| b.mul_add(z, g.mul_add(y, r * x)))
                        });
                        [r, g, b, a]
                    }))?;
                }
                Ok(())
            })?;
            Ok(writer.finish()?)
        })
    }

    pub(crate) fn write_frame(
        self, path: &Path, source: &[[f32; 4]], side: usize,
        frame: &crate::bicubic_resize::PreviewFrame, working: &str,
    ) -> Result<(), Box<dyn std::error::Error>> {
        let matrix = self.matrix();
        let linear = working_decode_table(working);
        crate::new_output::write_new(path, |out| {
            let mut writer = ZipRows::new(out, frame.target, self.bit_depth == 16, &self.primaries, self.space.as_bytes())?;
            crate::framed_document::rgba_bands(source, side, frame, working, |pixels| {
                for row in pixels.chunks_exact(frame.target[0]) {
                    writer.row(rgba8_row(row, &linear, matrix.as_ref()))?;
                }
                Ok(())
            })?;
            Ok(writer.finish()?)
        })
    }
}

/// # Safety
/// Path and color ID have their supplied lengths. The path is native bytes on
/// Unix or little-endian UTF-16 code units on Windows. Source describes height
/// initialized rows of width RGBA bytes per channel at the signed pitch.
/// The source color space has space_length readable bytes. Matrices point to
/// initialized values. The writable error buffer holds capacity bytes and does
/// not alias inputs. A nonzero return is its error message size.
#[no_mangle]
pub unsafe extern "C" fn arachne_write_document_exr_v3(
    path: *const u8,
    path_len: usize,
    pixels: *const u8,
    pitch: isize,
    dimensions: &[usize; 2],
    half: bool,
    space: *const u8,
    space_length: usize,
    source: Option<&ColorMatrix>,
    inverse_source: bool,
    target: Option<&ColorMatrix>,
    primaries: &[f32; 8],
    color_id: *const u8,
    id_len: usize,
    error: *mut u8,
    capacity: usize,
) -> usize {
    let path = unsafe { from_raw_parts(path, path_len) };
    let color_id = unsafe { from_raw_parts(color_id, id_len) };
    let Ok(space) = std::str::from_utf8(unsafe { from_raw_parts(space, space_length) }) else {
        return write_error(Err("invalid working color space".into()), error, capacity);
    };
    let [width, height] = *dimensions;
    let linear = working_decode_table(space);
    let matrix = color_matrix(source, inverse_source, target);
    let result = File::create(destination_path(path)).and_then(|file|
        Document { pixels, pitch, width, height, half, linear: &linear,
            matrix: matrix.as_ref(), primaries, color_id }.write(file));
    write_error(result.map_err(Into::into), error, capacity)
}
