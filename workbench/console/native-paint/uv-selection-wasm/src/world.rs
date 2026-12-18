//! Shared world validation and deterministic daylight for the viewport and offline renderer.
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use serde_json::{json, Value};
use std::f64::consts::{PI, TAU};

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct World {
    sky: String,
    #[serde(rename = "background")]
    _background: bool,
    #[serde(default)]
    background_ev: f64,
    #[serde(default)]
    rotation: f64,
    strength: f64,
    azimuth: f64,
    elevation: f64,
    haze: f64,
    fog: f64,
    #[serde(default)]
    hdr: Option<String>,
    #[serde(default)]
    ocean: Option<Ocean>,
    #[serde(default)]
    #[serde(rename = "mixed")]
    _mixed: bool,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Ocean {
    level: f64,
    height: f64,
    wind: f64,
    direction: f64,
    foam: f64,
    #[serde(default)]
    wake: Option<Wake>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Wake {
    #[serde(default)]
    anchor: Option<u32>,
    x: f64,
    z: f64,
    heading: f64,
    length: f64,
    beam: f64,
}

pub fn check(v: &Value) -> Result<(), &'static str> {
    let w: World = serde_json::from_value(v.clone()).map_err(|_| "世界参数无效")?;
    if !matches!(w.sky.as_str(), "daylight" | "hdr")
        || !(0.0..=360.0).contains(&w.azimuth)
        || !(-12.0..=90.0).contains(&w.elevation)
        || !(0.0..=20.0).contains(&w.strength)
        || !(-10.0..=10.0).contains(&w.background_ev)
        || !(0.0..=360.0).contains(&w.rotation)
        || !(0.0..=1.0).contains(&w.haze)
        || !(0.0..=2.0).contains(&w.fog)
    {
        return Err("天空或太阳参数超出范围");
    }
    if let Some(map) = w.hdr {
        // Older archives use 512. Bound allocation before decoding untrusted data.
        let bytes = [512usize, 1024, 2048]
            .into_iter()
            .map(|w| w * w * 2)
            .find(|n| n.div_ceil(3) * 4 == map.len())
            .ok_or("环境贴图尺寸无效")?;
        if STANDARD.decode(map).map_or(true, |v| {
            v.len() != bytes || v.chunks_exact(4).any(|p| p[3] > 143)
        }) {
            return Err("环境贴图需要有效的 RGBE 数据");
        }
    } else if w.sky == "hdr" {
        return Err("请选择 HDR 或 EXR 环境贴图");
    }
    if let Some(o) = w.ocean {
        if let Some(k) = o.wake {
            if k.x.abs() > 1e6
                || k.z.abs() > 1e6
                || !(0.0..=360.0).contains(&k.heading)
                || !(0.1..=10000.).contains(&k.length)
                || !(0.1..=k.length).contains(&k.beam)
            {
                return Err("请核对航迹位置、方向和船宽，船宽不可超过船长");
            }
        }
        if o.level.abs() > 1e6
            || !(0.0..=20.0).contains(&o.height)
            || !(0.0..=50.0).contains(&o.wind)
            || !(0.0..=360.0).contains(&o.direction)
            || !(0.0..=1.0).contains(&o.foam)
        {
            return Err("海面参数超出范围");
        }
    }
    Ok(())
}

// Integrate single scattering through an exponential atmosphere. Distances in km.
// Equirectangular orientation follows Three.js equirectUv (+Y at v=1).
fn radiance(mu: f64, cos_theta: f64, sun_y: f64, haze: f64) -> [f64; 3] {
    let air_mass = |y: f64| 1.0 / (y.max(0.0) + 0.025);
    let ray = [0.046, 0.108, 0.267];
    let mie = 0.013 + 0.20 * haze;
    let g = 0.78;
    let ray_phase = 3.0 * (1.0 + cos_theta * cos_theta) / (16.0 * PI);
    let mie_phase = (1.0 - g * g) / (4.0 * PI * (1.0 + g * g - 2.0 * g * cos_theta).powf(1.5));
    let daylight = ((sun_y + 0.14) * 7.0).clamp(0.0, 1.0);
    std::array::from_fn(|k| {
        let tau = ray[k] + mie;
        let trans = (-tau * air_mass(mu)).exp();
        let sunlight = (-tau * air_mass(sun_y) * 0.65).exp();
        let source = (ray[k] * ray_phase + mie * mie_phase) / tau;
        let sky = 0.008 + daylight * (13.0 * source * (1.0 - trans) * sunlight + ray[k] * 1.25);
        let disk = if cos_theta > 0.999966 && mu > 0.0 {
            sunlight * daylight * 32.0
        } else {
            0.0
        };
        (sky + disk) * (1.0 - 0.9 * (-mu * 6.0).clamp(0.0, 1.0))
    })
}

pub fn plan(azimuth: f64, elevation: f64, haze: f64, sky: bool) -> Result<Value, &'static str> {
    if !(0.0..=360.0).contains(&azimuth)
        || !(-12.0..=90.0).contains(&elevation)
        || !(0.0..=1.0).contains(&haze)
    {
        return Err("太阳参数超出范围");
    }
    let (y, r) = elevation.to_radians().sin_cos();
    let (s, c) = azimuth.to_radians().sin_cos();
    let direction = [s * r, y, c * r];
    let warm = (1.0 - y.max(0.0) * 2.0).max(0.0);
    let mut result = json!({"direction":direction,"color":[1.0,0.96-0.44*warm,0.91-0.68*warm],"gain":(y*9.0).clamp(0.0,1.0)});
    if sky {
        let mut data = Vec::with_capacity(1024 * 512 * 4);
        for j in 0..512 {
            let (mu, q) = ((j as f64 - 255.5) * PI / 512.0).sin_cos();
            for i in 0..1024 {
                let (z, x) = ((i as f64 - 511.5) * TAU / 1024.0).sin_cos();
                let rgb = radiance(
                    mu,
                    q * (x * direction[0] + z * direction[2]) + mu * y,
                    y,
                    haze,
                );
                let e = rgb.into_iter().fold(0.0, f64::max).log2().floor() as i32 + 1;
                let scale = 256.0 * 2.0_f64.powi(-e);
                data.extend(rgb.map(|v| (v * scale).round() as u8));
                data.push((e + 128) as u8);
            }
        }
        result["pixels"] = json!(STANDARD.encode(data));
    }
    Ok(result)
}

