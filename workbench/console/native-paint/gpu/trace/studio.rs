//! Match the workbench camera, scene-relative lights and floor, in units
//! of the scene bounding radius. Camera coordinates are already Y-up.
use super::*;
use crate::mesh_vectors::{cross, difference, dot, unit, Point};

pub(super) struct Studio {
    pub view: Value,
    pub panorama: Vec<u32>,
    pub uniforms: Vec<[f32; 4]>,
    display: [f32; 3],
    agx: bool,
}

fn vector(v: &Value) -> Result<Point> {
    Ok(serde_json::from_value(v.clone())?)
}
fn param(p: Point, w: f64) -> [f32; 4] {
    [p[0] as f32, p[1] as f32, p[2] as f32, w as f32]
}
fn number(v: &Value, default: f64) -> f64 {
    v.as_f64().unwrap_or(default)
}

pub(super) fn color(value: &Value, default: &str) -> Result<Point> {
    let s = value.as_str().unwrap_or(default);
    if !s.starts_with('#') || s.len() != 7 || !s.is_ascii() {
        return Err("expected #RRGGBB".into());
    }
    let rgb = u32::from_str_radix(&s[1..], 16)?;
    Ok([16, 8, 0].map(|shift| {
        let x = ((rgb >> shift) & 255) as f64 / 255.;
        if x <= 0.04045 {
            x / 12.92
        } else {
            ((x + 0.055) / 1.055).powf(2.4)
        }
    }))
}
fn axes(back: Point, up: Point) -> (Point, Point) {
    let mut right = cross(up, back);
    if dot(right, right) < 1e-14 {
        right = cross([0., 0., 1.], back);
    }
    let right = unit(right);
    (right, unit(cross(back, right)))
}

