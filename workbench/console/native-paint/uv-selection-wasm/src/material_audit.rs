//! Inspect covered, visible pixels of a packed live material. Output is one
//! 512-wide diagnostic map plus exact per-rule counts, never a second full frame.
use std::slice::{from_raw_parts, from_raw_parts_mut};

fn issues(p: &[u8]) -> u8 {
    if p[5] & 4 == 0 || p[13] == 0 {
        return 0;
    }
    let metal = (26..=229).contains(&p[3]);
    let brightest = p[0].max(p[1]).max(p[2]);
    let albedo = if p[3] < 26 {
        !(30..=240).contains(&brightest)
    } else {
        p[3] > 229 && brightest < 150
    };
    let len2: i32 = p[6..9]
        .iter()
        .map(|&v| (2 * i32::from(v) - 255).pow(2))
        .sum();
    let normal = p[8] < 127 || !(52670..=78680).contains(&len2);
    8 | (metal as u8) | ((albedo as u8) << 1) | ((normal as u8) << 2)
}

// JS supplies disjoint buffers for a 32-row band, the reduced map and four counts.
#[no_mangle]
pub unsafe extern "C" fn audit_material_band(
    input: *const u8,
    side: usize,
    output: *mut u8,
    counts: &mut [u32; 4],
) {
    if !matches!(side, 512 | 4096) {
        return;
    }
    let scale = side / 512;
    let out = from_raw_parts_mut(output, 512 * 32 / scale * 4);
    out.fill(0);
    counts.fill(0);
    for (i, p) in from_raw_parts(input, side * 32 * 15)
        .chunks_exact(15)
        .enumerate()
    {
        let mask = issues(p);
        if mask == 0 {
            continue;
        }
        let k = 4 * ((i / side / scale) * 512 + i % side / scale);
        if out[k + 3] == 0 {
            out[k..k + 3].copy_from_slice(&p[..3]);
        }
        out[k + 3] |= mask;
        for (bit, n) in counts.iter_mut().enumerate() {
            *n += u32::from((mask >> bit) & 1);
        }
    }
}
