//! Split the packed material reply into the viewport's RGBA maps.

use crate::transfer::working_component;
use core::slice::{from_raw_parts, from_raw_parts_mut};
use serde_json::{json, Value};

const COVERAGE: [[u8; 4]; 4] = [
    [0, 0, 0, 255],
    [232, 92, 72, 255],
    [235, 169, 60, 255],
    [63, 215, 182, 255],
];

pub(super) fn channel_format(name: Option<&str>, outline: bool) -> [u32; 4] {
    let definitions = crate::material_graph::paint_channels();
    let spec = name.and_then(|key| definitions.get(key)).unwrap_or(&definitions["color"]);
    let offset = spec["offset"].as_u64().unwrap() as u32;
    let rgb = spec["type"] == "color";
    let components = match name {
        None => 0,
        Some("coverage") => 4,
        _ if rgb => 3,
        _ => 1,
    };
    let [r, g, b] = if rgb {
        let hex = spec["value"].as_str().unwrap();
        let at = |i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap();
        [at(1), at(3), at(5)]
    } else {
        [(spec["value"].as_f64().unwrap() * 255.0).round() as u8; 3]
    };
    let ink = match name {
        None => [240, 240, 240, 125],
        Some(_) if outline => [215, 215, 215, 255],
        _ => [0; 4],
    };
    [offset, components, u32::from_le_bytes([r, g, b, 255]), u32::from_le_bytes(ink)]
}

#[no_mangle]
pub extern "C" fn plan_live_material_sample(
    size: usize,
    stride: usize,
    u: f64,
    v: f64,
    output: &mut [f64; 6],
) {
    let limit = size - 1;
    let axis = |value: f64| {
        let coordinate = (value * size as f64 - 0.5).clamp(0.0, limit as f64);
        let start = coordinate as usize;
        (start, (start + 1).min(limit), coordinate - start as f64)
    };
    let (left, right, dx) = axis(u);
    let (top, bottom, dy) = axis(v);
    let offset = |row, column| ((row * size + column) * stride) as f64;
    *output = [
        offset(top, left),
        offset(top, right),
        offset(bottom, left),
        offset(bottom, right),
        dx,
        dy,
    ];
}

fn sample_live_material(
    stride: usize,
    dx: f64,
    dy: f64,
    records: &[[u8; 15]; 4],
    output: &mut [f64; 15],
) {
    let decode = working_component::<false>("srgb");
    let encode = working_component::<true>("srgb");
    let mix = |a, b, t| a + (b - a) * t;
    for (channel, value) in output.iter_mut().enumerate().take(stride) {
        if channel == 5 {
            continue;
        }
        let srgb = matches!(channel, 0..=2 | 10..=12);
        let rgb = srgb || matches!(channel, 6..=8);
        let [a, b, c, d] = records.map(|pixel| {
            let sample = f64::from(pixel[channel]) / 255.0;
            if srgb {
                decode(sample)
            } else {
                sample
            }
        });
        let linear = mix(mix(a, b, dx), mix(c, d, dx), dy);
        *value = if rgb {
            let encoded = if srgb { encode(linear) } else { linear };
            (encoded * 255.0).round()
        } else {
            linear
        };
    }
}

pub(super) fn sample_values(stride: usize, dx: f64, dy: f64, records: &[[u8; 15]; 4]) -> Value {
    let mut values = [0.0; 15];
    sample_live_material(stride, dx, dy, records, &mut values);
    let result = crate::material_graph::paint_channels().iter().map(|(name, spec)| {
        let offset = spec["offset"].as_u64().unwrap() as usize;
        let value = if offset >= stride {
            spec["value"].clone()
        } else if spec["type"] == "color" {
            let [r, g, b] = std::array::from_fn(|i| values[offset + i] as u8);
            json!(format!("#{r:02x}{g:02x}{b:02x}"))
        } else {
            json!(values[offset])
        };
        (name.clone(), value)
    }).collect();
    Value::Object(result)
}

