//! Mix the PBR material stack in its interleaved working channels.

use crate::composite::{select_channel_blend, NORMAL};
use std::slice::{from_raw_parts, from_raw_parts_mut};

const WIDTH: usize = 14;
const NORMAL_COMBINE: u8 = 20;

// Use the same order as the material worker's three-component reduction.
macro_rules! normals {
    ($combined:ident,$rgb:ident,$ty:ty) => {
        fn $rgb([x,y,z]: [$ty; 3]) -> [f64; 3] {
            let length = ((x*x + y*y) + z*z).sqrt();
            let unit = if length > 1e-8 { [x/length,y/length,z/length] } else { [0.0,0.0,1.0] };
            unit.map(|c| f64::from(c) * 0.5 + 0.5)
        }

        fn $combined(base: [f32; 3], detail: [$ty; 3]) -> [f64; 3] {
            let [x,y,z] = base.map(|v| v * 2.0 - 1.0);
            let [r,g,b] = detail.map(|v| v * 2.0 - 1.0);
            let base_xy = [x,y].map(|v| if v.abs() <= 1.0/255.0 + 1e-6 { 0.0 } else { v });
            let detail_xy = [r,g].map(|v| if v.abs() <= 1.0/255.0 + 1e-6 { 0.0 } else { v });
            $rgb([<$ty>::from(base_xy[0]) + detail_xy[0], <$ty>::from(base_xy[1]) + detail_xy[1],
                 <$ty>::from(z) * b])
        }
    };
}
normals!(combine_normal32, normal32, f32);
normals!(combine_normal64, normal64, f64);

fn blend_ink<const CHANNELS: usize>(
    target: &mut [[f32; WIDTH]], ids: &[isize], weights: &[f64], column: usize,
    color: impl Fn(usize, &[f32]) -> [f64; CHANNELS],
) {
    for (i, (&id, &weight)) in ids.iter().zip(weights).enumerate() {
        let back = &mut target[id as usize][column..column + CHANNELS];
        let ink = color(i, back);
        for (back, ink) in back.iter_mut().zip(ink) {
            *back = (f64::from(*back) * (1.0 - weight) + ink * weight) as f32;
        }
    }
}

/// Blend one material channel into the interleaved destination.
/// # Safety
/// Target has target_len independent writable 14-channel pixels. Inputs
/// do not alias target. IDs and weights have count elements and IDs are
/// in bounds. Value contains one or count samples of 1 or 3 components
/// at the declared precision. Column plus components is at most 14.
/// A non-null weak_overlay contains the pre-rounded scalar complement
/// for a constant f32 overlay channel.
#[no_mangle]
pub unsafe extern "C" fn arachne_material_mix_v1(
    target: *mut [f32; WIDTH], target_len: usize, ids: *const isize, weights: *const f64,
    count: usize, column: usize, components: usize, value: *const std::ffi::c_void,
    float64: bool, constant: bool, mode: u8, weak_overlay: *const f32,
) {
    let (target, ids, weights) = unsafe {
        (from_raw_parts_mut(target, target_len), from_raw_parts(ids, count),
         from_raw_parts(weights, count))
    };
    let samples = if constant { 1 } else { count };
    let at = |index| if constant { 0 } else { index };
    if let Some(&inverse) = unsafe { weak_overlay.as_ref() } {
        let ink = unsafe { *value.cast::<f32>() };
        blend_ink(target, ids, weights, column, |_, back| {
            let back = back[0];
            let color = if back <= 0.5 { 2.0 * back * ink } else { 1.0 - 2.0 * (1.0 - back) * inverse };
            [f64::from(color)]
        });
        return;
    }
    macro_rules! mix {
        ($ty:ty,$blend:ident,$normal:ident) => {{
            if mode == NORMAL_COMBINE {
                let ink = unsafe { from_raw_parts(value.cast::<[$ty; 3]>(), samples) };
                blend_ink(target, ids, weights, column, |i, back| {
                    $normal([back[0],back[1],back[2]], ink[at(i)])
                });
            } else {
                match components {
                    1 => {
                        let ink = unsafe { from_raw_parts(value.cast::<$ty>(), samples) };
                        blend_ink(target, ids, weights, column, |i, back| {
                            [f64::from($blend(<$ty>::from(back[0]), ink[at(i)]))]
                        });
                    }
                    3 => {
                        let ink = unsafe { from_raw_parts(value.cast::<[$ty; 3]>(), samples) };
                        blend_ink::<3>(target, ids, weights, column, |i, back| {
                            std::array::from_fn(|c| f64::from($blend(<$ty>::from(back[c]), ink[at(i)][c])))
                        });
                    }
                    _ => unreachable!(),
                }
            }
        }};
    }
    let (blend32, blend64) = select_channel_blend(if mode == NORMAL_COMBINE { NORMAL } else { mode });
    if float64 {
        mix!(f64,blend64,combine_normal64);
    } else {
        mix!(f32,blend32,combine_normal32);
    }
}

/// # Safety
/// Target has count writable, initialized, interleaved material pixels.
#[no_mangle]
pub unsafe extern "C" fn arachne_normalize_material_normals_v1(target: *mut [f32; WIDTH], count: usize) {
    for pixel in unsafe { from_raw_parts_mut(target, count) } {
        let normal = [pixel[5],pixel[6],pixel[7]];
        let mapped = normal32(normal.map(|c| c * 2.0 - 1.0));
        for (channel, value) in pixel[5..8].iter_mut().zip(mapped) {
            *channel = value as f32;
        }
    }
}
