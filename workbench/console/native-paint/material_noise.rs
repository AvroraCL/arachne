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

fn gradient(ix: u32, iy: u32, x: f32, y: f32) -> f32 {
    let seed = 0xdeadbeef_u32 + 21;
    let h = hash(seed.wrapping_add(ix), seed.wrapping_add(iy), seed) & 7;
    let (u, v) = if h < 4 { (x, 2.0 * y) } else { (y, 2.0 * x) };
    let u = if h & 1 != 0 { -u } else { u };
    let v = if h & 2 != 0 { -v } else { v };
    u + v
}

fn lattice(coord: f32) -> (u32, f32) {
    let magnitude = coord.abs();
    let reduced = if magnitude < 100000.0 { coord } else { coord % 100000.0 };
    let wrapped = reduced + if magnitude >= 1000000.0 { 0.5 } else { 0.0 };
    let cell = wrapped.floor();
    (cell as i32 as u32, wrapped - cell)
}

fn fade(t: f32) -> f32 {
    t * t * t * (t * (t * 6.0 - 15.0) + 10.0)
}

fn perlin(coords: [f32; 2]) -> f32 {
    let (ix, x) = lattice(coords[0]);
    let (iy, y) = lattice(coords[1]);
    let (fx, fy) = (fade(x), fade(y));
    let nx = ix.wrapping_add(1);
    let ny = iy.wrapping_add(1);
    let lower = (1.0 - fx) * gradient(ix, iy, x, y) + fx * gradient(nx, iy, x - 1.0, y);
    let upper = (1.0 - fx) * gradient(ix, ny, x, y - 1.0) + fx * gradient(nx, ny, x - 1.0, y - 1.0);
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
    fbm_slice(points, scale, detail, roughness, perlin3, &mut values, |slot, v| *slot = v);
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
    fbm_slice(uv, scale, detail, roughness, perlin, output, |slot, v| { slot.write(v); });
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
    perlin: impl Fn([f32; N]) -> f32, output: &mut [O], write: impl Fn(&mut O, f32),
) {
    let single_scale = scale.len() == 1;
    for (i, (point, slot)) in points.iter().zip(output.iter_mut()).enumerate() {
        let scale = scale[if single_scale { 0 } else { offset + i }];
        let mut coords = point.map(|axis| axis * scale);
        let mut total = perlin(coords);
        for &amplitude in amplitudes {
            coords = coords.map(|value| value * 2.0);
            total += perlin(coords) * amplitude;
        }
        let mut value = 0.5 + total * normalize;
        if let Some((amplitude, normalization, fraction)) = fractional {
            let high = 0.5 + (total + perlin(coords.map(|value| value * 2.0)) * amplitude) * normalization;
            value += fraction * (high - value);
        }
        write(slot, value);
    }
}

fn fbm_slice<const N: usize, O: Send>(
    points: &[[f32; N]], scale: &[f32], detail: f64, roughness: f64,
    perlin: impl Fn([f32; N]) -> f32 + Sync, output: &mut [O], write: impl Fn(&mut O, f32) + Sync,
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
    let perlin = &perlin;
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
        let sample = |p: [f32; 2]| match self {
            Self::Ridge => 2. * (1. - perlin(p).abs()).max(0.).powi(2) - 1.,
            Self::Turbulence => 2. * perlin(p).abs() - 1.,
            Self::Warp => {
                let [x, y] = p;
                perlin([x + perlin([x * 0.6, y * 0.6]), y + perlin([x * 0.6 + 5.1, y * 0.6 - 7.3])])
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