fn pack<const STRIDE: usize>(
    pixels: &[u8],
    color: &mut [[u8; 4]],
    scalar: &mut [[u8; 4]],
    detail: Option<&mut [[u8; 4]]>,
    normal: Option<&mut [[u8; 4]]>,
    emission: Option<&mut [[u8; 4]]>,
    solo: Option<&[[u8; 4]]>,
) {
    let extended = STRIDE == 15;
    let records = pixels.chunks_exact(STRIDE);
    if solo.is_some() || color.is_empty() {
        if let Some(solo) = solo {
            for (&[r, g, b, _], rgba) in solo.iter().zip(color) {
                *rgba = [r, g, b, 255];
            }
        }
        for (record, scalar) in records.clone().zip(scalar) {
            *scalar = [if extended { record[14] } else { 255 }, record[4], record[3], 255];
        }
    } else {
        for ((record, color), scalar) in records.clone().zip(color).zip(scalar) {
            *color = [record[0], record[1], record[2], 255];
            *scalar = [if extended { record[14] } else { 255 }, record[4], record[3], 255];
        }
    }
    if let Some(detail) = detail {
        for (record, rgba) in records.clone().zip(detail) {
            let [height, alpha] = if extended { [record[9], record[13]] } else { [128, 255] };
            *rgba = [height, alpha, rgba[2], 255];
        }
    }
    if let Some(normal) = normal {
        for (record, rgba) in records.clone().zip(normal) {
            *rgba = if extended { [record[6], record[7], record[8], 255] } else { [128, 128, 255, 255] };
        }
    }
    if let Some(emission) = emission {
        for (record, rgba) in records.zip(emission) {
            *rgba = if extended { [record[10], record[11], record[12], 255] } else { [0, 0, 0, 255] };
        }
    }
}

/// # Safety
/// Pixels cover count records with stride 6 or 15. Each non-null RGBA
/// pointer covers count pixels. Writable maps never overlap each other
/// or the inputs. Detail is initialized so its reserved byte is retained.
#[no_mangle]
pub unsafe extern "C" fn pack_live_textures(
    pixels: *const u8,
    count: usize,
    stride: usize,
    color: *mut [u8; 4],
    scalar: *mut [u8; 4],
    detail: *mut [u8; 4],
    normal: *mut [u8; 4],
    emission: *mut [u8; 4],
    solo: *const [u8; 4],
    reuse_color: bool,
) {
    let (pixels, color, scalar, detail, normal, emission, solo) = unsafe {
        (
            from_raw_parts(pixels, count * stride),
            // A native color map can survive a scalar proxy promotion.
            if reuse_color && solo.is_null() { &mut [][..] } else { from_raw_parts_mut(color, count) },
            from_raw_parts_mut(scalar, count),
            (!detail.is_null()).then(|| from_raw_parts_mut(detail, count)),
            (!normal.is_null()).then(|| from_raw_parts_mut(normal, count)),
            (!emission.is_null()).then(|| from_raw_parts_mut(emission, count)),
            (!solo.is_null()).then(|| from_raw_parts(solo, count)),
        )
    };
    if stride == 15 {
        pack::<15>(pixels, color, scalar, detail, normal, emission, solo);
    } else {
        pack::<6>(pixels, color, scalar, detail, normal, emission, solo);
    }
}

// Native color already has a filtered mip chain. Reduce the linear maps
// directly into their GPU layout, without computing an unused sRGB proxy.
struct ProxyMaps<'a> {
    scalar: &'a mut [[u8; 4]],
    detail: Option<&'a mut [[u8; 4]]>,
    normal: Option<&'a mut [[u8; 4]]>,
    emission: Option<&'a mut [[u8; 4]]>,
}

