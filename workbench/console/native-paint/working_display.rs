//! D50 colorants and browser display conversion for the workbench ICC profiles.

use crate::transfer::working_component;
use std::sync::OnceLock;

type Matrix = [f64; 9];

pub(crate) const IDENTITY: Matrix = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0];
pub(crate) const DEFAULT_EXR: &str = "lin_rec709_scene";

pub(crate) struct Profile {
    pub id: &'static str,
    pub to_srgb: Option<Matrix>,
    pub exr: Option<&'static str>,
}

// D50-adapted profile colorants multiplied by the inverse sRGB colorants.
const GRAY: Matrix = [
    0.2126, 0.7152, 0.0722, 0.2126, 0.7152, 0.0722, 0.2126, 0.7152, 0.0722,
];
const REC2020: Matrix = [
    1.66036035,
    -0.58746738,
    -0.07289297,
    -0.12439522,
    1.13276038,
    -0.00836516,
    -0.01812828,
    -0.10059072,
    1.118719,
];
const REC709: Matrix = [
    0.99991849,
    0.00009716,
    -0.00001566,
    0.00008821,
    0.9999266,
    -0.00001481,
    0.00001097,
    0.00000809,
    0.99998095,
];
const ECI_RGB_V2: Matrix = [
    1.52001043,
    -0.44880075,
    -0.0712575,
    -0.02263178,
    0.98151958,
    0.04112713,
    -0.02651847,
    -0.02972066,
    1.05623803,
];
const DCI_P3: Matrix = [
    1.15743957,
    -0.15484122,
    -0.00259835,
    -0.04140836,
    1.04547255,
    -0.00406419,
    -0.01801717,
    -0.07859357,
    1.09661074,
];
const ACESCG: Matrix = [
    1.70494801,
    -0.62164526,
    -0.08330275,
    -0.13011616,
    1.14067849,
    -0.01056233,
    -0.02396787,
    -0.12897918,
    1.15294705,
];
const ACES2065_1: Matrix = [
    2.52154161,
    -1.13394309,
    -0.38757385,
    -0.27628209,
    1.37253264,
    -0.09627978,
    -0.01533337,
    -0.1529886,
    1.16832546,
];
const DISPLAY_P3: Matrix = [
    1.2248652, -0.2248408, -0.0000244, -0.0419525, 1.041974, -0.0000215, -0.0196194, -0.0786357,
    1.0982551,
];
const ADOBE_RGB: Matrix = [
    1.3982751, -0.3982212, -0.0000539, 0.0001025, 0.9998916, 0.0000059, 0.0000325, -0.0429497,
    1.0429172,
];
const PROPHOTO_RGB: Matrix = [
    2.0342011, -0.7274671, -0.306734, -0.2286419, 1.2316059, -0.002964, -0.0085179, -0.1532819,
    1.1617999,
];

static PROFILES: [Profile; 20] = [
    Profile {
        id: "srgb",
        to_srgb: None,
        exr: Some("lin_rec709_scene"),
    },
    Profile {
        id: "linear",
        to_srgb: None,
        exr: None,
    },
    Profile {
        id: "gray-g22",
        to_srgb: Some(GRAY),
        exr: Some("lin_rec709_scene"),
    },
    Profile {
        id: "gray-linear",
        to_srgb: Some(GRAY),
        exr: Some("lin_rec709_scene"),
    },
    Profile {
        id: "rec709",
        to_srgb: Some(REC709),
        exr: Some("lin_rec709_scene"),
    },
    Profile {
        id: "rec2020",
        to_srgb: Some(REC2020),
        exr: Some("lin_rec2020_scene"),
    },
    Profile {
        id: "rec2020-g24",
        to_srgb: Some(REC2020),
        exr: Some("lin_rec2020_scene"),
    },
    Profile {
        id: "linear-srgb",
        to_srgb: Some(IDENTITY),
        exr: Some("lin_rec709_scene"),
    },
    Profile {
        id: "eci-rgb-v2",
        to_srgb: Some(ECI_RGB_V2),
        exr: None,
    },
    Profile {
        id: "dci-p3",
        to_srgb: Some(DCI_P3),
        exr: None,
    },
    Profile {
        id: "acescg",
        to_srgb: Some(ACESCG),
        exr: Some("lin_ap1_scene"),
    },
    Profile {
        id: "aces2065-1",
        to_srgb: Some(ACES2065_1),
        exr: Some("lin_ap0_scene"),
    },
    Profile {
        id: "display-p3",
        to_srgb: Some(DISPLAY_P3),
        exr: Some("lin_p3d65_scene"),
    },
    Profile {
        id: "adobe-rgb",
        to_srgb: Some(ADOBE_RGB),
        exr: Some("lin_adobergb_scene"),
    },
    Profile {
        id: "prophoto-rgb",
        to_srgb: Some(PROPHOTO_RGB),
        exr: None,
    },
    Profile {
        id: "rec709-g24",
        to_srgb: Some(IDENTITY),
        exr: Some("lin_rec709_scene"),
    },
    Profile {
        id: "linear-prophoto-rgb",
        to_srgb: Some(PROPHOTO_RGB),
        exr: None,
    },
    Profile {
        id: "linear-p3",
        to_srgb: Some(DISPLAY_P3),
        exr: Some("lin_p3d65_scene"),
    },
    Profile {
        id: "linear-rec2020",
        to_srgb: Some(REC2020),
        exr: Some("lin_rec2020_scene"),
    },
    Profile {
        id: "linear-adobe-rgb",
        to_srgb: Some(ADOBE_RGB),
        exr: Some("lin_adobergb_scene"),
    },
];

