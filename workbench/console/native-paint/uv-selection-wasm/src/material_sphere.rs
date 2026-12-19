//! Interactive library swatch. Shade a sphere in linear light with an area
//! highlight, rim and ground bounce. Optional 128px image maps are RGBA8.
const SIDE: usize = 128;
type V = [f64; 3];
fn dot(a: V, b: V) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn norm(v: V) -> V {
    let d = dot(v, v).sqrt().max(1e-8);
    v.map(|c| c / d)
}
fn decode(c: f64) -> f64 {
    if c <= 0.04045 {
        c / 12.92
    } else {
        ((c + 0.055) / 1.055).powf(2.4)
    }
}
fn encode(x: f64) -> u8 {
    let c = x.clamp(0., 1.);
    (255.
        * if c < 0.0031308 {
            12.92 * c
        } else {
            1.055 * c.powf(1. / 2.4) - 0.055
        })
    .round() as u8
}

// RGB, metallic, roughness, light XY, longitude, texture bitset.
#[no_mangle]
pub extern "C" fn render_material_sphere(
    settings: &[f64; 9],
    maps: &[[[u8; 4]; SIDE * SIDE]; 4],
    out: &mut [[u8; 4]; SIDE * SIDE],
) {
    let [r, g, b, metal, rough, dx, dy, angle, bits] = *settings;
    let flags = bits as u8 & 15;
    // Analytic lighting presets. Keep the original library lighting untouched.
    let (direct, fill, ambient_gain, lobe, exposure) = match (bits as u8) >> 4 {
        1 => ([1., 0.96, 0.91], [0.69, 0.84, 1.], 2.4, 0.5, 0.86),
        2 => ([1., 0.54, 0.24], [0.48, 0.68, 1.], 0.85, 2.4, 1.2),
        3 => ([0.68, 0.85, 1.], [0.44, 0.56, 0.82], 0.35, 3.5, 0.85),
        _ => ([1.; 3], [1.; 3], 1., 1., 1.),
    };
    let light = norm([dx, dy, 0.78]);
    let half = norm([light[0], light[1], light[2] + 1.]);
    let base = [r, g, b].map(decode);
    for (i, pixel) in out.iter_mut().enumerate() {
        let x = (i % SIDE) as f64 + 0.5 - 64.;
        let y = 63.5 - (i / SIDE) as f64;
        let (x, y) = (x / 63., y / 63.);
        let radius = x * x + y * y;
        if radius > 1. {
            *pixel = [0; 4];
            continue;
        }
        let z = (1. - radius).sqrt();
        let mut n = [x, y, z];
        let mut color = base;
        let (mut m, mut roughness) = (metal, rough);
        if flags != 0 {
            let phi = x.atan2(z);
            let u = (0.5 + phi / std::f64::consts::TAU + angle).rem_euclid(1.);
            let v = 0.5 - y.asin() / std::f64::consts::PI;
            let texel = ((v * 128.) as usize).min(127) * SIDE + (u * 128.) as usize % SIDE;
            let sample = |k: usize| maps[k][texel].map(|c| f64::from(c) / 255.);
            if flags & 1 != 0 {
                let [r, g, b, _] = sample(0);
                color = [r, g, b].map(decode);
            }
            if flags & 2 != 0 {
                m = sample(1)[0];
            }
            if flags & 4 != 0 {
                roughness = sample(2)[0];
            }
            if flags & 8 != 0 {
                let [a, b, c, _] = sample(3).map(|v| 2. * v - 1.);
                let (s, t) = phi.sin_cos();
                n = norm([
                    a * t - b * s * y + c * x,
                    b * (1. - y * y).sqrt() + c * y,
                    -a * s - b * t * y + c * z,
                ]);
            }
        }
        let r = roughness.clamp(0.04, 1.);
        let diffuse = dot(n, light).max(0.);
        let spec = dot(n, half).max(0.).powf(2. * lobe / (0.014 + r.powi(4)));
        let rim = dot(n, [-0.72, 0.45, -0.18]).max(0.).powf(2.);
        let grazing = (1. - n[2].max(0.)).powi(5);
        for k in 0..3 {
            let f0 = 0.04 * (1. - m) + color[k] * m;
            let fresnel = f0 + (1. - f0) * grazing;
            let ambient = 0.095 + 0.13 * n[1].abs();
            let sky = 0.12 + 0.56 * (n[1] * 0.5 + 0.5).powi(2) + rim;
            let value = color[k]
                * (1. - m)
                * (ambient * ambient_gain * fill[k] + 0.93 * diffuse * direct[k])
                + fresnel * (sky * fill[k] + spec * direct[k] * 3.4 / (0.28 + r * r))
                + 0.24 * rim * fill[k];
            let value = value * exposure;
            pixel[k] = encode(value / (1. + 0.35 * value));
        }
        pixel[3] = ((1. - radius) * 31.5).min(1.).mul_add(255., 0.).round() as u8;
    }
}