// Deep-water dispersion. Pack angular frequencies and horizontal wave vectors
// once per wind change. The GPU evaluates the phases at exact timeline times.
pub fn waves(wind: f64, direction: f64) -> Result<Value, &'static str> {
    if !(0.0..=50.0).contains(&wind) || !(0.0..=360.0).contains(&direction) {
        return Err("无效风参数");
    }
    let mut waves = Vec::new();
    for (i, (length, spread)) in [
        (1., 0.),
        (0.68, 31.),
        (0.41, -27.),
        (0.28, 65.),
        (0.19, -14.),
        (0.13, -58.),
        (0.08, 23.),
        (0.052, -38.),
    ]
    .into_iter()
    .enumerate()
    {
        let k = TAU / (length * (12.0 + wind * 2.6));
        let (x, z) = (direction + spread).to_radians().sin_cos();
        waves.push([
            k * x,
            k * z,
            (9.81 * k).sqrt(),
            length * (1.0 + 0.1 * (i as f64).sin()) * 0.48,
        ]);
    }
    // Tileable paired slope components, plus a decorrelated foam mask.
    let mut data = Vec::with_capacity(256 * 256 * 4);
    let mut field = vec![[0.0; 3]; 256 * 256];
    for j in 0..36 {
        let a = (j as f64 * 2.399963).sin() * 1.28;
        let f = 4. + (j * 17 % 49) as f64;
        let dx = (a.sin() * f).round();
        let dz = (a.cos() * f).round();
        let weight = (6. / f).sqrt();
        for (i, s) in field.iter_mut().enumerate() {
            let phase =
                TAU * (dx * (i % 256) as f64 + dz * (i / 256) as f64) / 256. + j as f64 * 1.731;
            let (v, d) = phase.sin_cos();
            s[0] += d * dx / f * weight;
            s[1] += d * dz / f * weight;
            s[2] += v * weight;
        }
    }
    for s in field {
        data.extend(s.map(|n| (128. + n * 22.).round() as u8));
        data.push(255);
    }
    Ok(json!({"waves":waves,"ripples":STANDARD.encode(data)}))
}

