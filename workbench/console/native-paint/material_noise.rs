//! Normalized 2D and 3D fBM for editable material graphs.
//!
//! Based on Blender blenlib/intern/noise.cc (Blender 4.5).
//! SPDX-FileCopyrightText: 2009-2010 Sony Pictures Imageworks Inc., et al.
//! SPDX-FileCopyrightText: 2011 Blender Authors
//! SPDX-License-Identifier: GPL-2.0-or-later AND BSD-3-Clause
//!
//! The 3-Clause BSD License
//! ------------------------
//!
//! Redistribution and use in source and binary forms, with or without
//! modification, are permitted provided that the following conditions are met:
//!
//! * Redistributions of source code must retain the above copyright notice,
//!   this list of conditions and the following disclaimer.
//!
//! * Redistributions in binary form must reproduce the above copyright notice,
//!   this list of conditions and the following disclaimer in the documentation
//!   and/or other materials provided with the distribution.
//!
//! * Neither the name of the copyright holder nor the names of its contributors may be
//!   used to endorse or promote products derived from this software without
//!   specific prior written permission.
//!
//! THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
//! AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
//! IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
//! ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE
//! LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
//! CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
//! SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
//! INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
//! CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
//! ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
//! POSSIBILITY OF SUCH DAMAGE.

use std::mem::MaybeUninit;
use std::slice::{from_raw_parts, from_raw_parts_mut};

fn hash(mut a: u32, mut b: u32, mut c: u32) -> u32 {
    c = (c ^ b).wrapping_sub(b.rotate_left(14));
    a = (a ^ c).wrapping_sub(c.rotate_left(11));
    b = (b ^ a).wrapping_sub(a.rotate_left(25));
    c = (c ^ b).wrapping_sub(b.rotate_left(16));
    a = (a ^ c).wrapping_sub(c.rotate_left(4));
    b = (b ^ a).wrapping_sub(a.rotate_left(14));
    (c ^ b).wrapping_sub(b.rotate_left(24))
}

fn direction(ix: u32, iy: u32) -> [f32; 2] {
    let seed = 0xdeadbeef_u32 + 21;
    let h = hash(seed.wrapping_add(ix), seed.wrapping_add(iy), seed) & 7;
    const DIRECTIONS: [[f32; 2]; 8] = [
        [1., 2.], [-1., 2.], [1., -2.], [-1., -2.],
        [2., 1.], [2., -1.], [-2., 1.], [-2., -1.],
    ];
    DIRECTIONS[h as usize]
}

fn gradient([u, v]: [f32; 2], x: f32, y: f32) -> f32 {
    u * x + v * y
}

fn lattice(coord: f32) -> (u32, f32) {
    let magnitude = coord.abs();
    let wrapped = if magnitude < 100000.0 {
        coord
    } else {
        coord % 100000.0 + if magnitude >= 1000000.0 { 0.5 } else { 0.0 }
    };
    let cell = wrapped.floor();
    (cell as i32 as u32, wrapped - cell)
}

fn fade(t: f32) -> f32 {
    t * t * t * (t * (t * 6.0 - 15.0) + 10.0)
}

// Each worker remembers the last lattice cell at each octave. The
// base, whole octaves and optional fractional octave have separate slots.
const CACHE_SLOTS: usize = 1 + 15 + 1;

#[derive(Clone, Copy)]
struct Cell {
    xy: [u32; 2],
    corners: [[f32; 2]; 4],
}

fn perlin(coords: [f32; 2], cell: &mut Option<Cell>) -> f32 {
    let (ix, x) = lattice(coords[0]);
    let (iy, y) = lattice(coords[1]);
    let (fx, fy) = (fade(x), fade(y));
    let corners = match cell {
        Some(c) if c.xy == [ix, iy] => c.corners,
        _ => {
            let nx = ix.wrapping_add(1);
            let ny = iy.wrapping_add(1);
            let corners = [
                direction(ix, iy), direction(nx, iy),
                direction(ix, ny), direction(nx, ny),
            ];
            *cell = Some(Cell { xy: [ix, iy], corners });
            corners
        }
    };
    let [a, b, c, d] = corners;
    let lower = (1.0 - fx) * gradient(a, x, y) + fx * gradient(b, x - 1.0, y);
    let upper = (1.0 - fx) * gradient(c, x, y - 1.0) + fx * gradient(d, x - 1.0, y - 1.0);
    ((1.0 - fy) * lower + fy * upper) * 0.6616
}

