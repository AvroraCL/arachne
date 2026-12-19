//! Decode Radiance scanlines directly into the same linear box filter as
//! EXR. Never allocate a full-resolution floating point HDR intermediate.
use std::slice;

fn scanline(input: &mut &[u8], planes: &mut [u8], width: usize) -> Option<()> {
    if input.get(..4)? != [2, 2, (width >> 8) as u8, width as u8] {
        return None;
    }
    *input = &input[4..];
    for line in planes.chunks_exact_mut(width) {
        let mut tail = line;
        while !tail.is_empty() {
            let (&code, rest) = input.split_first()?;
            let run = code > 128;
            let n = if run {
                code as usize - 128
            } else {
                code as usize
            };
            if n == 0 {
                return None;
            }
            let (dst, next) = tail.split_at_mut_checked(n)?;
            tail = next;
            if run {
                dst.fill(*rest.first()?);
                *input = &rest[1..];
            } else {
                dst.copy_from_slice(rest.get(..n)?);
                *input = &rest[n..];
            }
        }
    }
    Some(())
}

// mode 0: interleaved Radiance, 1: channel RLE, 2: linear EXR floats.
// Radiance is north-first, project pixels are south-first.
fn filter(
    data: &mut [u8],
    width: usize,
    target: usize,
    start: usize,
    rows: usize,
    mode: u32,
) -> Option<()> {
    let (info, buf) = data.split_at_mut_checked(16)?;
    let (out, src) = buf.split_at_mut_checked(rows * target * 4)?;
    let mut input = &src[..];
    let mut peak = 0f64;
    let mut brightest = usize::MAX;
    let mut planes = vec![0; width * 4];
    let mut line = vec![[0f64; 3]; target];
    let mut last = None;
    for step in start..start + rows {
        let y = if mode == 2 {
            step
        } else {
            target / 2 - 1 - step
        };
        let row_count = ((y + 1) * width / target - y * width / target).max(1);
        // Tiny skies are upscaled in one band. Reuse each decoded source line.
        let first = y * width / target;
        if last != Some(first) {
            last = Some(first);
            line.fill([0.; 3]);
            for _ in 0..row_count {
                let raw = if mode == 1 {
                    scanline(&mut input, &mut planes, width)?;
                    &planes[..]
                } else {
                    let (row, rest) =
                        input.split_at_checked(width * if mode == 2 { 16 } else { 4 })?;
                    input = rest;
                    row
                };
                for (x, pixel) in line.iter_mut().enumerate() {
                    let left = x * width / target;
                    for i in left..((x + 1) * width / target).max(left + 1) {
                        if mode == 2 {
                            for c in 0..3 {
                                let k = 16 * i + 4 * c;
                                let v = f32::from_le_bytes(raw[k..k + 4].try_into().ok()?);
                                if v.is_nan() || v == f32::INFINITY {
                                    return None;
                                }
                                pixel[c] += v.max(0.) as f64;
                            }
                        } else {
                            let at = |c: usize| {
                                if mode == 1 {
                                    raw[c * width + i]
                                } else {
                                    raw[4 * i + c]
                                }
                            };
                            // Preserve HDRLoader's 255 divisor and its f32 rounding.
                            let scale = f64::from_bits((at(3) as u64 + 895) << 52) / 255.;
                            for c in 0..3 {
                                pixel[c] += (at(c) as f64 * scale) as f32 as f64;
                            }
                        }
                    }
                }
            }
        }
        for (x, &rgb) in line.iter().enumerate() {
            let count = (row_count * ((x + 1) * width / target - x * width / target).max(1)) as f64;
            let m = rgb[0].max(rgb[1]).max(rgb[2]) / count;
            let id = y * target + x;
            let k = ((step - start) * target + x) * 4;
            if m == 0. {
                out[k..k + 4].fill(0);
                continue;
            }
            if y >= target / 4 && (m > peak || (m == peak && id < brightest)) {
                brightest = id;
                peak = m;
            }
            let e = (((m.to_bits() >> 52) as i32) - 1022).clamp(-127, 15);
            let scale = f64::from_bits(((1031 - e) as u64) << 52) / count;
            for c in 0..3 {
                out[k + c] = (rgb[c] * scale) as u8;
            }
            out[k + 3] = (128 + e) as u8;
        }
    }
    info[..8].copy_from_slice(&peak.to_le_bytes());
    info[8..12].copy_from_slice(&(brightest as u32).to_le_bytes());
    info[12..].copy_from_slice(&((src.len() - input.len()) as u32).to_le_bytes());
    Some(())
}

/// # Safety
/// Caller owns a writable arena containing header, output band and source bytes.
#[no_mangle]
pub unsafe extern "C" fn panorama_band(
    ptr: *mut u8,
    len: usize,
    width: usize,
    target: usize,
    start: usize,
    rows: usize,
    mode: u32,
) -> bool {
    if !(2..=8192).contains(&width)
        || !matches!(target, 512 | 1024 | 2048 | 4096)
        || start > target / 2
        || rows > target / 2 - start
        || mode > 2
    {
        return false;
    }
    filter(
        unsafe { slice::from_raw_parts_mut(ptr, len) },
        width,
        target,
        start,
        rows,
        mode,
    )
    .is_some()
}
