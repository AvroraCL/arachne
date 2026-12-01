//! Color metadata and final framebuffer output for the built-in renderer.

use crate::render_readback::{self, Region};
use crate::working_display::DEFAULT_EXR;
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Serialize)]
pub(super) struct ExrSpace {
    pub(super) label: &'static str,
    pub(super) primaries: [f64; 8],
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) matrix: Option<[f64; 9]>,
}

const EXR_SPACES: [(&str, ExrSpace); 6] = [
    (
        DEFAULT_EXR,
        ExrSpace {
            label: "线性 sRGB / Rec.709",
            primaries: [0.64, 0.33, 0.30, 0.60, 0.15, 0.06, 0.3127, 0.3290],
            matrix: None,
        },
    ),
    (
        "lin_p3d65_scene",
        ExrSpace {
            label: "线性 P3-D65",
            primaries: [0.68, 0.32, 0.265, 0.69, 0.15, 0.06, 0.3127, 0.3290],
            matrix: Some([
                0.822461963,
                0.177538067,
                0.0,
                0.033194181,
                0.966805816,
                0.0,
                0.017082615,
                0.072397441,
                0.910519898,
            ]),
        },
    ),
    (
        "lin_rec2020_scene",
        ExrSpace {
            label: "线性 Rec.2020",
            primaries: [0.708, 0.292, 0.170, 0.797, 0.131, 0.046, 0.3127, 0.3290],
            matrix: Some([
                0.627403915,
                0.329283059,
                0.043313064,
                0.069097251,
                0.919540346,
                0.011362221,
                0.016391458,
                0.088013351,
                0.895595253,
            ]),
        },
    ),
    (
        "lin_adobergb_scene",
        ExrSpace {
            label: "线性 Adobe RGB",
            primaries: [0.64, 0.33, 0.21, 0.71, 0.15, 0.06, 0.3127, 0.3290],
            matrix: Some([
                0.715125620,
                0.284874409,
                0.0,
                0.0,
                1.0,
                0.0,
                0.0,
                0.041161969,
                0.958838046,
            ]),
        },
    ),
    (
        "lin_ap1_scene",
        ExrSpace {
            label: "ACEScg（AP1）",
            primaries: [0.713, 0.293, 0.165, 0.830, 0.128, 0.044, 0.32168, 0.33767],
            // Adapt scene-linear Rec.709 to the ACES white point.
            matrix: Some([
                0.613097429,
                0.339523166,
                0.047379464,
                0.070193708,
                0.916353881,
                0.013452359,
                0.020615593,
                0.109569795,
                0.869814634,
            ]),
        },
    ),
    (
        "lin_ap0_scene",
        ExrSpace {
            label: "ACES2065-1（AP0）",
            primaries: [
                0.73470, 0.26530, 0.0, 1.0, 0.00010, -0.07700, 0.32168, 0.33767,
            ],
            matrix: Some([
                0.439632982,
                0.382988721,
                0.177378327,
                0.089776434,
                0.813439429,
                0.096784092,
                0.017541170,
                0.111546576,
                0.870912254,
            ]),
        },
    ),
];

pub(super) fn exr_space(id: &str) -> Option<&'static ExrSpace> {
    EXR_SPACES
        .iter()
        .find(|(name, _)| *name == id)
        .map(|(_, spec)| spec)
}

pub(super) fn exr_matrix(id: &str) -> Option<[f64; 9]> {
    exr_space(id).and_then(|spec| spec.matrix)
}

fn exr_catalog() -> Value {
    let spaces: IndexMap<_, _> = EXR_SPACES.iter().map(|(id, spec)| (*id, spec)).collect();
    json!({"defaultSpace": DEFAULT_EXR, "spaces": spaces})
}

fn png_profile(fragment: &str, space: &str) -> Result<String, &'static str> {
    let curve = match space {
        "display-p3" => "sRGBTransferOETF(vec4(c,1.)).rgb",
        "adobe-rgb" => "pow(c,vec3(256./563.))",
        "prophoto-rgb" => "mix(16.*c,pow(c,vec3(1./1.8)),greaterThanEqual(c,vec3(1./512.)))",
        "rec709" => "mix(4.5*c,(pow(c,vec3(.45))-.090087890625)/.909912109375,greaterThanEqual(c,vec3(.018)))",
        "rec709-g24" => "pow(c,vec3(1./2.4))",
        "rec2020" => "mix(4.5*c,(pow(c,vec3(.45))-.09033203125)/.90966796875,greaterThanEqual(c,vec3(.018)))",
        _ => return Err("PNG 输出颜色空间无效"),
    };
    Ok(format!(
        "uniform mat3 arachneOutputMatrix;
        vec4 arachneOutputTexel(vec4 rgba){{
            vec3 c=max(arachneOutputMatrix*rgba.rgb,0.);
            return vec4({curve},rgba.a);
        }}
        #define linearToOutputTexel arachneOutputTexel
        {fragment}"
    ))
}

fn png_quantize(fragment: &str, wide: bool, transparent: bool) -> Result<String, &'static str> {
    const ANCHOR: &str = "#include <premultiplied_alpha_fragment>";
    if !fragment.contains(ANCHOR) {
        return Err("路径追踪输出着色器不兼容");
    }
    let alpha = if transparent { "gl_FragColor.a" } else { "1.0" };
    let scale = if wide { "65535.0" } else { "255.0" };
    let code = if wide {
        "(arachneLowByte ? mod(code,256.0) : floor(code/256.0))"
    } else {
        "code"
    };
    Ok(format!(
        "uniform bool arachneLowByte;\n{}",
        fragment.replacen(
            ANCHOR,
            &format!(
                "gl_FragColor.a = {alpha};
        if (gl_FragColor.a <= 0.0) gl_FragColor.rgb = vec3(0.0);
        vec4 code = floor(clamp(gl_FragColor,0.0,1.0)*{scale}+0.5);
        gl_FragColor = {code} / 255.0;"
            ),
            1
        )
    ))
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub(super) enum Request {
    ExrCatalog,
    ExrStrips {
        frame: [u32; 2],
        region: Option<Region>,
    },
    PngStrips {
        frame: [u32; 2],
        region: Option<Region>,
    },
    PngProfile {
        fragment: String,
        space: String,
    },
    PngQuantize {
        fragment: String,
        wide: bool,
        transparent: bool,
    },
}

impl Request {
    pub(super) fn apply(self) -> Result<Value, &'static str> {
        match self {
            Self::ExrCatalog => Ok(exr_catalog()),
            Self::ExrStrips { frame, region } => Ok(json!(render_readback::exr(frame, region)?)),
            Self::PngStrips { frame, region } => Ok(json!(render_readback::png(frame, region)?)),
            Self::PngProfile { fragment, space } => Ok(json!(png_profile(&fragment, &space)?)),
            Self::PngQuantize {
                fragment,
                wide,
                transparent,
            } => Ok(json!(png_quantize(&fragment, wide, transparent)?)),
        }
    }
}
