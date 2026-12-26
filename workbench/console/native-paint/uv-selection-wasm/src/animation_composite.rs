use serde::Deserialize;

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
enum Operation {
    Grade {
        exposure: f32,
        saturation: f32,
    },
    Glow {
        threshold: f32,
        radius: usize,
        strength: f32,
    },
}

// Caller provides tightly packed canvas RGBA8 followed by the UTF-8 recipe.
#[no_mangle]
pub unsafe extern "C" fn animation_composite(ptr: *mut u8, w: usize, h: usize, len: usize) -> bool {
    if !(1..=8192).contains(&w) || !(1..=8192).contains(&h) || len > 131072 {
        return false;
    }
    let bytes = std::slice::from_raw_parts_mut(ptr, w * h * 4 + len);
    let (image, json) = bytes.split_at_mut(w * h * 4);
    let Ok(ops) = serde_json::from_slice::<Vec<Operation>>(json) else {
        return false;
    };
    if ops.len() > 128 {
        return false;
    }
    let decode: [f32; 256] = std::array::from_fn(|i| {
        let v = i as f32 / 255.;
        if v <= 0.04045 {
            v / 12.92
        } else {
            ((v + 0.055) / 1.055).powf(2.4)
        }
    });
    let mut pixels: Vec<_> = image
        .chunks_exact(4)
        .map(|p| {
            let a = p[3] as f32 / 255.;
            let rgb = |i: usize| decode[p[i] as usize] * a;
            [rgb(0), rgb(1), rgb(2), a]
        })
        .collect();
    for op in ops {
        match op {
            Operation::Grade {
                exposure,
                saturation,
            } if exposure.abs() <= 24. && (0.0..=10.).contains(&saturation) => {
                crate::frame_nodes::grade(&mut pixels, exposure, saturation)
            }
            Operation::Glow {
                threshold,
                radius,
                strength,
            } if threshold >= 0.
                && (1..=256).contains(&radius)
                && (0.0..=10.).contains(&strength) =>
            {
                crate::frame_nodes::glow(&mut pixels, w, h, threshold, radius, strength)
            }
            _ => return false,
        }
    }
    for (b, p) in image.chunks_exact_mut(4).zip(pixels) {
        for c in 0..3 {
            let t = if p[3] > 0. {
                (p[c] / p[3]).clamp(0., 1.)
            } else {
                0.
            };
            let v = if t <= 0.0031308 {
                12.92 * t
            } else {
                1.055 * t.powf(1. / 2.4) - 0.055
            };
            b[c] = (v * 255.).round() as u8;
        }
        b[3] = (p[3] * 255.).round() as u8;
    }
    true
}
