//! Decode the TGA variants accepted by the material-map importer.

use crate::glb_image::Image;
use png::ColorType;

const INVALID: &str = "无法读取贴图";
type Result<T> = std::result::Result<T, &'static str>;

fn word(bytes: &[u8]) -> u16 { u16::from_le_bytes([bytes[0], bytes[1]]) }

fn bgr(pixel: &[u8]) -> [u8; 4] {
    match pixel {
        [b, g, r] => [*r, *g, *b, 255],
        [b, g, r, a] => [*r, *g, *b, *a],
        [lo, hi] => {
            let word = u16::from_le_bytes([*lo, *hi]);
            let expand = |shift: u32| ((((word >> shift) & 31) * 255) / 31) as u8;
            // Match the previous importer's 15-bit packed alpha convention.
            [expand(10), expand(5), expand(0), if word & 0x8000 == 0 { 255 } else { 0 }]
        }
        _ => unreachable!(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rle_palette_alpha_and_both_origin_bits_remain_visible() {
        let mut bytes = [0, 1, 9, 1, 0, 2, 0, 32, 0, 0, 0, 0, 2, 0, 2, 0, 8, 0x10].to_vec();
        bytes.extend([201, 23, 7, 61, 88, 146, 220, 255]);
        bytes.extend([1, 0, 1, 129, 2]);
        let (image, color) = decode(&bytes).unwrap();
        assert_eq!(color, ColorType::Rgba);
        assert_eq!(image.direct_row(0), Some(&[220,146,88,255,220,146,88,255][..]));
        assert_eq!(image.direct_row(1), Some(&[7,23,201,61,0,0,0,0][..]));
        bytes.pop();
        assert!(decode(&bytes).is_err());
    }
}

fn alpha_unused(data: &[u8]) -> bool {
    let Some(footer) = data.len().checked_sub(26).map(|start| &data[start..]) else { return false };
    if !footer.ends_with(b"TRUEVISION-XFILE.\0") { return false; }
    let extension = u32::from_le_bytes(footer[..4].try_into().unwrap()) as usize;
    extension != 0 && extension.checked_add(494).and_then(|offset| data.get(offset)) == Some(&0)
}

pub(crate) fn decode(data: &[u8]) -> Result<(Image, ColorType)> {
    let header = data.get(..18).ok_or(INVALID)?;
    let (palette_flag, kind, depth, flags) = (header[1], header[2], header[16], header[17]);
    let (color_mode, compressed) = (kind & 7, kind & 8 != 0);
    let (width, height) = (usize::from(word(&header[12..])), usize::from(word(&header[14..])));
    if !(1..=8192).contains(&width) || !(1..=8192).contains(&height) {
        return Err(if width == 0 || height == 0 { INVALID } else { "宽高不能超过 8192 像素" });
    }
    if palette_flag > 1 || kind > 11 { return Err(INVALID); }
    let mut bytes = data.get(18 + usize::from(header[0])..).ok_or(INVALID)?;
    let mut palette = [[0, 0, 0, 255]; 256];
    let palette_bits = header[7];
    if palette_flag != 0 {
        let entry_size = match palette_bits {
            16 | 24 | 32 => usize::from(palette_bits / 8),
            _ => return Err(INVALID),
        };
        let start = usize::from(word(&header[3..]));
        let count = usize::from(word(&header[5..]));
        let slots = palette.get_mut(..start + count).ok_or(INVALID)?;
        let entries = bytes.get(..count * entry_size).ok_or(INVALID)?;
        if entry_size == 4 { slots[..start].fill([0; 4]); }
        for (slot, pixel) in slots[start..].iter_mut().zip(entries.chunks_exact(entry_size)) {
            *slot = bgr(pixel);
        }
        bytes = &bytes[entries.len()..];
    }

    let color = match (color_mode, depth, palette_flag) {
        (1, 8, 1) if palette_bits != 24 => ColorType::Rgba,
        (1, 8, 1) | (2, 24, _) | (3, 1, _) => ColorType::Rgb,
        (1, 8, 0) | (3, 8, _) => ColorType::Grayscale,
        (2, 16 | 32, _) | (3, 16, _) => ColorType::Rgba,
        _ => return Err(INVALID),
    };
    let opaque = color_mode == 2 && alpha_unused(data);
    let sample = |pixel: &[u8]| match (color_mode, palette_flag) {
        (1, 1) => palette[pixel[0] as usize],
        (2, _) => {
            let mut rgba = bgr(pixel);
            if opaque { rgba[3] = 255; }
            rgba
        }
        _ => [pixel[0], pixel[0], pixel[0], pixel.get(1).copied().unwrap_or(255)],
    };

    let length = width * height;
    let mut pixels = vec![[0; 4]; length];
    let mut index = 0;
    let mut put = |value| {
        let (mut x, mut y) = (index % width, index / width);
        if flags & 0x10 != 0 { x = width - 1 - x; }
        if flags & 0x20 == 0 { y = height - 1 - y; }
        pixels[y * width + x] = value;
        index += 1;
    };
    let pixel_size = usize::from(depth / 8);
    if depth == 1 {
        if compressed { return Err(INVALID); }
        let stride = width.div_ceil(8);
        let rows = bytes.get(..stride * height).ok_or(INVALID)?;
        for row in rows.chunks_exact(stride) {
            for x in 0..width {
                let value = if row[x / 8] & (128 >> (x % 8)) != 0 { 255 } else { 0 };
                put([value, value, value, 255]);
            }
        }
    } else if compressed {
        let mut left = length;
        while left > 0 {
            let (&packet, tail) = bytes.split_first().ok_or(INVALID)?;
            let count = usize::from(packet & 127) + 1;
            if count > left { return Err(INVALID); }
            let repeated = packet & 128 != 0;
            let encoded_count = if repeated { 1 } else { count } * pixel_size;
            let (part, remaining) = tail.split_at_checked(encoded_count).ok_or(INVALID)?;
            if repeated {
                let value = sample(part);
                for _ in 0..count { put(value); }
            } else {
                for pixel in part.chunks_exact(pixel_size) { put(sample(pixel)); }
            }
            bytes = remaining;
            left -= count;
        }
    } else {
        let source = bytes.get(..length * pixel_size).ok_or(INVALID)?;
        for pixel in source.chunks_exact(pixel_size) { put(sample(pixel)); }
    }
    Ok((Image::from_rgba([width, height], pixels), color))
}