// Column-major object-to-world transform after the animation pose is applied.
// Use the horizontal projections of both axes for vessels with pitch and roll.
pub fn wake(k: Wake, matrix: [f64; 16]) -> Result<Value, &'static str> {
    if k.anchor.is_none() || !matrix.iter().all(|x| x.is_finite()) {
        return Err("缺少航迹绑定物体");
    }
    let (s, c) = k.heading.to_radians().sin_cos();
    let project = |x: f64, z: f64| {
        [
            matrix[0] * x + matrix[8] * z,
            matrix[2] * x + matrix[10] * z,
        ]
    };
    let [x, z] = project(k.x, k.z);
    let [dx, dz] = project(s, c);
    let [bx, bz] = project(c, -s);
    let length = k.length * dx.hypot(dz);
    let beam = k.beam * bx.hypot(bz);
    if !(length > 1e-6 && beam > 1e-6) {
        return Ok(Value::Null);
    }
    Ok(json!({"x":x+matrix[12],"z":z+matrix[14],
        "length":length,"beam":beam,"heading":dx.atan2(dz).to_degrees().rem_euclid(360.)}))
}

// The timeline supplies newest-first world matrices. Emit a bounded strip in
// world coordinates, never an accumulated simulation tied to playback speed.
pub fn trail(
    k: Wake,
    matrices: Vec<[f64; 16]>,
    age: f64,
    stern: f64,
) -> Result<Value, &'static str> {
    if matrices.len() > 97
        || matrices.len() < 2
        || !(0.0..=18.0).contains(&age)
        || k.anchor.is_none()
        || !stern.is_finite()
        || !(0.1..=10000.).contains(&k.beam)
    {
        return Err("尾流采样无效");
    }
    let (s, c) = k.heading.to_radians().sin_cos();
    let x = k.x + s * stern;
    let z = k.z + c * stern;
    let step = age / (matrices.len() - 1) as f64;
    let mut out = Vec::new();
    let mut prev: Option<[f64; 2]> = None;
    let mut distance = 0.;
    for (i, m) in matrices.iter().enumerate() {
        let px = m[0] * x + m[8] * z + m[12];
        let pz = m[2] * x + m[10] * z + m[14];
        let beam = k.beam * (m[0] * c - m[8] * s).hypot(m[2] * c - m[10] * s);
        if beam < 1e-6 || !beam.is_finite() || !px.is_finite() || !pz.is_finite() {
            break;
        }
        if let Some([a, b]) = prev {
            let delta = (px - a).hypot(pz - b);
            // Never connect a cut or teleport across open water.
            if delta > beam * 0.4 + step * beam.max(15.) * 1.5 {
                break;
            }
            distance += delta;
        }
        prev = Some([px, pz]);
        if i % 4 == 0 || i + 1 == matrices.len() {
            out.push([px, pz, beam, i as f64 * step]);
        }
    }
    if distance < k.beam * 0.001 {
        out.clear();
    }
    Ok(json!(out))
}

// Intersect 33 transverse stations with hull segments on the water plane.
// Width is signed, so asymmetric hulls need no special casing in the shader.
pub fn waterline(k: Wake, edges: Vec<[f64; 4]>) -> Result<Value, &'static str> {
    if edges.is_empty() || edges.len() > 32768 {
        return Ok(Value::Null);
    }
    let (s, c) = k.heading.to_radians().sin_cos();
    let local = |x: f64, z: f64| [(x - k.x) * c - (z - k.z) * s, (x - k.x) * s + (z - k.z) * c];
    let mut bow = f64::NEG_INFINITY;
    let mut stern = f64::INFINITY;
    let mut segments = Vec::new();
    for [x, z, u, v] in edges {
        let p = local(x, z);
        let q = local(u, v);
        bow = bow.max(p[1]).max(q[1]);
        stern = stern.min(p[1]).min(q[1]);
        segments.push((p, q));
    }
    let length = bow - stern;
    if !(0.5..=1.5).contains(&(length / k.length)) {
        return Ok(Value::Null);
    }
    let mut profile = Vec::new();
    for i in 0..=32 {
        let station = bow - length * (i as f64 / 32.).clamp(0.00001, 0.99999);
        let mut left = f64::INFINITY;
        let mut right = f64::NEG_INFINITY;
        for &(p, q) in &segments {
            if (p[1] > station) == (q[1] > station) {
                continue;
            }
            let x = p[0] + (q[0] - p[0]) * (station - p[1]) / (q[1] - p[1]);
            left = left.min(x);
            right = right.max(x);
        }
        if left > right || left.abs().max(right.abs()) > k.beam {
            return Ok(Value::Null);
        }
        profile.push([left / k.beam, right / k.beam]);
    }
    Ok(json!({"bow":bow,"stern":stern,"profile":profile}))
}
