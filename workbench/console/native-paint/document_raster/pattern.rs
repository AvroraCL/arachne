//! Live drawing effects. Coordinates use the global editing grid so a regional
//! preview and a full export sample the same phase and the same neighbours.
use super::{
    color_bytes, DrawingMask, Pixel, Result, Value, WorkingTransfer, EDITING_SIDE, NORMAL,
};
use crate::composite::{luminance, select_blend, straight};

pub(super) fn nonlocal(spec: &Value) -> bool {
    matches!(spec["type"].as_str(), Some("motionBlur" | "linearArray"))
}

pub(super) enum Filter {
    Screen {
        axis: [f64; 2],
        shape: Shape,
        ink: [f32; 3],
        paper: [f32; 3],
        aa: f32,
    },
    Repeat {
        step: [isize; 2],
        count: usize,
    },
    Blur {
        direction: [isize; 2],
        radius: usize,
    },
}

pub(super) enum Shape {
    Dot,
    Line,
    Diamond,
}

impl Filter {
    pub(super) fn parse(
        spec: &Value,
        resolution: usize,
        transfer: WorkingTransfer,
    ) -> Result<Option<Self>> {
        let scale = resolution as f64 / EDITING_SIDE as f64;
        let distance = |v: f64| (v * scale).round() as isize;
        let number = |key: &str, min: f64, max: f64| {
            spec[key]
                .as_f64()
                .filter(|x| (min..=max).contains(x) && x.fract() == 0.0)
                .ok_or("滤镜参数无效")
        };
        let effect = match spec["type"].as_str() {
            Some("halftone") => {
                let color = |name: &str| -> Result<_> {
                    let bytes = color_bytes(spec[name].as_str().ok_or("印刷网点颜色无效")?)?;
                    Ok(transfer.decode(bytes.map(|c| c as f32 / 255.0)))
                };
                let period = number("period", 2., 256.)? * scale;
                let (s, c) = number("angle", -180., 180.)?.to_radians().sin_cos();
                let shape = match spec["pattern"].as_str() {
                    Some("circle") => Shape::Dot,
                    Some("line") => Shape::Line,
                    Some("diamond") => Shape::Diamond,
                    _ => return Err("网点形状无效".into()),
                };
                Self::Screen {
                    axis: [c / period, s / period],
                    shape,
                    ink: color("ink")?,
                    paper: color("paper")?,
                    aa: (period * 0.5) as f32,
                }
            }
            Some("linearArray") => Self::Repeat {
                step: [
                    distance(number("offsetX", -4096., 4096.)?),
                    distance(number("offsetY", -4096., 4096.)?),
                ],
                count: number("count", 1., 64.)? as usize,
            },
            Some("motionBlur") => Self::Blur {
                direction: match spec["direction"].as_str() {
                    Some("horizontal") => [1, 0],
                    Some("vertical") => [0, 1],
                    Some("descending") => [1, 1],
                    Some("ascending") => [-1, 1],
                    _ => return Err("动感模糊方向无效".into()),
                },
                radius: distance(number("radius", 0., 256.)?) as usize,
            },
            _ => return Ok(None),
        };
        Ok(Some(effect))
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn apply(
        &self,
        target: &mut [Pixel],
        [side, resolution, left, bottom]: [usize; 4],
        transfer: WorkingTransfer,
        mask: Option<&DrawingMask>,
        opacity: f32,
        mode: u8,
        clipped: bool,
    ) {
        let blend = select_blend(mode);
        let write = |id: usize, back: &mut Pixel, mut value: Pixel| {
            // SAFETY: mask reads use indices from the same canvas, within with_layer_mask.
            let weight = mask.map_or(opacity, |mask| opacity * unsafe { mask.weight(id) });
            if weight <= 0.0 {
                return;
            }
            if clipped || mode != NORMAL {
                let base = straight(back);
                let mut color = if value[3] > 0.0 {
                    straight(&value)
                } else {
                    base
                };
                if mode != NORMAL {
                    let mixed = blend(base, color);
                    for (c, b) in color.iter_mut().zip(mixed) {
                        *c += back[3] * (b - *c);
                    }
                }
                let a = if clipped { back[3] } else { value[3] };
                value = [color[0] * a, color[1] * a, color[2] * a, a];
            }
            for (c, v) in back.iter_mut().zip(value) {
                *c += (v - *c) * weight;
            }
        };
        match *self {
            Self::Screen {
                axis: [c, s],
                ref shape,
                ink,
                paper,
                aa,
            } => {
                let top = resolution - side - bottom;
                for (id, pixel) in target.iter_mut().enumerate() {
                    let a = pixel[3];
                    if a <= 0.0 {
                        continue;
                    }
                    let rgb = straight(pixel);
                    let tone = luminance(if transfer.active {
                        transfer.encode(rgb)
                    } else {
                        rgb
                    })
                    .clamp(0., 1.);
                    let x = (left + id % side) as f64 + 0.5;
                    let y = (top + id / side) as f64 + 0.5;
                    let dist = |t: f64| (t - t.round()).abs() as f32;
                    let u = dist(x * c + y * s);
                    let v = dist(y * c - x * s);
                    // Rank by covered area, continuously through the midtones.
                    // A circle crossing a cell edge loses four circular caps.
                    let rank = match shape {
                        Shape::Dot => {
                            let r2 = u * u + v * v;
                            let area = std::f32::consts::PI * r2;
                            if r2 <= 0.25 {
                                area
                            } else {
                                let chord = (r2 - 0.25).sqrt();
                                area - 4. * (r2 * (2. * chord).atan() - 0.5 * chord)
                            }
                        }
                        Shape::Line => 2. * v,
                        Shape::Diamond => {
                            if u + v < 0.5 {
                                2. * (u + v).powi(2)
                            } else {
                                1. - 2. * (1. - u - v).powi(2)
                            }
                        }
                    };
                    let coverage = if tone >= 1. - f32::EPSILON || tone == 0. || aa < 1. {
                        1. - tone
                    } else {
                        (0.5 + (1. - tone - rank) * aa).clamp(0., 1.)
                    };
                    let mut value = [a; 4];
                    for i in 0..3 {
                        value[i] = a * (paper[i] + (ink[i] - paper[i]) * coverage);
                    }
                    write(id, pixel, value);
                }
            }
            Self::Repeat {
                step: [dx, dy],
                count,
            } => {
                if count <= 1 || (dx == 0 && dy == 0) {
                    return;
                }
                // Traverse against the offset. Every source is untouched,
                // including when multiple translucent copies overlap.
                let stride = side as isize;
                for i in 0..target.len() {
                    let id = if dy > 0 || (dy == 0 && dx > 0) {
                        target.len() - 1 - i
                    } else {
                        i
                    };
                    let mut value = target[id];
                    let (mut x, mut y) = ((id % side) as isize, (id / side) as isize);
                    for _ in 1..count {
                        if value[3] >= 1.0 {
                            break;
                        }
                        x -= dx;
                        y -= dy;
                        if x < 0 || y < 0 || x >= stride || y >= stride {
                            break;
                        }
                        let source = target[(y * stride + x) as usize];
                        let clear = 1. - value[3];
                        for (c, s) in value.iter_mut().zip(source) {
                            *c += clear * s;
                        }
                    }
                    if value != target[id] {
                        write(id, &mut target[id], value);
                    }
                }
            }
            Self::Blur {
                direction: [dx, dy],
                radius,
            } => {
                if radius == 0 {
                    return;
                }
                // Prefix sums along parallel scan lines. Memory is linear
                // in the canvas edge, runtime independent of blur radius.
                let mut sums = vec![[0f64; 4]; side + 1];
                let stride = dy * side as isize + dx;
                let mut line = |start: usize, len: usize| {
                    let index = |i: usize| (start as isize + i as isize * stride) as usize;
                    for i in 0..len {
                        let sample = target[index(i)];
                        sums[i + 1] = std::array::from_fn(|k| sums[i][k] + sample[k] as f64);
                    }
                    for i in 0..len {
                        let lo = sums[i.saturating_sub(radius)];
                        let hi = sums[(i + radius + 1).min(len)];
                        let value = std::array::from_fn(|k| {
                            ((hi[k] - lo[k]) / (2 * radius + 1) as f64) as f32
                        });
                        let id = index(i);
                        write(id, &mut target[id], value);
                    }
                };
                for i in 0..side {
                    if dy == 0 {
                        line(i * side, side);
                    } else if dx == 0 {
                        line(i, side);
                    } else {
                        let x = if dx > 0 { 0 } else { side - 1 };
                        line(x + i * side, side - i);
                        if i > 0 {
                            line(if dx > 0 { i } else { side - 1 - i }, side - i);
                        }
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn render(spec: &Value, pixels: &mut [Pixel], grid: [usize; 4], opacity: f32, clip: bool) {
        let transfer = WorkingTransfer::new("linear");
        Filter::parse(spec, grid[1], transfer)
            .unwrap()
            .unwrap()
            .apply(pixels, grid, transfer, None, opacity, NORMAL, clip);
    }
    #[test]
    fn screen_uses_document_phase_and_keeps_ink_paper_and_transparency() {
        for shape in ["line", "circle", "diamond"] {
            let spec = json!({"type":"halftone","pattern":shape,"period":6,"angle":37,"ink":"#ff0000","paper":"#0000ff"});
            let mut full = vec![[0.25, 0.25, 0.25, 0.5]; 256];
            full[0] = [0., 0., 0., 1.];
            full[1] = [1.; 4];
            full[2] = [0.; 4];
            let mut small = vec![[0.25, 0.25, 0.25, 0.5]; 64];
            render(&spec, &mut full, [16, 4096, 100, 200], 1., false);
            render(&spec, &mut small, [8, 4096, 103, 203], 1., false);
            assert_eq!(full[0], [1., 0., 0., 1.]);
            assert!(full[1][2] > 0.999 && full[1][0] < 1e-5);
            assert_eq!(full[2], [0.; 4]);
            assert!(small.iter().any(|p| p[0] < 0.15));
            assert!(small.iter().any(|p| p[0] > 0.35));
            for (i, px) in small.iter().enumerate() {
                assert_eq!(px, &full[(5 + i / 8) * 16 + 3 + i % 8]);
                assert_eq!(px[3], 0.5);
            }
        }
    }

    #[test]
    fn array_is_finite_in_both_directions_and_respects_density() {
        for (dx, dy) in [(1, 0), (-1, 0), (0, -1), (-1, 1), (1, -1)] {
            let spec = json!({"type":"linearArray","offsetX":dx,"offsetY":dy,"count":3});
            let mut px = [[0.; 4]; 169];
            px[84] = [1.; 4];
            render(&spec, &mut px, [13, 8192, 0, 0], 0.5, false);
            assert_eq!(px.iter().filter(|p| p[3] > 0.).count(), 3);
            for n in 1..=2 {
                assert_eq!(px[(84 + 2 * n * (dx + 13 * dy)) as usize], [0.5; 4]);
            }
            assert_eq!(crate::filter_footprint::filter_margin(&spec, 2), Some(2));
        }
    }

    #[test]
    fn array_preserves_original_over_translucent_repeats() {
        let spec = json!({"type":"linearArray","offsetX":1,"offsetY":0,"count":2});
        let mut px = [[0.; 4]; 9];
        px[0] = [0.5, 0., 0., 0.5];
        px[1] = [0., 0.5, 0., 0.5];
        render(&spec, &mut px, [3, 4096, 0, 0], 1., false);
        assert_eq!(px[1], [0.25, 0.5, 0., 0.75]);
        assert_eq!(px[2], [0., 0.5, 0., 0.5]);
        assert_eq!(px[3], [0.; 4]);
    }

    #[test]
    fn directional_prefix_matches_impulse_and_clipping() {
        for (name, step) in [
            ("horizontal", 1),
            ("vertical", 7),
            ("ascending", 6),
            ("descending", 8),
        ] {
            let spec = json!({"type":"motionBlur","radius":2,"direction":name});
            let mut pixels = [[0.; 4]; 49];
            pixels[24] = [1.; 4];
            let mut clipped = pixels;
            render(&spec, &mut pixels, [7, 4096, 0, 0], 1., false);
            render(&spec, &mut clipped, [7, 4096, 0, 0], 1., true);
            for (i, p) in pixels.iter().enumerate() {
                let expected = if (-2..=2).any(|n| 24 + n * step == i as i32) {
                    0.2
                } else {
                    0.
                };
                assert!((p[3] - expected).abs() < 1e-6);
                assert_eq!(clipped[i][3], if i == 24 { 1. } else { 0. });
            }
        }
    }
}