impl Studio {
    pub fn new(input: &Value, bounds: [Point; 2], width: u32, height: u32) -> Result<Self> {
        let size = difference(bounds[1], bounds[0]);
        let radius = dot(size, size).sqrt() * 0.5;
        let center: Point = std::array::from_fn(|i| (bounds[1][i] + bounds[0][i]) * 0.5);
        let mut view = input["settings"]["camera"].clone();
        if view.is_null() {
            let dist = 1.12 * radius
                / (19. * (width as f64 / height as f64).min(1.))
                    .to_radians()
                    .sin();
            let dir = unit([1., 0.75, 1.]);
            let eye: Point = std::array::from_fn(|i| center[i] + dir[i] * dist);
            view =
                json!({"projection":"perspective","eye":eye,"target":center,"up":[0,1,0],"fov":38});
        }
        let eye = vector(&view["eye"])?;
        let forward = unit(difference(vector(&view["target"])?, eye));
        let (right, up) = axes(forward.map(|v| -v), vector(&view["up"])?);
        if dot(forward, forward) < 0.99 || dot(right, right) < 0.99 {
            return Err("invalid camera".into());
        }
        let ortho = view["projection"] == "orthographic";
        let scale = if ortho {
            number(&view["orthoHeight"], 1.) / (2. * radius)
        } else {
            (number(&view["fov"], 38.) * 0.5).to_radians().tan()
        };
        let lighting = &input["lighting"];
        let ground = &lighting["ground"];
        let mut uniforms = vec![
            param(difference(eye, center).map(|v| v / radius), scale),
            param(forward, if ortho { 1. } else { 0. }),
            param(right, 0.),
            param(up, 0.),
            param(
                color(&lighting["environmentColor"], "#777777")?,
                number(&lighting["environmentStrength"], 1.),
            ),
            param(
                color(&ground["color"], "#747e86")?,
                -size[1] / (2. * radius) - 0.0002,
            ),
            [
                if ground["enabled"] == true && input["settings"]["transparent"] != true {
                    1.
                } else {
                    0.
                },
                0.,
                0.,
                0.,
            ],
        ];
        let optics = &input["optics"];
        if !ortho && optics["enabled"] == true {
            let delta = difference(eye, vector(&view["target"])?);
            let focus = if optics["focusMode"] == "target" {
                dot(delta, delta).sqrt()
            } else {
                number(&optics["focusDistance"], 10.)
            };
            let ratio = number(&optics["ratio"], 1.);
            let f_stop = number(&optics["fStop"], 2.8);
            if focus <= 0. || ratio <= 0. || f_stop <= 0. {
                return Err("invalid lens".into());
            }
            let film = 0.035 * (height as f64 / width as f64).min(1.);
            uniforms[2][3] = (focus / radius) as f32;
            uniforms[3][3] = ratio as f32;
            uniforms[6][1] = (film / (4. * scale * f_stop * radius)) as f32;
            uniforms[6][2] = number(&optics["blades"], 0.) as f32;
            uniforms[6][3] = number(&optics["rotation"], 0.).to_radians() as f32;
        }
        super::sky::append(&mut uniforms);
        let world = &lighting["world"];
        let panorama = super::panorama::prepare(world, center[1], radius)?;
        if !world.is_null() {
            let sun = &world["sun"];
            let power = number(&sun["gain"], 0.) * number(&world["strength"], 1.);
            if power > 0. {
                uniforms.extend([
                    param(vector(&sun["direction"])?, 1.),
                    param(vector(&sun["color"])?, power),
                    [0.; 4],
                    [0.; 4],
                ]);
            }
        }
        let gain = number(&lighting["lightStrength"], 1.);
        let angle = number(&lighting["rotation"], 0.).to_radians().sin_cos();
        let mut light = |p: Point,
                         intensity: f64,
                         w: f64,
                         h: f64,
                         c: Point,
                         kind: &str,
                         spot: [f64; 2]|
         -> Result<()> {
            let [x, y, z] = crate::render_lighting::rotate(p, angle);
            let pos = [x, z, -y];
            let (u, v) = axes(unit(pos), [0., 1., 0.]);
            let power = intensity * gain;
            let (id, power) = match kind {
                "area" => (0., power),
                "sun" => (1., power),
                "point" => (2., power / radius.min(1.).powi(2)),
                "spot" => (3., power / radius.min(1.).powi(2)),
                _ => return Err("unsupported light kind".into()),
            };
            uniforms.extend([
                param(pos, id),
                param(c, power),
                param(u.map(|x| x * w), spot[0]),
                param(v.map(|x| x * h), spot[1]),
            ]);
            Ok(())
        };
        if lighting["preset"] == "custom" {
            let lights = lighting["lights"].as_array().ok_or("missing light list")?;
            if lights.len() > crate::capacity::LIGHTS {
                return Err("too many lights".into());
            }
            for l in lights {
                if l["enabled"] == false || l["intensity"] == 0 {
                    continue;
                }
                let angle = number(&l["spotAngle"], 45.).to_radians() * 0.5;
                light(
                    vector(&l["position"])?,
                    number(&l["intensity"], 1.),
                    number(&l["width"], 1.),
                    number(&l["height"], 1.),
                    color(&l["color"], "#ffffff")?,
                    l["kind"].as_str().unwrap_or("area"),
                    [
                        angle.cos(),
                        (angle * (1. - number(&l["spotBlend"], 0.15))).cos(),
                    ],
                )?;
            }
        } else if world.is_null() {
            let preset =
                crate::render_lighting::profile(lighting["preset"].as_str().unwrap_or("studio"))
                    .or_else(|| crate::render_lighting::profile("studio"))
                    .unwrap();
            for i in 0..3 {
                light(
                    preset.positions[i],
                    preset.intensities[i],
                    preset.sizes[i],
                    preset.sizes[i],
                    [1.; 3],
                    "area",
                    [0.; 2],
                )?;
            }
        }
        let display = if input["display"].is_null() {
            [1.; 3]
        } else {
            serde_json::from_value(input["display"].clone())?
        };
        let agx = match input["appearance"]["viewTransform"]
            .as_str()
            .unwrap_or("AgX")
        {
            "AgX" => true,
            "Standard" => false,
            _ => return Err("该显示变换请使用默认渲染器".into()),
        };
        if !uniforms.iter().flatten().all(|v| v.is_finite()) {
            return Err("invalid studio parameters".into());
        }
        Ok(Self {
            view,
            panorama,
            uniforms,
            display,
            agx,
        })
    }

    pub(super) fn pinhole(&self) -> Option<[f32; 3]> {
        let [x, y, z, _] = self.uniforms[0];
        (self.uniforms[1][3] == 0.).then_some([x, y, z])
    }

