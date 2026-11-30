//! Compile a saved point adjustment into the exact constants used by the compositor.

use super::{make_curve, Curve, Rgb};
use serde::Deserialize;
use std::collections::BTreeMap;

const HUES: [&str; 6] = ["red", "yellow", "green", "cyan", "blue", "magenta"];
const SELECTIVE_TONES: [&str; 9] = [
    "red", "yellow", "green", "cyan", "blue", "magenta", "white", "black", "neutral",
];

#[derive(Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Spec {
    BrightnessContrast {
        brightness: f64,
        contrast: f64,
    },
    HueSaturation {
        hue: f64,
        saturation: f64,
        lightness: f64,
        range: Option<String>,
        center: Option<f64>,
        width: Option<f64>,
        falloff: Option<f64>,
    },
    SelectiveColor {
        tones: BTreeMap<String, SelectiveTone>,
        method: String,
    },
    GradientMap {
        shadow: String,
        middle: String,
        highlight: String,
        midpoint: f64,
        reverse: bool,
    },
    Invert,
    Posterize {
        steps: f64,
    },
    Curves {
        points: CurvePoints,
    },
    Levels {
        input_black: f64,
        input_white: f64,
        output_black: f64,
        output_white: f64,
        gamma: f64,
        channel: Channel,
    },
    Exposure {
        exposure: f64,
        offset: f64,
        gamma: f64,
    },
    BlackWhite {
        red: f64,
        green: f64,
        blue: f64,
    },
    ColorBalance {
        tones: BTreeMap<String, BalanceTone>,
        preserve: bool,
    },
}

#[derive(Deserialize)]
struct SelectiveTone {
    cyan: f32,
    magenta: f32,
    yellow: f32,
    black: f32,
}

#[derive(Deserialize)]
struct BalanceTone {
    red: f64,
    green: f64,
    blue: f64,
}

#[derive(Deserialize)]
struct CurvePoints {
    rgb: Vec<[f64; 2]>,
    red: Vec<[f64; 2]>,
    green: Vec<[f64; 2]>,
    blue: Vec<[f64; 2]>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Channel {
    Rgb,
    Red,
    Green,
    Blue,
}

pub(super) enum Program {
    Brightness {
        gain: f32,
        offset: f32,
    },
    Hue([f32; 6]),
    Selective {
        tones: Vec<(usize, Rgb)>,
        relative: bool,
    },
    Gradient {
        colors: [[f64; 3]; 3],
        midpoint: f64,
        reverse: bool,
    },
    Invert,
    Posterize(f32),
    Curves([Option<Box<Curve>>; 4]),
    Levels {
        values: [f32; 5],
        channel: Option<usize>,
    },
    Exposure([f32; 3]),
    BlackWhite(Rgb),
    Balance {
        shifts: [Rgb; 3],
        preserve: bool,
    },
}

fn rgb(value: &str) -> Option<[f64; 3]> {
    let value = value.strip_prefix('#')?;
    if value.len() != 6 || !value.bytes().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let byte = |i| f64::from(f32::from(u8::from_str_radix(&value[i..i + 2], 16).unwrap()) / 255.0);
    Some([byte(0), byte(2), byte(4)])
}

impl Program {
    pub(super) fn compile(bytes: &[u8]) -> Option<(Self, bool)> {
        Self::compile_spec(serde_json::from_slice(bytes).ok()?)
    }

    pub(super) fn authored(input: &serde_json::Value) -> Option<(Self, bool)> {
        Self::compile_spec(Spec::deserialize(input).ok()?)
    }

