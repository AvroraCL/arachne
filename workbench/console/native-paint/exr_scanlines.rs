//! Shared scanline OpenEXR metadata and channel ordering.

#[cfg(target_arch = "wasm32")]
use core::slice::{from_raw_parts, from_raw_parts_mut};

pub(crate) struct Header<'a> {
    bytes: &'a mut [u8],
    pub(crate) used: usize,
}

impl Header<'_> {
    fn append(&mut self, value: &[u8]) {
        self.bytes[self.used..self.used + value.len()].copy_from_slice(value);
        self.used += value.len();
    }

    fn attribute(&mut self, name: &[u8], kind: &[u8], value: &[u8]) {
        self.append(name);
        self.append(&[0]);
        self.append(kind);
        self.append(&[0]);
        self.append(&(value.len() as u32).to_le_bytes());
        self.append(value);
    }
}

pub(crate) fn image_header<'a>(
    bytes: &'a mut [u8],
    width: u32,
    height: u32,
    half: bool,
    primaries: &[f32; 8],
    color_id: &[u8],
    compression: u8,
) -> Header<'a> {
    let mut channels = [0_u8; 73];
    for (&name, entry) in b"ABGR".iter().zip(channels.chunks_exact_mut(18)) {
        entry[0] = name;
        entry[2] = if half { 1 } else { 2 };
        entry[10] = 1; // x sampling
        entry[14] = 1; // y sampling
    }
    custom_header(
        bytes,
        width,
        height,
        primaries,
        color_id,
        compression,
        &channels,
        None,
    )
}

pub(crate) fn custom_header<'a>(
    bytes: &'a mut [u8],
    width: u32,
    height: u32,
    primaries: &[f32; 8],
    color_id: &[u8],
    compression: u8,
    channels: &[u8],
    labels: Option<&[u8]>,
) -> Header<'a> {
    let mut header = Header { bytes, used: 0 };
    header.append(&20000630_u32.to_le_bytes());
    header.append(&2_u32.to_le_bytes());
    header.attribute(b"channels", b"chlist", channels);
    header.attribute(b"compression", b"compression", &[compression]);
    let mut window = [0_u8; 16];
    window[8..12].copy_from_slice(&(width - 1).to_le_bytes());
    window[12..].copy_from_slice(&(height - 1).to_le_bytes());
    header.attribute(b"dataWindow", b"box2i", &window);
    header.attribute(b"displayWindow", b"box2i", &window);
    header.attribute(b"lineOrder", b"lineOrder", &[0]);
    header.attribute(b"pixelAspectRatio", b"float", &1.0_f32.to_le_bytes());
    header.attribute(b"screenWindowCenter", b"v2f", &[0; 8]);
    header.attribute(b"screenWindowWidth", b"float", &1.0_f32.to_le_bytes());
    let mut xy = [0_u8; 32];
    for (value, dst) in primaries.iter().zip(xy.chunks_exact_mut(4)) {
        dst.copy_from_slice(&value.to_le_bytes());
    }
    header.attribute(b"chromaticities", b"chromaticities", &xy);
    header.attribute(b"colorInteropID", b"string", color_id);
    if let Some(labels) = labels {
        header.attribute(b"arachneMasks", b"string", labels);
    }
    header.append(&[0]);
    header
}

/// # Safety
/// The color ID has id_len readable bytes. The output is disjoint and has
/// room for 512 + id_len + 8 * height bytes. Dimensions are positive.
#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub unsafe extern "C" fn write_exr_header(
    width: u32,
    height: u32,
    half: bool,
    primaries: &[f32; 8],
    color_id: *const u8,
    id_len: usize,
    output: *mut u8,
) -> usize {
    let bytes = unsafe { from_raw_parts_mut(output, 512 + id_len + 8 * height as usize) };
    let color_id = unsafe { from_raw_parts(color_id, id_len) };
    let mut header = image_header(bytes, width, height, half, primaries, color_id, 0);
    let stride = 8 + u64::from(width) * if half { 8 } else { 16 };
    let first = header.used as u64 + 8 * u64::from(height);
    for y in 0..u64::from(height) {
        header.append(&(first + y * stride).to_le_bytes());
    }
    header.used
}