impl ProxyMaps<'_> {
    fn reduce<const STRIDE: usize, const SCALE: usize>(&mut self, pixels: &[u8], width: usize) {
        let count = (SCALE * SCALE) as u32;
        let avg = |sum: u32| ((sum + count / 2) / count) as u8;
        let extended = STRIDE == 15;
        let detail = extended && self.detail.is_some();
        let normal = extended && self.normal.is_some();
        let emission = extended && self.emission.is_some();
        let mut dst = 0;
        for band in pixels.chunks_exact(width * STRIDE * SCALE) {
            for x in (0..width * STRIDE).step_by(STRIDE * SCALE) {
                let mut sum = [0u32; 15];
                for row in band.chunks_exact(width * STRIDE) {
                    for p in row[x..x + SCALE * STRIDE].chunks_exact(STRIDE) {
                        sum[3] += p[3] as u32;
                        sum[4] += p[4] as u32;
                        if extended {
                            sum[14] += p[14] as u32;
                            if detail {
                                sum[9] += p[9] as u32;
                                sum[13] += p[13] as u32;
                            }
                            if normal {
                                for i in 6..9 {
                                    sum[i] += p[i] as u32;
                                }
                            }
                            if emission {
                                for i in 10..13 {
                                    sum[i] += p[i] as u32;
                                }
                            }
                        }
                    }
                }
                let ao = if extended { avg(sum[14]) } else { 255 };
                self.scalar[dst] = [ao, avg(sum[4]), avg(sum[3]), 255];
                if let Some(map) = &mut self.detail {
                    map[dst] = if extended {
                        [avg(sum[9]), avg(sum[13]), 0, 255]
                    } else {
                        [128, 255, 0, 255]
                    };
                }
                if let Some(map) = &mut self.normal {
                    map[dst] = if extended {
                        [avg(sum[6]), avg(sum[7]), avg(sum[8]), 255]
                    } else {
                        [128, 128, 255, 255]
                    };
                }
                if let Some(map) = &mut self.emission {
                    map[dst] = if extended {
                        [avg(sum[10]), avg(sum[11]), avg(sum[12]), 255]
                    } else {
                        [0, 0, 0, 255]
                    };
                }
                dst += 1;
            }
        }
    }
}

/// # Safety
/// Input covers width * rows records. Disjoint output buffers hold one
/// RGBA per source pixel for color and one per reduced pixel for other maps.
#[no_mangle]
pub unsafe extern "C" fn pack_proxy_band(
    pixels: *const u8,
    width: usize,
    rows: usize,
    stride: usize,
    scale: usize,
    color: *mut [u8; 4],
    scalar: *mut [u8; 4],
    detail: *mut [u8; 4],
    normal: *mut [u8; 4],
    emission: *mut [u8; 4],
) -> bool {
    if !matches!(stride, 6 | 15)
        || !matches!(scale, 2 | 4 | 8)
        || !(1..=4096).contains(&width)
        || !(1..=64).contains(&rows)
        || width % scale != 0
        || rows % scale != 0
        || pixels.is_null()
        || scalar.is_null()
    {
        return false;
    }
    let count = width * rows / (scale * scale);
    let pixels = unsafe { from_raw_parts(pixels, width * rows * stride) };
    if !color.is_null() {
        let output = unsafe { from_raw_parts_mut(color, width * rows) };
        for (p, rgba) in pixels.chunks_exact(stride).zip(output) {
            *rgba = [p[0], p[1], p[2], 255];
        }
    }
    let mut maps = unsafe {
        ProxyMaps {
            scalar: from_raw_parts_mut(scalar, count),
            detail: (!detail.is_null()).then(|| from_raw_parts_mut(detail, count)),
            normal: (!normal.is_null()).then(|| from_raw_parts_mut(normal, count)),
            emission: (!emission.is_null()).then(|| from_raw_parts_mut(emission, count)),
        }
    };
    match (stride, scale) {
        (6, 2) => maps.reduce::<6, 2>(pixels, width),
        (6, 4) => maps.reduce::<6, 4>(pixels, width),
        (6, 8) => maps.reduce::<6, 8>(pixels, width),
        (15, 2) => maps.reduce::<15, 2>(pixels, width),
        (15, 4) => maps.reduce::<15, 4>(pixels, width),
        (15, 8) => maps.reduce::<15, 8>(pixels, width),
        _ => return false,
    }
    true
}