    fn compile_spec(spec: Spec) -> Option<(Self, bool)> {
        Some(match spec {
            Spec::BrightnessContrast {
                brightness,
                contrast,
            } => {
                let c = contrast / 100.0;
                let gain = if c <= 0.0 {
                    1.0 + c
                } else {
                    1.0 / (1.0 - c).max(1.0 / 16.0)
                };
                (
                    Self::Brightness {
                        gain: gain as f32,
                        offset: (brightness / 200.0) as f32,
                    },
                    contrast == 0.0 && brightness == 0.0,
                )
            }
            Spec::HueSaturation {
                hue,
                saturation,
                lightness,
                range,
                center,
                width,
                falloff,
            } => {
                let region = range.as_deref().unwrap_or("all");
                let center = if region == "all" {
                    -1.0
                } else {
                    HUES.iter()
                        .position(|&name| name == region)
                        .map_or_else(|| center.unwrap_or(0.0), |pos| pos as f64 * 60.0)
                };
                (
                    Self::Hue(
                        [
                            hue,
                            saturation / 100.0,
                            lightness / 100.0,
                            center,
                            width.unwrap_or(30.0),
                            falloff.unwrap_or(20.0),
                        ]
                        .map(|v| v as f32),
                    ),
                    hue == 0.0 && saturation == 0.0 && lightness == 0.0,
                )
            }
            Spec::SelectiveColor { tones, method } => {
                let mut channels = Vec::new();
                let mut neutral = true;
                for (index, name) in SELECTIVE_TONES.into_iter().enumerate() {
                    let tone = tones.get(name)?;
                    neutral &= [tone.cyan, tone.magenta, tone.yellow, tone.black]
                        .iter()
                        .all(|&x| x == 0.0);
                    let black = tone.black / 100.0;
                    let shift =
                        [tone.cyan, tone.magenta, tone.yellow].map(|value| value / 100.0 + black);
                    if shift.iter().any(|&x| x != 0.0) {
                        channels.push((index, shift));
                    }
                }
                (
                    Self::Selective {
                        tones: channels,
                        relative: method == "relative",
                    },
                    neutral,
                )
            }
            Spec::GradientMap {
                shadow,
                middle,
                highlight,
                midpoint,
                reverse,
            } => (
                Self::Gradient {
                    colors: [rgb(&shadow)?, rgb(&middle)?, rgb(&highlight)?],
                    midpoint: midpoint / 100.0,
                    reverse,
                },
                false,
            ),
            Spec::Invert => (Self::Invert, false),
            Spec::Posterize { steps } => (Self::Posterize((steps - 1.0) as f32), false),
            Spec::Curves { points } => {
                let mut luts = [None, None, None, None];
                for (lut, knots) in
                    luts.iter_mut()
                        .zip([points.rgb, points.red, points.green, points.blue])
                {
                    if knots.len() < 2
                        || knots.first()?[0] != 0.0
                        || knots.last()?[0] != 255.0
                        || !knots.windows(2).all(|p| p[0][0] < p[1][0])
                    {
                        return None;
                    }
                    if knots.iter().any(|[x, y]| x != y) {
                        let mut table = Box::new([0.0; 4096]);
                        make_curve(&knots, &mut table);
                        *lut = Some(table);
                    }
                }
                let neutral = luts.iter().all(Option::is_none);
                (Self::Curves(luts), neutral)
            }
            Spec::Levels {
                input_black,
                input_white,
                output_black,
                output_white,
                gamma,
                channel,
            } => {
                let neutral = [input_black, input_white, output_black, output_white, gamma]
                    == [0.0, 255.0, 0.0, 255.0, 1.0];
                let low = input_black / 255.0;
                let high = input_white / 255.0;
                let out_low = output_black / 255.0;
                let out_high = output_white / 255.0;
                let channel = match channel {
                    Channel::Rgb => None,
                    Channel::Red => Some(0),
                    Channel::Green => Some(1),
                    Channel::Blue => Some(2),
                };
                (
                    Self::Levels {
                        values: [low, high - low, out_low, out_high - out_low, 1.0 / gamma]
                            .map(|v| v as f32),
                        channel,
                    },
                    neutral,
                )
            }
            Spec::Exposure {
                exposure,
                offset,
                gamma,
            } => (
                Self::Exposure([2.0_f64.powf(exposure), offset, 1.0 / gamma].map(|v| v as f32)),
                exposure == 0.0 && offset == 0.0 && gamma == 1.0,
            ),
            Spec::BlackWhite { red, green, blue } => (
                Self::BlackWhite([red, green, blue].map(|v| (v / 100.0) as f32)),
                false,
            ),
            Spec::ColorBalance { tones, preserve } => {
                let mut shifts = [[0.0; 3]; 3];
                let mut neutral = true;
                for (shift, name) in shifts.iter_mut().zip(["shadows", "midtones", "highlights"]) {
                    let tone = tones.get(name)?;
                    neutral &= tone.red == 0.0 && tone.green == 0.0 && tone.blue == 0.0;
                    *shift = [tone.red, tone.green, tone.blue].map(|v| (v / 200.0) as f32);
                }
                (Self::Balance { shifts, preserve }, neutral)
            }
        })
    }
}
