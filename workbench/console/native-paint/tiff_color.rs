//! Convert 8-bit, full-resolution YCbCr TIFF samples without a Python decoder.

use rusty_tiff::{tags::compression, Decoder, Tag, TiffError, TiffResult};
use std::io::{Read, Seek};

pub(crate) fn ycbcr_to_rgb(
    samples: &mut [u8],
    decoder: &mut Decoder<impl Read + Seek>,
    compression: u16,
) -> TiffResult<()> {
    let tables = if compression == compression::NONE {
        // The legacy reader uses the full-range JFIF transform for raw TIFFs.
        let scale = |sample: usize, factor: f64| {
            ((sample as i32 - 128) as f64 * factor * 64.0 + 0.5) as i32
        };
        Tables {
            luma: std::array::from_fn(|i| i as i32),
            red: std::array::from_fn(|i| scale(i, 1.402) >> 6),
            blue: std::array::from_fn(|i| scale(i, 1.772) >> 6),
            green_cb: std::array::from_fn(|i| scale(i, -0.34414)),
            green_cr: std::array::from_fn(|i| scale(i, -0.71414)),
            green_shift: 6,
        }
    } else {
        // Compressed TIFFs were converted by LibTIFF, which uses the declared
        // component ranges and rounds the chroma contribution to the nearest unit.
        let [red, green, blue] =
            components(decoder, Tag::YCbCrCoefficients, [0.299, 0.587, 0.114])?;
        let [y_in, y_out, cb_in, cb_out, cr_in, cr_out] = components(
            decoder,
            Tag::ReferenceBlackWhite,
            [0.0, 255.0, 128.0, 255.0, 128.0, 255.0],
        )?;
        if green <= 0.0
            || [red, green, blue]
                .iter()
                .any(|&value| !(0.0..=1.0).contains(&value))
            || [(y_in, y_out), (cb_in, cb_out), (cr_in, cr_out)]
                .iter()
                .any(|&(from, to)| from < 0.0 || to > 255.0 || to <= from)
        {
            return Err(TiffError::Format("invalid TIFF YCbCr colorimetry".into()));
        }
        let levels = |i: usize, origin: i32, from: f32, to: f32, range: f32| {
            let from = from - origin as f32;
            let to = to - origin as f32;
            ((i as i32 - origin - from as i32) as f32 * range / (to - from)).clamp(-4096.0, 4096.0)
                as i32
        };
        let fix = |ratio: f32| (f64::from(ratio.clamp(0.0, 2.0)) * 65536.0 + 0.5) as i32;
        let r = 2.0 * (1.0 - red);
        let b = 2.0 * (1.0 - blue);
        let (red_scale, blue_scale) = (fix(r), fix(b));
        let (green_cb, green_cr) = (fix(blue * b / green), fix(red * r / green));
        let cb = |i| levels(i, 128, cb_in, cb_out, 127.0);
        let cr = |i| levels(i, 128, cr_in, cr_out, 127.0);
        Tables {
            luma: std::array::from_fn(|i| levels(i, 0, y_in, y_out, 255.0)),
            red: std::array::from_fn(|i| (red_scale * cr(i) + 32768) >> 16),
            blue: std::array::from_fn(|i| (blue_scale * cb(i) + 32768) >> 16),
            green_cb: std::array::from_fn(|i| 32768 - green_cb * cb(i)),
            green_cr: std::array::from_fn(|i| -green_cr * cr(i)),
            green_shift: 16,
        }
    };
    for pixel in samples.chunks_exact_mut(3) {
        let (y, cb, cr) = (pixel[0] as usize, pixel[1] as usize, pixel[2] as usize);
        let y = tables.luma[y];
        let green = (tables.green_cb[cb] + tables.green_cr[cr]) >> tables.green_shift;
        pixel[0] = (y + tables.red[cr]).clamp(0, 255) as u8;
        pixel[1] = (y + green).clamp(0, 255) as u8;
        pixel[2] = (y + tables.blue[cb]).clamp(0, 255) as u8;
    }
    Ok(())
}

struct Tables {
    luma: [i32; 256],
    red: [i32; 256],
    blue: [i32; 256],
    green_cb: [i32; 256],
    green_cr: [i32; 256],
    green_shift: u32,
}

fn components<const N: usize>(
    decoder: &mut Decoder<impl Read + Seek>,
    tag: Tag,
    defaults: [f32; N],
) -> TiffResult<[f32; N]> {
    if !decoder.current_ifd().contains(tag) {
        return Ok(defaults);
    }
    let values: [f64; N] = decoder
        .get_tag_f64_vec(tag)?
        .try_into()
        .map_err(|_| TiffError::Format("invalid TIFF YCbCr tag length".into()))?;
    let values = values.map(|x| x as f32);
    if values.iter().any(|x| !x.is_finite()) {
        return Err(TiffError::Format("invalid TIFF YCbCr tag value".into()));
    }
    Ok(values)
}