#[cfg(target_arch = "wasm32")]
fn half_bits(value: f32) -> u16 {
    // Match the previous renderer's finite clamp and truncation to binary16.
    let bits = value.clamp(-65_504.0, 65_504.0).to_bits();
    let sign = ((bits >> 16) & 0x8000) as u16;
    let exponent = ((bits >> 23) & 255) as i32 - 127;
    let fraction = bits & 0x7f_ffff;
    let magnitude = match exponent {
        ..=-25 => 0,
        -24..=-15 => ((fraction | 0x80_0000) >> (-exponent - 1)) as u16,
        128 => 0x7c00 | (fraction >> 13) as u16,
        _ => ((exponent + 15) as u16) << 10 | (fraction >> 13) as u16,
    };
    sign | magnitude
}

pub(crate) fn pack_channels<const N: usize>(
    row: &mut [u8],
    pixels: impl Iterator<Item = [f32; 4]>,
    encode: impl Fn(f32) -> [u8; N],
) {
    let plane = row.len() / 4;
    let (a, rgb) = row.split_at_mut(plane);
    let (b, rg) = rgb.split_at_mut(plane);
    let (g, r) = rg.split_at_mut(plane);
    let targets = r
        .chunks_exact_mut(N)
        .zip(g.chunks_exact_mut(N))
        .zip(b.chunks_exact_mut(N))
        .zip(a.chunks_exact_mut(N));
    for ((((r, g), b), a), [rr, gg, bb, alpha]) in targets.zip(pixels) {
        r.copy_from_slice(&encode(rr));
        g.copy_from_slice(&encode(gg));
        b.copy_from_slice(&encode(bb));
        a.copy_from_slice(&encode(alpha));
    }
}

#[cfg(target_arch = "wasm32")]
fn pack_row<const N: usize>(
    row: &mut [u8],
    source: &[[f32; 4]],
    left: usize,
    matrix: Option<&[f64; 9]>,
    transparent: bool,
    encode: impl Fn(f32) -> [u8; N],
) {
    let background = if transparent { 0.0 } else { 1.0 };
    let pixels = (0..row.len() / (4 * N)).map(|x| {
        if let Some(&[rr, gg, bb, alpha]) = x.checked_sub(left).and_then(|x| source.get(x)) {
            let alpha = if transparent { alpha } else { 1.0 };
            let [rr, gg, bb] = [rr, gg, bb].map(|value| f64::from(value) * f64::from(alpha));
            let [rr, gg, bb] = matrix.map_or([rr, gg, bb], |m| {
                [
                    m[0] * rr + m[1] * gg + m[2] * bb,
                    m[3] * rr + m[4] * gg + m[5] * bb,
                    m[6] * rr + m[7] * gg + m[8] * bb,
                ]
            });
            [rr as f32, gg as f32, bb as f32, alpha]
        } else {
            [0.0, 0.0, 0.0, background]
        }
    });
    pack_channels(row, pixels, encode);
}

/// # Safety
/// Source contains source_width * source_height readable bottom-up RGBA
/// pixels, or zero pixels if no source intersects this strip. Matrix is
/// null or nine initialized f64 values. Output has rows * (8 + width *
/// bytes per pixel) writable bytes and does not alias the inputs.
#[no_mangle]
#[cfg(target_arch = "wasm32")]
pub unsafe extern "C" fn write_exr_scanlines(
    source: *const [f32; 4],
    geometry: &[u32; 7],
    matrix: *const [f64; 9],
    half: bool,
    transparent: bool,
    output: *mut u8,
) {
    let [width, first, rows, left, source_top, source_width, source_height] =
        geometry.map(|v| v as usize);
    let source = unsafe { from_raw_parts(source, source_width * source_height) };
    let matrix = unsafe { matrix.as_ref() };
    let payload = width * if half { 8 } else { 16 };
    let output = unsafe { from_raw_parts_mut(output, rows * (8 + payload)) };
    for (y, row) in output.chunks_exact_mut(8 + payload).enumerate() {
        let y = first + y;
        row[..4].copy_from_slice(&(y as u32).to_le_bytes());
        row[4..8].copy_from_slice(&(payload as u32).to_le_bytes());
        let src = if (source_top..source_top + source_height).contains(&y) {
            let start = (source_height - 1 - (y - source_top)) * source_width;
            &source[start..start + source_width]
        } else {
            &[]
        };
        if half {
            pack_row(&mut row[8..], src, left, matrix, transparent, |value| {
                half_bits(value).to_le_bytes()
            });
        } else {
            pack_row(
                &mut row[8..],
                src,
                left,
                matrix,
                transparent,
                f32::to_le_bytes,
            );
        }
    }
}
