//! A sector average of the airlight just above the HDR horizon.
//! Small readback from three sky rows, independent of panorama resolution.
//! Trim the brightest and darkest eighth (sun disc and foreground objects).
use serde_json::{json, Value};

const SECTORS: usize = 16;
const SAMPLES: usize = 48;
const TRIM: usize = SAMPLES / 8;

pub(crate) fn horizon(samples: Vec<[u8; 4]>) -> Result<Value, &'static str> {
    if samples.len() != SECTORS * SAMPLES {
        return Err("地平线采样数量无效");
    }
    let mut colors = [[0.0_f64; 3]; SECTORS];
    for (result, group) in colors.iter_mut().zip(samples.chunks_exact(SAMPLES)) {
        let mut points: [([f64; 3], f64); SAMPLES] = std::array::from_fn(|i| {
            let [r, g, b, e] = group[i];
            // Same exponent range as the panorama importer.
            let scale = 2.0_f64.powi(e.min(143) as i32 - 136);
            let rgb = [r, g, b].map(|v| v as f64 * scale);
            let luma = rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
            (rgb, luma)
        });
        points.sort_unstable_by(|a, b| a.1.total_cmp(&b.1));
        for (point, _) in &points[TRIM..SAMPLES - TRIM] {
            for k in 0..3 {
                result[k] += point[k];
            }
        }
        for v in result {
            *v /= (SAMPLES - TRIM * 2) as f64;
        }
    }
    Ok(json!(colors))
}