// A 2:1 fill baked into a square frame samples each source texel at
// -1/4 and +1/4. Averaging those two samples blurs the original by
// [1, 6, 1]/8. Recover its center from the two linear intervals instead.
// At band boundaries one interval suffices, so no look-ahead is needed.
fn restore_fill_axis(data: &mut [[u8; 4]], width: usize, rows: usize, vertical: bool) {
    use std::sync::OnceLock;
    static TABLES: OnceLock<([i32; 256], [u8; 16385])> = OnceLock::new();
    let (linear, srgb) = TABLES.get_or_init(|| {
        let decode = working_component::<false>("srgb");
        let encode = working_component::<true>("srgb");
        (
            std::array::from_fn(|i| (decode(i as f64 / 255.0) * 16384.0).round() as i32),
            std::array::from_fn(|i| (encode(i as f64 / 16384.0) * 255.0).round() as u8),
        )
    });
    let (step, len, out_width) = if vertical { (width, rows, width) } else { (1, width, width / 2) };
    for y in 0..rows / if vertical { 2 } else { 1 } {
        for x in 0..out_width {
            let pos = 2 * if vertical { y } else { x };
            let i = if vertical { pos * width + x } else { y * width + pos };
            let b = data[i];
            let c = data[i + step];
            let mut pixel = [255; 4];
            for k in 0..3 {
                let value = |p: [u8; 4]| linear[p[k] as usize];
                let left = if pos > 0 { 3 * value(b) - value(data[i - step]) } else { 0 };
                let right = if pos + 2 < len { 3 * value(c) - value(data[i + 2 * step]) } else { 0 };
                let center = if len == 2 {
                    value(b) + value(c)
                } else if pos == 0 || pos + 2 == len {
                    left + right
                } else {
                    (left + right + 1) / 2
                };
                pixel[k] = srgb[((center + 1) / 2).clamp(0, 16384) as usize];
            }
            data[y * out_width + x] = pixel;
        }
    }
}

/// Compact a square preview band to the color atlas aspect ratio. Filter
/// only the oversampled dimension, retaining every texel on the long axis.
///
/// # Safety
/// The caller owns width * rows initialized RGBA pixels at color.
#[no_mangle]
pub unsafe extern "C" fn compact_color_band(
    color: *mut [u8; 4],
    width: usize,
    rows: usize,
    halve_width: bool,
    halve_height: bool,
    native_fill: bool,
) -> bool {
    if color.is_null() || !(2..=4096).contains(&width) || !(2..=64).contains(&rows)
        || width % 2 != 0 || rows % 2 != 0
    {
        return false;
    }
    let data = unsafe { from_raw_parts_mut(color, width * rows) };
    if native_fill && halve_width != halve_height {
        restore_fill_axis(data, width, rows, halve_height);
        return true;
    }
    let dx = 1 + usize::from(halve_width);
    let dy = 1 + usize::from(halve_height);
    let count = (dx * dy) as u16;
    let mut dst = 0;
    for y in (0..rows).step_by(dy) {
        for x in (0..width).step_by(dx) {
            let mut sum = [count / 2; 3];
            for row in y..y + dy {
                for p in &data[row * width + x..row * width + x + dx] {
                    for c in 0..3 {
                        sum[c] += u16::from(p[c]);
                    }
                }
            }
            let [r, g, b] = sum.map(|v| (v / count) as u8);
            data[dst] = [r, g, b, 255];
            dst += 1;
        }
    }
    true
}

