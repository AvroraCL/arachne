//! Apply ordinary image ICC transforms to straight RGBA, before interpolation.

use crate::icc::{profile, Transform8};
use lcms2::{ColorSpaceSignature, Flags, Intent, PixelFormat, Transform};
use std::cell::RefCell;
use std::collections::VecDeque;
use std::slice::{from_raw_parts, from_raw_parts_mut};

// Keep PNG big-endian 16-bit samples throughout the transform, including alpha.
pub(crate) fn png16_transform(
    source: &[u8], working: &str, color: png::ColorType,
) -> Result<(png::ColorType, Transform8), Box<dyn std::error::Error>> {
    use crate::icc::profile_bytes;
    use png::ColorType;
    if color == ColorType::Indexed {
        return Err("16 位颜色转换不支持索引图".into());
    }
    let alpha = matches!(color, ColorType::Rgba | ColorType::GrayscaleAlpha);
    let output = match (crate::transfer::gray_space(working), alpha) {
        (true, true) => ColorType::GrayscaleAlpha,
        (true, false) => ColorType::Grayscale,
        (false, true) => ColorType::Rgba,
        (false, false) => ColorType::Rgb,
    };
    let format = |kind| match (kind, cfg!(target_endian = "little")) {
        (ColorType::Rgba, true) => PixelFormat::RGBA_16_SE,
        (ColorType::Rgba, false) => PixelFormat::RGBA_16,
        (ColorType::Rgb, true) => PixelFormat::RGB_16_SE,
        (ColorType::Rgb, false) => PixelFormat::RGB_16,
        (ColorType::GrayscaleAlpha, true) => PixelFormat::GRAYA_16_SE,
        (ColorType::GrayscaleAlpha, false) => PixelFormat::GRAYA_16,
        (_, true) => PixelFormat::GRAY_16_SE,
        (_, false) => PixelFormat::GRAY_16,
    };
    let transform = Transform::new_flags(
        &profile(source)?, format(color), &profile(profile_bytes(working)?)?, format(output),
        Intent::RelativeColorimetric, if alpha { Flags::COPY_ALPHA } else { Flags::default() },
    ).map_err(|_| "无法保留 16 位图像的颜色精度")?;
    Ok((output, transform))
}

type Rgba = [u8; 4];

const TRANSFORM_CACHE_SIZE: usize = 12;
const GRAY_BATCH: usize = 4096;

thread_local! {
    // Little CMS mutates its one-pixel cache during a transform. Each worker
    // thread prepares and uses its own handles, including during eviction.
    static TRANSFORMS: RefCell<VecDeque<CachedTransform>> =
        const { RefCell::new(VecDeque::new()) };
}

struct CachedTransform {
    source: Vec<u8>,
    target: Vec<u8>,
    transform: RgbaTransform,
}

struct RgbaTransform {
    cms: Transform8,
    input_gray: bool,
    output_gray: bool,
}

impl RgbaTransform {
    fn new(source: &[u8], target: &[u8]) -> Option<Self> {
        let source = profile(source).ok()?;
        let target = profile(target).ok()?;
        let input = format(source.color_space())?;
        let output = format(target.color_space())?;
        let input_gray = input == PixelFormat::GRAY_8;
        let output_gray = output == PixelFormat::GRAY_8;
        let flags = if input_gray || output_gray {
            Flags::default()
        } else {
            Flags::COPY_ALPHA
        };
        let cms = Transform::new_flags(
            &source,
            input,
            &target,
            output,
            Intent::RelativeColorimetric,
            flags,
        )
        .ok()?;
        Some(Self {
            cms,
            input_gray,
            output_gray,
        })
    }

    fn gray_color<'a>(
        &self,
        pixels: &[Rgba],
        gray_input: &mut [u8],
        converted: &'a mut [u8],
    ) -> &'a [u8] {
        let input = if self.input_gray {
            let input = &mut gray_input[..pixels.len()];
            for (light, pixel) in input.iter_mut().zip(pixels) {
                *light = pixel[0];
            }
            input
        } else {
            pixels.as_flattened()
        };
        let output = &mut converted[..pixels.len() * if self.output_gray { 1 } else { 4 }];
        self.cms.transform_pixels(input, output);
        output
    }

    fn convert(&self, source: &[Rgba], output: &mut [Rgba], scratch: &mut GrayScratch) {
        if !self.input_gray && !self.output_gray {
            self.cms
                .transform_pixels(source.as_flattened(), output.as_flattened_mut());
            return;
        }
        for (source, output) in source.chunks(GRAY_BATCH).zip(output.chunks_mut(GRAY_BATCH)) {
            let color = self.gray_color(source, &mut scratch.input, &mut scratch.output);
            self.put_color(color, output, source.iter().map(|pixel| pixel[3]));
        }
    }

    fn convert_in_place(&self, pixels: &mut [Rgba], scratch: &mut GrayScratch) {
        if !self.input_gray && !self.output_gray {
            self.cms.transform_in_place(pixels.as_flattened_mut());
            return;
        }
        for pixels in pixels.chunks_mut(GRAY_BATCH) {
            let color = self.gray_color(pixels, &mut scratch.input, &mut scratch.output);
            for (alpha, pixel) in scratch.alpha.iter_mut().zip(pixels.iter()) {
                *alpha = pixel[3];
            }
            self.put_color(color, pixels, scratch.alpha.iter().copied());
        }
    }

    fn put_color(&self, color: &[u8], output: &mut [Rgba], alpha: impl Iterator<Item = u8>) {
        if self.output_gray {
            for ((pixel, &light), a) in output.iter_mut().zip(color).zip(alpha) {
                *pixel = [light, light, light, a];
            }
        } else {
            for ((pixel, rgb), a) in output.iter_mut().zip(color.as_chunks::<4>().0).zip(alpha) {
                *pixel = [rgb[0], rgb[1], rgb[2], a];
            }
        }
    }
}