fn perlin3(point: [f32; 3]) -> f32 {
    let [(ix, x), (iy, y), (iz, z)] = point.map(lattice);
    let [fx, fy, fz] = [x, y, z].map(fade);
    let seed = 0xdeadbeef_u32 + 25;
    let gradient = |dx: u32, dy: u32, dz: u32| {
        let h = hash(seed.wrapping_add(ix).wrapping_add(dx), seed.wrapping_add(iy).wrapping_add(dy),
                     seed.wrapping_add(iz).wrapping_add(dz)) & 15;
        let (x, y, z) = (x - dx as f32, y - dy as f32, z - dz as f32);
        let u = if h < 8 { x } else { y };
        let v = if h < 4 { y } else if h == 12 || h == 14 { x } else { z };
        (if h & 1 == 0 { u } else { -u }) + (if h & 2 == 0 { v } else { -v })
    };
    let row = |dy, dz| (1.0 - fx) * gradient(0, dy, dz) + fx * gradient(1, dy, dz);
    let plane = |dz| (1.0 - fy) * row(0, dz) + fy * row(1, dz);
    ((1.0 - fz) * plane(0) + fz * plane(1)) * 0.9820
}

pub(crate) fn noise3(points: &[[f32; 3]], scale: &[f32], detail: f64, roughness: f64) -> Vec<f32> {
    let mut values = vec![0.0_f32; points.len()];
    fbm_slice(points, scale, detail, roughness, |p, _| perlin3(p), &mut values, |slot, v| *slot = v);
    values
}

/// Evaluate normalized 2D Noise for a contiguous batch of UVs.
/// # Safety
/// UV and output have count entries, and scale has one value or count values.
/// Buffers are disjoint and aligned. Detail is in the authored range [0, 15].
#[no_mangle]
pub unsafe extern "C" fn arachne_material_noise_v1(
    uv: *const [f32; 2], count: usize, scale: *const f32, scale_count: usize,
    detail: f64, roughness: f64, output: *mut MaybeUninit<f32>,
) {
    let (uv, scale, output) = unsafe {
        (from_raw_parts(uv, count), from_raw_parts(scale, scale_count), from_raw_parts_mut(output, count))
    };
    let mut cells = [None; CACHE_SLOTS];
    let sample = move |p, i: usize| perlin(p, &mut cells[i]);
    fbm_slice(uv, scale, detail, roughness, sample, output, |slot, v| { slot.write(v); });
}

fn fbm_params(detail: f64, roughness: f64) -> ([f32; 15], usize, f32, Option<(f32, f32, f32)>) {
    // Store octave gains in their original sample precision. Their sum and
    // the fractional octave's normalization are computed in f64 as before.
    let mut amplitudes = [0.0_f32; 15];
    let whole = if roughness == 0.0 { 0 } else { detail as usize };
    let (mut gain, mut weight) = (1.0_f64, 1.0_f64);
    for amplitude in &mut amplitudes[..whole] {
        gain *= roughness;
        weight += gain;
        *amplitude = gain as f32;
    }
    let normalize = (0.5 / weight) as f32;
    let fraction = detail - detail.trunc();
    let fractional = (roughness != 0.0 && fraction != 0.0).then(|| {
        let next = gain * roughness;
        (next as f32, (0.5 / (weight + next)) as f32, fraction as f32)
    });
    (amplitudes, whole, normalize, fractional)
}

fn fbm_chunk<const N: usize, O>(
    points: &[[f32; N]], scale: &[f32], offset: usize,
    amplitudes: &[f32], normalize: f32, fractional: Option<(f32, f32, f32)>,
    mut perlin: impl FnMut([f32; N], usize) -> f32, output: &mut [O], write: impl Fn(&mut O, f32),
) {
    let single_scale = scale.len() == 1;
    for (i, (point, slot)) in points.iter().zip(output.iter_mut()).enumerate() {
        let scale = scale[if single_scale { 0 } else { offset + i }];
        let mut coords = point.map(|axis| axis * scale);
        let mut total = perlin(coords, 0);
        for (level, &amplitude) in amplitudes.iter().enumerate() {
            coords = coords.map(|value| value * 2.0);
            total += perlin(coords, level + 1) * amplitude;
        }
        let mut value = 0.5 + total * normalize;
        if let Some((amplitude, normalization, fraction)) = fractional {
            let extra = perlin(coords.map(|value| value * 2.0), amplitudes.len() + 1);
            let high = 0.5 + (total + extra * amplitude) * normalization;
            value += fraction * (high - value);
        }
        write(slot, value);
    }
}

fn fbm_slice<const N: usize, O: Send>(
    points: &[[f32; N]], scale: &[f32], detail: f64, roughness: f64,
    perlin: impl FnMut([f32; N], usize) -> f32 + Copy + Send, output: &mut [O], write: impl Fn(&mut O, f32) + Sync,
) {
    let (amplitudes, whole, normalize, fractional) = fbm_params(detail, roughness);
    let octaves = &amplitudes[..whole];
    let bands = (points.len() / 16384).min(8);
    let workers = if bands > 1 {
        std::thread::available_parallelism().map_or(1, |n| n.get().min(bands))
    } else {
        1
    };
    if workers <= 1 {
        fbm_chunk(points, scale, 0, octaves, normalize, fractional, perlin, output, write);
        return;
    }
    let chunk = points.len().div_ceil(workers);
    let write = &write;
    std::thread::scope(|scope| {
        let mut offset = 0;
        for (pts, out) in points.chunks(chunk).zip(output.chunks_mut(chunk)) {
            let start = offset;
            offset += pts.len();
            scope.spawn(move || {
                fbm_chunk(pts, scale, start, octaves, normalize, fractional, perlin, out, write);
            });
        }
    });
}