const SRGB_TO_P3: Matrix = [
    0.822495627,
    0.177482652,
    0.00002172,
    0.03311608,
    0.966864215,
    0.000019705,
    0.01706429,
    0.072398638,
    0.910537071,
];
const SRGB_XYZ: Matrix = [
    0.43603516, 0.38510132, 0.14306641, 0.22244263, 0.71693420, 0.06062317, 0.01390076, 0.09707642,
    0.71392822,
];
const D50: [f64; 3] = [0.96420288, 1.0, 0.82490540];
const DELTA: f64 = 6.0 / 29.0;

pub(crate) fn profiles() -> &'static [Profile] {
    &PROFILES
}

pub(crate) fn profile(space: &str) -> &Profile {
    PROFILES
        .iter()
        .find(|profile| profile.id == space)
        .unwrap_or(&PROFILES[0])
}

impl Profile {
    pub(crate) fn wide(&self) -> bool {
        self.to_srgb.is_some()
            && !matches!(
                self.id,
                "gray-g22" | "gray-linear" | "rec709" | "rec709-g24" | "linear-srgb"
            )
    }

    pub(crate) fn srgb_to_working(&self) -> Matrix {
        self.to_srgb.map_or(IDENTITY, inverse)
    }

    fn component_space(&self) -> &str {
        // Raw data uses the identity brush table. The legacy swatch and Lab
        // controls interpret a raw document swatch like an sRGB swatch.
        if self.id == "linear" {
            "srgb"
        } else {
            self.id
        }
    }

    pub(crate) fn component(&self, value: f64, encode: bool) -> f64 {
        let name = self.component_space();
        if encode {
            working_component::<true>(name)(value)
        } else {
            working_component::<false>(name)(value)
        }
    }

    pub(crate) fn hex_to_lab(&self, hex: &str) -> Option<[f64; 3]> {
        let rgb = hex_bytes(hex)?.map(|value| self.component(f64::from(value) / 255.0, false));
        let rgb = transform(&self.to_srgb.unwrap_or(IDENTITY), rgb);
        let xyz = transform(&SRGB_XYZ, rgb);
        let [x, y, z] = std::array::from_fn(|index| {
            let t = xyz[index] / D50[index];
            if t > DELTA.powi(3) {
                t.cbrt()
            } else {
                t / (3.0 * DELTA.powi(2)) + 4.0 / 29.0
            }
        });
        Some([116.0 * y - 16.0, 500.0 * (x - y), 200.0 * (y - z)])
    }

    pub(crate) fn lab_to_rgb(&self, [l, a, b]: [f64; 3]) -> ([u8; 3], bool) {
        let y = (l + 16.0) / 116.0;
        let relative = [y + a / 500.0, y, y - b / 200.0];
        let xyz = std::array::from_fn(|index| {
            let value = relative[index];
            D50[index]
                * if value > DELTA {
                    value.powi(3)
                } else {
                    3.0 * DELTA.powi(2) * (value - 4.0 / 29.0)
                }
        });
        let rgb = transform(&inverse(SRGB_XYZ), xyz);
        let linear = transform(&self.srgb_to_working(), rgb);
        let clipped = outside(&linear);
        let bytes =
            linear.map(|value| (255.0 * self.component(value.clamp(0.0, 1.0), true)).round() as u8);
        (bytes, clipped)
    }
}

pub(crate) fn hex_bytes(hex: &str) -> Option<[u8; 3]> {
    let hex = hex
        .strip_prefix('#')
        .filter(|hex| hex.len() == 6 && hex.is_ascii())?;
    let [Some(r), Some(g), Some(b)] =
        [0, 2, 4].map(|index| u8::from_str_radix(&hex[index..index + 2], 16).ok())
    else {
        return None;
    };
    Some([r, g, b])
}

