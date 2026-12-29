//! Shared native/WASM data resampling. Only stroke masks and overlays
//! filter the product of each stored sample and alpha before rounding.
use super::filter::{windows, Kernel, Window};
use png::BitDepth;
use std::{
    collections::VecDeque,
    io::{self, BufRead, Seek, Write},
};

fn invalid() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "瓦片贴图行不完整")
}

fn filter(window: &Window<f64>, value: impl Fn(usize) -> f64) -> f64 {
    window
        .weights
        .iter()
        .enumerate()
        .map(|(i, w)| w * value(window.start + i))
        .sum()
}

pub(super) fn write<R: BufRead + Seek>(
    reader: &mut png::Reader<R>,
    side: usize,
    coverage: bool,
    stream: &mut dyn Write,
) -> io::Result<()> {
    write_rows::<1, _>(reader, side, coverage, &mut |row| stream.write_all(row))
}

// Only the brush codec needs a separate alpha plane. The same resampling
// code handles the opaque R and coverage-only native paths without paying
// for a second component on those paths.
#[allow(dead_code)]
pub(super) fn write_overlay<R: BufRead + Seek>(
    reader: &mut png::Reader<R>,
    side: usize,
    rgb: bool,
    stream: &mut dyn Write,
) -> io::Result<()> {
    if rgb {
        return write_rows::<4, _>(reader, side, true, &mut |row| stream.write_all(row));
    }
    write_rows::<2, _>(reader, side, true, &mut |row| stream.write_all(row))
}

pub(super) fn write_rows<const N: usize, R: BufRead + Seek>(
    reader: &mut png::Reader<R>,
    side: usize,
    coverage: bool,
    emit: &mut dyn FnMut(&[u8]) -> io::Result<()>,
) -> io::Result<()> {
    let src = reader.info();
    let (w, h) = (src.width as usize, src.height as usize);
    let (color, depth) = reader.output_color_type();
    let bytes = match depth {
        BitDepth::Eight => 1,
        BitDepth::Sixteen => 2,
        _ => return Err(invalid()),
    };
    let stride = bytes * color.samples();
    // Adam7 rows are not ordered. Only that case needs a complete frame.
    let mut frame = Vec::new();
    if src.interlaced {
        let len = reader.output_buffer_size().ok_or_else(invalid)?;
        frame.try_reserve_exact(len).map_err(io::Error::other)?;
        frame.resize(len, 0);
        let info = reader.next_frame(&mut frame).map_err(io::Error::other)?;
        if info.buffer_size() != w * h * stride {
            return Err(invalid());
        }
    }
    let weighted = coverage && color.samples() % 2 == 0;
    let lane = |k: usize| if color.samples() >= 3 { k * bytes } else { 0 };
    let full = if bytes == 1 { 255. } else { 65535. };
    let component = |pixel: &[u8], k: usize| {
        let value = |offset| {
            if bytes == 1 {
                pixel[offset] as f64
            } else {
                u16::from_be_bytes([pixel[offset], pixel[offset + 1]]) as f64
            }
        };
        if N > 1 && k == N - 1 {
            if weighted {
                value(stride - bytes)
            } else {
                full
            }
        } else if weighted {
            value(lane(k)) * value(stride - bytes) / full
        } else {
            value(lane(k))
        }
    };
    let store = |pixel: &mut [u8], value: f64| {
        let n = value.round();
        if bytes == 1 {
            pixel[0] = n as u8;
        } else {
            pixel.copy_from_slice(&(n as u16).to_be_bytes());
        }
    };
    let mut y = 0;
    let mut read = |consume: &mut dyn FnMut(&[u8])| -> io::Result<()> {
        if frame.is_empty() {
            let row = reader
                .next_row()
                .map_err(io::Error::other)?
                .ok_or_else(invalid)?;
            if row.data().len() != w * stride {
                return Err(invalid());
            }
            consume(row.data());
        } else {
            consume(
                frame
                    .get(y * w * stride..(y + 1) * w * stride)
                    .ok_or_else(invalid)?,
            );
        }
        y += 1;
        Ok(())
    };
    let mut out = vec![0; side * bytes * N];
    if w == side && h == side {
        for _ in 0..side {
            read(&mut |row| {
                for (dest, src) in out
                    .chunks_exact_mut(bytes * N)
                    .zip(row.chunks_exact(stride))
                {
                    if N > 1 {
                        let (samples, alpha) = dest.split_at_mut(bytes * (N - 1));
                        for (k, sample) in samples.chunks_exact_mut(bytes).enumerate() {
                            sample.copy_from_slice(&src[lane(k)..lane(k)+bytes]);
                        }
                        store(alpha, component(src, N - 1));
                    } else if weighted {
                        store(dest, component(src, 0));
                    } else {
                        dest.copy_from_slice(&src[..bytes]);
                    }
                }
            })?;
            emit(&out)?;
        }
        return Ok(());
    }
    // Only hold horizontal rows still needed by the vertical filter.
    let axis = |n| windows(n, side, 0.0, n as f32, Kernel::Lanczos, |v| v);
    let xs = axis(w);
    let mut band = VecDeque::<Vec<[f64; N]>>::new();
    let mut top = 0;
    for window in axis(h) {
        while top < window.start {
            band.pop_front();
            top += 1;
        }
        while band.len() < window.weights.len() {
            read(&mut |row| {
                band.push_back(
                    xs.iter()
                        .map(|x| {
                            std::array::from_fn(|k| filter(x, |i| component(&row[i * stride..], k)))
                        })
                        .collect(),
                );
            })?;
        }
        for (x, dest) in out.chunks_exact_mut(bytes * N).enumerate() {
            let at = |k: usize| filter(&window, |j| band[j - top][x][k]);
            if N > 1 {
                // Filter associated values first. Dividing before the
                // vertical pass would bleed hidden RGB into the edges.
                let alpha = at(N - 1);
                let (samples, coverage) = dest.split_at_mut(bytes * (N - 1));
                for (k, sample) in samples.chunks_exact_mut(bytes).enumerate() {
                    let value = if alpha >= 0.5 { at(k) * full / alpha } else { 0. };
                    store(sample, value);
                }
                store(coverage, alpha);
            } else {
                store(dest, at(0));
            }
        }
        emit(&out)?;
    }
    Ok(())
}