    pub(super) fn display_frame(&self, pixels: &[[f32; 4]], samples: u32) -> Result<Vec<[u8; 4]>> {
        let mut rgba = vec![[0; 4]; pixels.len()];
        let incomplete = std::sync::atomic::AtomicBool::new(false);
        crate::pixel_bands::for_each_band(&mut rgba, 32768, |start, band| {
            for (dst, px) in band.iter_mut().zip(&pixels[start..]) {
                if px[3] != samples as f32 || !px.iter().all(|v| v.is_finite()) {
                    incomplete.store(true, Ordering::Relaxed);
                    return;
                }
                *dst = self.display(px);
            }
        });
        if incomplete.load(Ordering::Relaxed) {
            return Err("incomplete sample pass".into());
        }
        Ok(rgba)
    }

    fn display(&self, px: &[f32; 4]) -> [u8; 4] {
        let [r, g, b] = self.tone(px).map(|v| (v * 255.).round() as u8);
        [r, g, b, 255]
    }
    pub(super) fn tone(&self, px: &[f32; 4]) -> [f32; 3] {
        let [exposure, gamma, contrast] = self.display;
        let mut c = std::array::from_fn(|i| px[i] * exposure / px[3]);
        if self.agx {
            c = agx(c)
        }
        c.map(|v| {
            let x = v.clamp(0., 1.);
            let y = if x <= 0.0031308 {
                12.92 * x
            } else {
                1.055 * x.powf(1. / 2.4) - 0.055
            };
            0.5 + (y.powf(gamma) - 0.5) * contrast
        })
    }
}

#[test]
fn bands_preserve_exact_display_values_and_reject_partial_frames() {
    let mut pixels: Vec<_> = (0..100_003)
        .map(|i| [i as f32 * 0.001, (i % 157) as f32 * 0.03, -0.001, 4.])
        .collect();
    for agx in [false, true] {
        let studio = Studio {
            view: Value::Null,
            panorama: vec![0],
            uniforms: Vec::new(),
            display: [1.25, 0.85, 1.12],
            agx,
        };
        let rgba = studio.display_frame(&pixels, 4).unwrap();
        assert!(rgba
            .into_iter()
            .eq(pixels.iter().map(|px| studio.display(px))));
        for index in [0, 49_999, pixels.len() - 1] {
            let saved = pixels[index];
            pixels[index][3] = 3.;
            assert!(studio.display_frame(&pixels, 4).is_err());
            pixels[index] = [f32::NAN, 0., 0., 4.];
            assert!(studio.display_frame(&pixels, 4).is_err());
            pixels[index] = saved;
        }
    }
}

// Same AgX default-look approximation as Three.js (MIT). The two
// pairs of column-major colour transforms are pre-composed below.
fn agx(rgb: [f32; 3]) -> [f32; 3] {
    fn mul(m: [[f32; 3]; 3], v: [f32; 3]) -> [f32; 3] {
        m.map(|r| r[0] * v[0] + r[1] * v[1] + r[2] * v[2])
    }
    let log = mul(INSET, rgb).map(|v| {
        let x = ((v.max(1e-10).log2() + 12.47393) / 16.5).clamp(0., 1.);
        let x2 = x * x;
        let x4 = x2 * x2;
        15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x
            - 0.00232
    });
    let linear = mul(OUTSET, log).map(|x| x.max(0.).powf(2.2));
    mul(TO_RGB, linear)
}
const INSET: [[f32; 3]; 3] = [
    [0.54481208, 0.37379744, 0.08138096],
    [0.14041935, 0.75410778, 0.10539675],
    [0.08881714, 0.17885976, 0.73231543],
];
const OUTSET: [[f32; 3]; 3] = [
    [1.12710058, -0.11060664, -0.01649394],
    [-0.14132976, 1.1578237, -0.01649394],
    [-0.14132976, -0.11060664, 1.25193641],
];
const TO_RGB: [[f32; 3]; 3] = [
    [1.6605, -0.5876, -0.0728],
    [-0.1246, 1.1329, -0.0083],
    [-0.0182, -0.1006, 1.1187],
];