#[derive(Clone, Copy, Debug)]
pub enum Pattern { Ridge, Turbulence, Warp }

impl Pattern {
    pub fn parse(kind: &str) -> Option<Self> {
        match kind {
            "ridgedNoise" => Some(Self::Ridge),
            "turbulence" => Some(Self::Turbulence),
            "warpedNoise" => Some(Self::Warp),
            _ => None,
        }
    }

    pub fn evaluate(self, uv: &[[f32; 2]], scale: &[f32], detail: f64, roughness: f64) -> Vec<f32> {
        // Shape each octave before summing. fbm_slice maps signed values to [0, 1].
        // A warp samples two offsets and then the displaced point.
        let mut cells = [[None; 3]; CACHE_SLOTS];
        let sample = move |p: [f32; 2], i: usize| match self {
            Self::Ridge => 2. * (1. - perlin(p, &mut cells[i][0]).abs()).max(0.).powi(2) - 1.,
            Self::Turbulence => 2. * perlin(p, &mut cells[i][0]).abs() - 1.,
            Self::Warp => {
                let [x, y] = p;
                let u = x + perlin([x * 0.6, y * 0.6], &mut cells[i][0]);
                let v = y + perlin([x * 0.6 + 5.1, y * 0.6 - 7.3], &mut cells[i][1]);
                perlin([u, v], &mut cells[i][2])
            }
        };
        let mut out = vec![0.; uv.len()];
        fbm_slice(uv, scale, detail, roughness, sample, &mut out, |s, v| *s = v.clamp(0., 1.));
        out
    }
}

#[test]
fn fractal_patterns_share_scale_and_fractional_octave_semantics() {
    let uv: Vec<_> = (0..100).map(|i| [i as f32 * 0.013, 0.45]).collect();
    let values = [Pattern::Ridge, Pattern::Turbulence, Pattern::Warp].map(|p| {
        let a = p.evaluate(&uv, &[6.], 2.25, 0.6);
        assert_eq!(a, p.evaluate(&uv, &[6.; 100], 2.25, 0.6));
        assert_ne!(a, p.evaluate(&uv, &[6.], 2., 0.6));
        assert!(a.iter().all(|v| (0.0..=1.).contains(v)));
        a
    });
    assert_ne!(values[0], values[1]);
    assert_ne!(values[1], values[2]);
}

#[test]
fn cached_cells_keep_original_signed_gradients_and_wrapping() {
    fn direct([u, v]: [f32; 2]) -> f32 {
        let coord = |value: f32| {
            let magnitude = value.abs();
            let reduced = if magnitude < 100000. { value } else { value % 100000. };
            let wrapped = reduced + if magnitude >= 1000000. { 0.5 } else { 0. };
            let cell = wrapped.floor();
            (cell as i32 as u32, wrapped - cell)
        };
        let (ix, x) = coord(u);
        let (iy, y) = coord(v);
        let gradient = |dx: u32, dy: u32| {
            let seed = 0xdeadbeef_u32 + 21;
            let h = hash(
                seed.wrapping_add(ix.wrapping_add(dx)),
                seed.wrapping_add(iy.wrapping_add(dy)),
                seed,
            ) & 7;
            let (x, y) = (x - dx as f32, y - dy as f32);
            let (u, v) = if h < 4 { (x, 2. * y) } else { (y, 2. * x) };
            (if h & 1 != 0 { -u } else { u }) + (if h & 2 != 0 { -v } else { v })
        };
        let (fx, fy) = (fade(x), fade(y));
        let row = |dy| (1. - fx) * gradient(0, dy) + fx * gradient(1, dy);
        ((1. - fy) * row(0) + fy * row(1)) * 0.6616
    }
    let mut cell = None;
    for y in [0., -0., -0.375, 1.25, 99999.75, -100000., 1000000.25, -1e9] {
        for i in -1024..=1024 {
            let point = [i as f32 / 34., y];
            assert_eq!(perlin(point, &mut cell).to_bits(), direct(point).to_bits());
        }
    }
}

#[test]
fn warped_and_fractional_octaves_are_independent_of_prior_samples() {
    let uv = [[0.31, 0.65], [0.32, 0.65], [-1., 0.5], [0.31, 0.65]];
    let scales = [1., 1., 17., 1.];
    for pattern in [Pattern::Ridge, Pattern::Turbulence, Pattern::Warp] {
        for detail in [0., 2.5, 14.75, 15.] {
            let all = pattern.evaluate(&uv, &scales, detail, 0.7);
            for i in 0..uv.len() {
                let single = pattern.evaluate(&[uv[i]], &[scales[i]], detail, 0.7);
                assert_eq!(all[i].to_bits(), single[0].to_bits());
            }
        }
    }
}