fn channel_rgba<const STRIDE: usize>(
    source: &[u8], output: &mut [[u8; 4]], offset: usize, components: usize, fill: [u8; 4],
) {
    let records = source.chunks_exact(STRIDE);
    match components {
        0 => output.fill([0; 4]),
        4 => {
            for (pixel, rgba) in records.zip(output) {
                *rgba = COVERAGE[(pixel[5] & 3) as usize];
            }
        }
        _ if offset >= STRIDE => output.fill(fill),
        3 => {
            for (pixel, rgba) in records.zip(output) {
                *rgba = [pixel[offset], pixel[offset + 1], pixel[offset + 2], 255];
            }
        }
        _ => {
            for (pixel, rgba) in records.zip(output) {
                let value = pixel[offset];
                *rgba = [value, value, value, 255];
            }
        }
    }
}

fn outline<const STRIDE: usize>(
    source: &[u8],
    first: usize,
    width: usize,
    output: &mut [[u8; 4]],
    ink: [u8; 4],
) {
    let row_bytes = width * STRIDE;
    let mut column = first % width;
    let mut at = (first - column) * STRIDE;
    let mut remaining = output;
    while !remaining.is_empty() {
        let length = (width - column).min(remaining.len());
        let (row, rest) = remaining.split_at_mut(length);
        let above = at.checked_sub(row_bytes).map(|start| &source[start..at]);
        let below = source.get(at + row_bytes..at + 2 * row_bytes);
        let current = &source[at..at + row_bytes];
        for (column, rgba) in (column..).zip(row) {
            let channel = column * STRIDE + 5;
            if current[channel] & 4 != 0
                && (column == 0
                    || column + 1 == width
                    || current[channel - STRIDE] & 4 == 0
                    || current[channel + STRIDE] & 4 == 0
                    || above.is_none_or(|line| line[channel] & 4 == 0)
                    || below.is_none_or(|line| line[channel] & 4 == 0))
            {
                *rgba = ink;
            }
        }
        column = 0;
        at += row_bytes;
        remaining = rest;
    }
}

/// # Safety
/// Source holds `records` packed material pixels with stride 6 or 15, or
/// RGBA with stride 4 for scalar page inspection only. Its interior
/// starts at `first` and covers `count` pixels. For outlines, source starts
/// at a row boundary and includes all touched rows and their neighboring
/// rows, where present. The output holds `count` pixels and is disjoint.
/// RGB offsets address three contiguous bytes or refer to a legacy fallback.
#[no_mangle]
pub unsafe extern "C" fn raster_live_channel(
    source: *const u8,
    records: usize,
    count: usize,
    stride: usize,
    first: usize,
    offset: usize,
    components: usize,
    fill: u32,
    width: usize,
    ink: u32,
    output: *mut [u8; 4],
) {
    let (source, output) = unsafe {
        (
            from_raw_parts(source, records * stride),
            from_raw_parts_mut(output, count),
        )
    };
    let interior = &source[first * stride..(first + count) * stride];
    if stride == 4 {
        // The independent scalar texture sampler reads R, not luminance
        // or PNG alpha. Match it even if the source map is full RGB.
        // WebCodecs keeps unassociated RGB only in its native byte order.
        if components == 3 && offset == 2 {
            // BGRA input from WebCodecs. A is independent of all RGB maps.
            for (bgra, rgba) in interior.chunks_exact(4).zip(output) {
                *rgba = [bgra[2], bgra[1], bgra[0], 255];
            }
        } else {
            let rgb = components == 3 && offset == 0;
            channel_rgba::<4>(interior, output, offset, if rgb { 3 } else { 1 }, [0; 4]);
        }
    } else if stride == 15 {
        channel_rgba::<15>(
            interior,
            output,
            offset,
            components,
            fill.to_le_bytes(),
        );
        if width != 0 {
            outline::<15>(source, first, width, output, ink.to_le_bytes());
        }
    } else {
        channel_rgba::<6>(
            interior,
            output,
            offset,
            components,
            fill.to_le_bytes(),
        );
        if width != 0 {
            outline::<6>(source, first, width, output, ink.to_le_bytes());
        }
    }
}