#[derive(Default)]
struct GrayScratch {
    input: Vec<u8>,
    output: Vec<u8>,
    alpha: Vec<u8>,
}

impl GrayScratch {
    fn new(transform: &RgbaTransform, count: usize, in_place: bool) -> Self {
        let count = count.min(GRAY_BATCH);
        if transform.input_gray || transform.output_gray {
            Self {
                input: vec![0; if transform.input_gray { count } else { 0 }],
                output: vec![0; count * if transform.output_gray { 1 } else { 4 }],
                alpha: vec![0; if in_place { count } else { 0 }],
            }
        } else {
            Self::default()
        }
    }
}

fn format(space: ColorSpaceSignature) -> Option<PixelFormat> {
    match space {
        ColorSpaceSignature::RgbData => Some(PixelFormat::RGBA_8),
        ColorSpaceSignature::GrayData => Some(PixelFormat::GRAY_8),
        _ => None,
    }
}

fn with_transform<T>(source: &[u8], target: &[u8], apply: impl FnOnce(&RgbaTransform) -> T) -> Option<T> {
    TRANSFORMS.with_borrow_mut(|entries| {
        let entry = if let Some(index) = entries
            .iter()
            .position(|e| e.source == source && e.target == target)
        {
            entries.remove(index).unwrap()
        } else {
            let Some(transform) = RgbaTransform::new(source, target) else {
                return None;
            };
            if entries.len() == TRANSFORM_CACHE_SIZE {
                entries.pop_front();
            }
            CachedTransform {
                source: source.to_vec(),
                target: target.to_vec(),
                transform,
            }
        };
        let result = apply(&entry.transform);
        entries.push_back(entry);
        Some(result)
    })
}

/// Stateful scanline conversion for readers that outlive a single callback.
/// Own one transform and its gray workspace, without holding the TLS cache.
pub(crate) struct RgbaRows {
    transform: RgbaTransform,
    scratch: GrayScratch,
}

impl RgbaRows {
    pub(crate) fn new(source: &[u8], target: &[u8], width: usize) -> Result<Self, &'static str> {
        let transform = RgbaTransform::new(source, target).ok_or(crate::icc::INVALID_ICC)?;
        let scratch = GrayScratch::new(&transform, width, true);
        Ok(Self { transform, scratch })
    }

    pub(crate) fn apply(&mut self, row: &mut [Rgba]) {
        self.transform.convert_in_place(row, &mut self.scratch);
    }
}

pub(crate) fn with_rgba_conversion<T>(
    source: &[u8], target: &[u8], row_width: usize,
    use_rows: impl FnOnce(&mut dyn FnMut(&mut [Rgba])) -> T,
) -> Result<T, &'static str> {
    if source == target {
        return Ok(use_rows(&mut |_| {}));
    }
    with_transform(source, target, |transform| {
        let mut scratch = GrayScratch::new(transform, row_width, true);
        use_rows(&mut |row| transform.convert_in_place(row, &mut scratch))
    }).ok_or(crate::icc::INVALID_ICC)
}

pub(crate) fn convert_rgba_in_place(
    pixels: &mut [Rgba], source: &[u8], target: &[u8],
) -> Result<(), &'static str> {
    with_rgba_conversion(source, target, pixels.len(), |convert| convert(pixels))
}

/// Convert packed straight colors, preserving every alpha byte.
/// # Safety
/// Pixels addresses height readable rows of width RGBA pixels with the given
/// signed byte stride. Output is writable contiguous RGBA of the same size.
/// The input and output buffers are disjoint, or both pointers are identical
/// and both layouts contiguous. The profile slices are non-null, readable
/// for the declared lengths, and disjoint from writable pixels.
#[no_mangle]
pub unsafe extern "C" fn arachne_convert_icc_rgba_v1(
    pixels: *const Rgba,
    stride: isize,
    output: *mut Rgba,
    width: usize,
    height: usize,
    source: *const u8,
    source_length: usize,
    target: *const u8,
    target_length: usize,
) -> bool {
    let Some(count) = width.checked_mul(height) else {
        return false;
    };
    if count == 0 {
        return true;
    }
    if count > u32::MAX as usize {
        return false;
    }
    let in_place = std::ptr::eq(pixels, output.cast_const());
    let packed = width.checked_mul(4).and_then(|n| isize::try_from(n).ok()) == Some(stride);
    if in_place && !packed {
        return false;
    }
    let source = unsafe { from_raw_parts(source, source_length) };
    let target = unsafe { from_raw_parts(target, target_length) };
    with_transform(source, target, |transform| {
        let mut scratch = GrayScratch::new(transform, if packed { count } else { width }, in_place);
        let output = unsafe { from_raw_parts_mut(output, count) };
        if in_place {
            transform.convert_in_place(output, &mut scratch);
        } else if packed {
            let input = unsafe { from_raw_parts(pixels, count) };
            transform.convert(input, output, &mut scratch);
        } else {
            for (y, row) in output.chunks_exact_mut(width).enumerate() {
                let input = unsafe {
                    from_raw_parts(
                        pixels.cast::<u8>().offset(y as isize * stride).cast(),
                        width,
                    )
                };
                transform.convert(input, row, &mut scratch);
            }
        }
    }).is_some()
}