fn inverse([a, b, c, d, e, f, g, h, i]: Matrix) -> Matrix {
    let adj = [
        e * i - f * h,
        c * h - b * i,
        b * f - c * e,
        f * g - d * i,
        a * i - c * g,
        c * d - a * f,
        d * h - e * g,
        b * g - a * h,
        a * e - b * d,
    ];
    let det = a * adj[0] + b * adj[3] + c * adj[6];
    adj.map(|value| value / det)
}

fn transform(matrix: &Matrix, [r, g, b]: [f64; 3]) -> [f64; 3] {
    [
        matrix[0] * r + matrix[1] * g + matrix[2] * b,
        matrix[3] * r + matrix[4] * g + matrix[5] * b,
        matrix[6] * r + matrix[7] * g + matrix[8] * b,
    ]
}

fn outside(rgb: &[f64; 3]) -> bool {
    // Ignore rounding error from the ICC profiles' signed 16.16 matrix tags.
    rgb.iter().any(|value| !(-0.0002..=1.0002).contains(value))
}

struct DisplayTransform {
    proof: Matrix,
    p3: Matrix,
    linear: [f64; 256],
}

static DISPLAY: [OnceLock<DisplayTransform>; PROFILES.len()] =
    [const { OnceLock::new() }; PROFILES.len()];
static SRGB_BYTES: OnceLock<[u8; 65536]> = OnceLock::new();

fn display_byte(value: f64, encoded: &[u8; 65536]) -> u8 {
    let scaled = value * 65535.0;
    let index = scaled as usize;
    // A saturating conversion followed by rounding matches the original display kernel.
    let rounded = index + ((scaled - index as f64) >= 0.5) as usize;
    encoded[rounded.min(65535)]
}

pub(crate) fn display_required(id: usize, p3: bool, gamut: bool) -> bool {
    PROFILES.get(id).is_some_and(|profile| {
        profile.to_srgb.is_some() && !(p3 && profile.id == "display-p3" && !gamut)
    })
}

pub(crate) fn display_rgba(id: usize, p3: bool, gamut: bool, pixels: &mut [u8]) {
    if !display_required(id, p3, gamut) {
        return;
    }
    let transform_space = DISPLAY[id].get_or_init(|| {
        let profile = &PROFILES[id];
        let proof = profile.to_srgb.unwrap_or(IDENTITY);
        let p3 = std::array::from_fn(|at| {
            let row = at / 3 * 3;
            let column = at % 3;
            SRGB_TO_P3[row] * proof[column]
                + SRGB_TO_P3[row + 1] * proof[column + 3]
                + SRGB_TO_P3[row + 2] * proof[column + 6]
        });
        let decode = working_component::<false>(profile.id);
        let linear = std::array::from_fn(|index| decode(index as f64 / 255.0));
        DisplayTransform { proof, p3, linear }
    });
    let encoded = SRGB_BYTES.get_or_init(|| {
        let encode = working_component::<true>("srgb");
        std::array::from_fn(|i| (255.0 * encode(i as f64 / 65535.0)).round() as u8)
    });
    let matrix = if p3 {
        &transform_space.p3
    } else {
        &transform_space.proof
    };
    let warning = if p3 { [243, 177, 80] } else { [255, 173, 54] };
    let linear = &transform_space.linear;
    for pixel in pixels.as_chunks_mut::<4>().0 {
        let [r, g, b, alpha] = *pixel;
        let rgb = [linear[r as usize], linear[g as usize], linear[b as usize]];
        let converted = transform(matrix, rgb);
        let [red, green, blue] = if gamut
            && alpha != 0
            && outside(&if p3 {
                transform(&transform_space.proof, rgb)
            } else {
                converted
            }) {
            warning
        } else {
            converted.map(|value| display_byte(value, encoded))
        };
        *pixel = [red, green, blue, alpha];
    }
}

pub(crate) const TABLE_BYTES: usize = 4 * 256 + 65536;

pub(crate) fn write_transfer_table(profile: &Profile, bytes: &mut [u8; TABLE_BYTES]) {
    let (linear, encoded) = bytes.split_at_mut(4 * 256);
    let decode = working_component::<false>(profile.id);
    for (index, dst) in linear.chunks_exact_mut(4).enumerate() {
        dst.copy_from_slice(&(decode(index as f64 / 255.0) as f32).to_le_bytes());
    }
    let encode = working_component::<true>(profile.id);
    for (index, dst) in encoded.iter_mut().enumerate() {
        // Preserve Uint8ClampedArray rounding for existing brush and move tiles.
        *dst = (255.0 * encode(index as f64 / 65535.0)).round_ties_even() as u8;
    }
}
