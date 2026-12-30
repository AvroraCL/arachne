//! Keep spacing, scatter, pressure and stroke breaks in Rust. Index only
//! dense round/elliptical dabs within the already clipped document tile.
use super::{Brush, Stroke};
use crate::gpu::bake::{self, Kind};

pub(super) fn weights(
    b: &Brush,
    stroke: &Stroke,
    points: &[[f64; 3]],
    breaks: &[usize],
) -> Option<Vec<f32>> {
    const CELL: usize = 16;
    const MAX_REFS: usize = 4_000_000;
    let n = b.width.checked_mul(b.height)?;
    let grid = b.raster as f64;
    if !bake::enabled(n, true)
        || stroke.radius * grid < 16.
        || b.raster > u32::MAX as usize
        || b.left > u32::MAX as usize
        || b.bottom > u32::MAX as usize
    {
        return None;
    }
    let cols = b.width.div_ceil(CELL);
    let rows = b.height.div_ceil(CELL);
    let mut bins = vec![Vec::new(); cols * rows];
    let mut data = vec![
        b.softness as f32,
        b.roundness as f32,
        b.cos as f32,
        b.sin as f32,
        u8::from(stroke.spacing != 0.) as f32,
        0.,
        0.,
        0.,
    ];
    let mut refs = 0;
    let mut overflow = false;
    stroke.for_each_dab(points, breaks, |[u, v, r, strength]| {
        if overflow {
            return;
        }
        let range = |p: f64, origin: usize, side: usize| {
            let lo = (((p - r) * grid).floor() as usize)
                .saturating_sub(origin)
                .min(side);
            let hi = (((p + r) * grid).ceil() as usize)
                .saturating_sub(origin)
                .min(side);
            lo / CELL..hi.div_ceil(CELL)
        };
        let x = range(u, b.left, b.width);
        let y = range(v, b.bottom, b.height);
        if x.is_empty() || y.is_empty() {
            return;
        }
        refs += x.len() * y.len();
        if refs > MAX_REFS || data.len() >= 262144 {
            overflow = true;
            return;
        }
        let id = (data.len() / 4) as u32;
        data.extend([u as f32, v as f32, r as f32, (strength * b.gain) as f32]);
        for row in y {
            for col in x.clone() {
                let bin = &mut bins[row * cols + col];
                if bin.len() >= 4096 {
                    overflow = true;
                    return;
                }
                bin.push(id);
            }
        }
    });
    // Sparse strokes and tiny patches are faster directly in the CPU cache.
    let work = refs * CELL * CELL;
    if overflow || work < n * 2 || work < 1_000_000 || !bake::enabled(n, work >= 24_000_000) {
        return None;
    }
    let mut index = Vec::with_capacity(bins.len() + 1 + refs);
    index.resize(bins.len() + 1, 0);
    for (i, bin) in bins.into_iter().enumerate() {
        index[i] = index.len() as u32;
        index.extend(bin);
    }
    index[cols * rows] = index.len() as u32;
    let rect = [[
        b.width as u32,
        b.left as u32,
        b.bottom as u32,
        b.raster as u32,
    ]];
    Some(
        bake::compute(Kind::Brush(n), &rect, std::iter::once((data, index)))?
            .into_iter()
            .map(f32::from_bits)
            .collect(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::brush::{rasterize, Image, ImageView};
    #[test]
    #[ignore = "requires a hardware compute adapter"]
    fn gpu_brush_clipped_flow_and_max_agree_with_rust() {
        let b = Brush {
            width: 1025,
            height: 512,
            raster: 4096,
            left: 1024,
            bottom: 1536,
            clip_left: 1024,
            clip_bottom: 1536,
            clip_right: 2049,
            clip_top: 2048,
            footprint: 1.,
            softness: 0.34,
            gain: 0.75,
            roundness: 0.7,
            cos: 0.8,
            sin: 0.6,
            grain: 0.,
        };
        let empty = Image {
            view: &ImageView {
                width: 0,
                height: 0,
            },
            pixels: &[],
        };
        let points: Vec<_> = (0..140)
            .map(|i| [0.23 + i as f64 / 490., 0.57, 0.82])
            .collect();
        for spacing in [0., 0.015] {
            let s = Stroke {
                radius: 0.07,
                spacing,
                scatter: 0.08,
                seed: 42,
                pressure_mode: 2,
            };
            let mut cpu = vec![0.; b.width * b.height];
            let t = std::time::Instant::now();
            rasterize(&b, &s, &points, &[52], &empty, &empty, &mut cpu);
            let cpu_time = t.elapsed();
            let t = std::time::Instant::now();
            let gpu = weights(&b, &s, &points, &[52]).unwrap();
            let gpu_time = t.elapsed();
            let max = cpu
                .iter()
                .zip(gpu)
                .map(|(a, b)| (a - b).abs())
                .fold(0., f32::max);
            eprintln!("brush {spacing}: CPU {cpu_time:?}, GPU {gpu_time:?}, max {max}");
            assert!(max < 0.00001);
        }
    }
}
