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
    let mut values = Vec::with_capacity(points.len());
    fbm(points, scale, detail, roughness, perlin3, |v| values.push(v));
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
    let mut output = output.iter_mut();
    fbm(uv, scale, detail, roughness, perlin, |v| { output.next().unwrap().write(v); });
}

fn fbm<const N: usize>(points: &[[f32; N]], scale: &[f32], detail: f64, roughness: f64,
    perlin: impl Fn([f32; N]) -> f32, mut output: impl FnMut(f32)) {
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
    for (i, point) in points.iter().enumerate() {
        let scale = scale[if scale.len() == 1 { 0 } else { i }];
        let mut coords = point.map(|axis| axis * scale);
        let mut total = perlin(coords);
        for &amplitude in &amplitudes[..whole] {
            coords = coords.map(|value| value * 2.0);
            total += perlin(coords) * amplitude;
        }
        let mut value = 0.5 + total * normalize;
        if let Some((amplitude, normalization, fraction)) = fractional {
            let high = 0.5 + (total + perlin(coords.map(|value| value * 2.0)) * amplitude) * normalization;
            value += fraction * (high - value);
        }
        output(value);
    }
}
