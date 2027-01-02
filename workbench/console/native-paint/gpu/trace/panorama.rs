//! A compact equal-angle importance table plus the original RGBE texels.
//! The sun and fog palette come from the same Rust planner as the viewport.
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};

const COLS: usize = 128;
const ROWS: usize = 64;
const CELLS: usize = COLS * ROWS;
const HEADER: usize = 64;
pub(super) fn prepare(world: &Value, center: f64, radius: f64) -> Result<Vec<u32>> {
    if world.is_null() {
        return Ok(vec![0]);
    }
    let src = world["hdr"].as_str().ok_or("缺少天空数据")?;
    let w = [512usize, 1024, 2048, 4096]
        .into_iter()
        .find(|w| (w * w * 2).div_ceil(3) * 4 == src.len())
        .ok_or("天空尺寸无效")?;
    let h = w / 2;
    let num = |key: &str| world[key].as_f64().unwrap_or_default() as f32;
    let mut out = vec![0; HEADER + CELLS + w * h];
    let start = HEADER + CELLS;
    let dest = bytemuck::cast_slice_mut(&mut out[start..]);
    if STANDARD.decode_slice(src, dest)? != w * h * 4 {
        return Err("天空像素长度错误".into());
    }
    let rotation = if world["sky"] == "hdr" {
        num("rotation")
    } else {
        0.
    };
    let shift = (rotation * w as f32 / 360. + 0.5)
        .floor()
        .rem_euclid(w as f32) as usize;
    out[0] = w as u32;
    out[1] = if world["background"] == true {
        num("backgroundEv").exp2()
    } else {
        -1.
    }
    .to_bits();
    out[2] = num("fog").to_bits();
    out[3] = (center as f32).to_bits();
    out[4] = (radius as f32).to_bits();
    for (base, data, n) in [
        (5, &world["sun"]["direction"], 3),
        (8, &world["basis"], 2),
        (10, &world["horizon"], 48),
    ] {
        let values = data
            .as_array()
            .filter(|v| v.len() == n)
            .ok_or("天空参数无效")?;
        for (i, v) in values.iter().enumerate() {
            out[base + i] = (v.as_f64().ok_or("天空参数无效")? as f32).to_bits();
        }
    }
    let mut weights = vec![0f64; CELLS];
    for (y, row) in out[start..].chunks_exact_mut(w).enumerate() {
        row.rotate_left(shift);
        let solid = ((y as f64 + 0.5) * std::f64::consts::PI / h as f64).sin();
        for (x, p) in row.iter().enumerate() {
            let [r, g, b, e] = p.to_le_bytes();
            if e > 143 {
                return Err("天空像素超出范围".into());
            }
            let lum = (0.2126 * r as f64 + 0.7152 * g as f64 + 0.0722 * b as f64)
                * 2f64.powi(e as i32 - 136);
            weights[y * ROWS / h * COLS + x * COLS / w] += lum * solid;
        }
    }
    let sum = weights.iter().sum::<f64>();
    let mut acc = 0.;
    // Keep a uniform component for bilinear highlights on either side of a bin.
    for (i, weight) in weights.into_iter().enumerate() {
        acc += if sum > 0. {
            0.98 * weight / sum + 0.02 / CELLS as f64
        } else {
            1. / CELLS as f64
        };
        out[HEADER + i] = (acc as f32).to_bits();
    }
    Ok(out)
}

#[test]
fn distribution_preserves_texels_and_covers_black_horizons() {
    let mut world = json!({"sky":"hdr","hdr":STANDARD.encode(vec![0;512*256*4]),"rotation":90.,
        "sun":{"direction":[1.,0.,0.]},"basis":[0.,-1.],"horizon":vec![0;48]});
    let black = prepare(&world, 0., 1.).unwrap();
    assert_eq!(f32::from_bits(black[HEADER + CELLS / 2 - 1]), 0.5);
    let mut pixels = vec![0u8; 512 * 256 * 4];
    pixels[512..516].copy_from_slice(&[15, 45, 88, 130]);
    world["hdr"] = json!(STANDARD.encode(pixels));
    let shifted = prepare(&world, 0., 1.).unwrap();
    assert_eq!(shifted[HEADER + CELLS].to_le_bytes(), [15, 45, 88, 130]);
    assert!(f32::from_bits(shifted[HEADER]) > 0.97);
    assert_eq!(f32::from_bits(shifted[HEADER + CELLS - 1]), 1.);
}
