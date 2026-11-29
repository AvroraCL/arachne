//! Draw layer styles on linear premultiplied RGBA tiles.

use std::mem::MaybeUninit;
use std::slice::{from_raw_parts, from_raw_parts_mut};

#[repr(C)]
pub struct LayerStyles {
    fill: u32,
    start: [f32; 3],
    end: [f32; 3],
    edge: [f32; 3],
    shadow: [f32; 3],
    shadow_opacity: f64,
    gradient_x: *const f64,
    gradient_y: *const f64,
    mask: *const u8,
    eroded: *const u8,
    expanded: *const u8,
    shade: *const u8,
}

/// Style the requested rows and pack occupied pixels in compositor order.
///
/// # Safety
/// The input image has size * size pixels and the crop is inside it. All
/// mask pointers, when present, refer to packed crop-sized planes. Outline
/// planes require the original mask. Gradient axes, if selected, span the
/// crop's width and height. The row range is inside the crop, and the two
/// disjoint outputs have room for every requested pixel.
#[no_mangle]
pub unsafe extern "C" fn arachne_style_image_tile_v1(
    image: *const [f32; 4],
    size: usize,
    crop: *const [usize; 4],
    styles: *const LayerStyles,
    row0: usize,
    row1: usize,
    ids: *mut MaybeUninit<isize>,
    output: *mut MaybeUninit<[f32; 4]>,
) -> usize {
    let ([top, bottom, left, right], styles) = unsafe { (*crop, &*styles) };
    let width = right - left;
    let height = bottom - top;
    let count = (row1 - row0) * width;
    let (image, ids, output, axes) = unsafe {
        (
            from_raw_parts(image, size * size),
            from_raw_parts_mut(ids, count),
            from_raw_parts_mut(output, count),
            (styles.fill == 2).then(|| {
                (
                    from_raw_parts(styles.gradient_x, width),
                    from_raw_parts(styles.gradient_y, height),
                )
            }),
        )
    };
    let mask_plane = |pointer: *const u8| {
        (!pointer.is_null()).then(|| unsafe { from_raw_parts(pointer, width * height) })
    };
    let mask = mask_plane(styles.mask);
    let inner = mask.zip(mask_plane(styles.eroded));
    let outer = mask.zip(mask_plane(styles.expanded));
    let shade = mask_plane(styles.shade);
    let delta = std::array::from_fn::<_, 3, _>(|i| f64::from(styles.end[i] - styles.start[i]));
    let mut used = 0;
    for row in row0..row1 {
        let target = row * size + left;
        for col in 0..width {
            let region = (row - top) * width + col;
            let [red, green, blue, mut alpha] = image[target + col];
            let mut rgb = [red, green, blue];
            if let Some((gx, gy)) = axes {
                let mix = (0.5 + gy[row - top] + gx[col]).clamp(0.0, 1.0);
                for (i, channel) in rgb.iter_mut().enumerate() {
                    let color = f64::from(styles.start[i]) + mix * delta[i];
                    *channel = (color * f64::from(alpha)) as f32;
                }
            } else if styles.fill == 1 {
                rgb = styles.start.map(|channel| channel * alpha);
            }
            if let Some((mask, eroded)) = inner {
                let delta = ((f32::from(mask[region]) - f32::from(eroded[region])) / 255.0)
                    .max(0.0).min(alpha);
                let amount = if alpha > 0.0 { delta / alpha } else { 0.0 };
                for (i, channel) in rgb.iter_mut().enumerate() {
                    *channel += styles.edge[i] * delta - *channel * amount;
                }
            }
            if let Some((mask, expanded)) = outer {
                let delta = ((f32::from(expanded[region]) - f32::from(mask[region])) / 255.0)
                    .min(1.0 - alpha);
                for (channel, color) in rgb.iter_mut().zip(styles.edge) {
                    *channel += delta * color;
                }
                alpha += delta;
            }
            if let Some(shade) = shade {
                let delta = f64::from(shade[region]) * styles.shadow_opacity * f64::from(1.0 - alpha);
                for (channel, color) in rgb.iter_mut().zip(styles.shadow) {
                    *channel = (f64::from(*channel) + delta * f64::from(color)) as f32;
                }
                alpha = (f64::from(alpha) + delta) as f32;
            }
            if alpha > 0.0 {
                ids[used].write((target + col) as isize);
                output[used].write([rgb[0], rgb[1], rgb[2], alpha]);
                used += 1;
            }
        }
    }
    used
}
