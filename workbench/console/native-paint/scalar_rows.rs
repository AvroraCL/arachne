//! Shared native/WASM scalar resampling. R is data, not color. Only stroke
//! masks multiply R by alpha, and that product is filtered before rounding.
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
    let red = |pixel: &[u8]| {
        let value = |offset| {
            if bytes == 1 {
                pixel[offset] as f64
            } else {
                u16::from_be_bytes([pixel[offset], pixel[offset + 1]]) as f64
            }
        };
        if weighted {
            value(0) * value(stride - bytes) / (if bytes == 1 { 255. } else { 65535. })
        } else {
            value(0)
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
    let mut out = vec![0; side * bytes];
    if w == side && h == side {
        for _ in 0..side {
            read(&mut |row| {
                for (dest, src) in out.chunks_exact_mut(bytes).zip(row.chunks_exact(stride)) {
                    if weighted {
                        store(dest, red(src));
                    } else {
                        dest.copy_from_slice(&src[..bytes]);
                    }
                }
            })?;
            stream.write_all(&out)?;
        }
        return Ok(());
    }
    // Only hold horizontal rows still needed by the vertical filter.
    let axis = |n| windows(n, side, 0.0, n as f32, Kernel::Lanczos, |v| v);
    let xs = axis(w);
    let mut band = VecDeque::<Vec<f64>>::new();
    let mut top = 0;
    for window in axis(h) {
        while top < window.start {
            band.pop_front();
            top += 1;
        }
        while band.len() < window.weights.len() {
            read(&mut |row| {
                let data = |i: usize| red(&row[i * stride..]);
                band.push_back(xs.iter().map(|x| filter(x, data)).collect());
            })?;
        }
        for (x, dest) in out.chunks_exact_mut(bytes).enumerate() {
            store(dest, filter(&window, |j| band[j - top][x]));
        }
        stream.write_all(&out)?;
    }
    Ok(())
}
