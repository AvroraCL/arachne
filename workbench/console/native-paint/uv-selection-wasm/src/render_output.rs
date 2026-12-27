//! Color metadata and final framebuffer output for the built-in renderer.

pub(super) use crate::render_exr_spaces::exr_space;
use crate::render_exr_spaces::{DEFAULT_EXR, EXR_SPACES};
use crate::render_readback::{self, Region};
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::{json, Value};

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
    // The display quad interpolates four texels for a scaled viewport. PNG
    // export is 1:1. Interpolating here can round differently at crop edges
    // and bleeds neighbouring pixels into otherwise exact high-bit exports.
    const FETCH: &str = "vec2 size = vec2( textureSize( map, 0 ) );";
    const OPACITY: &str = "gl_FragColor.a *= opacity;";
    const ANCHOR: &str = "#include <premultiplied_alpha_fragment>";
    const ERROR: &str = "路径追踪输出着色器不兼容";
    let (head, body) = fragment.split_once(FETCH).ok_or(ERROR)?;
    let (_, tail) = body.split_once(OPACITY).ok_or(ERROR)?;
    if !tail.contains(ANCHOR) || !head.contains("clampedTexelFatch(") {
        return Err(ERROR);
    }
    let fragment = format!("{head}gl_FragColor = clampedTexelFatch( map, ivec2( gl_FragCoord.xy ), 0 );\n{OPACITY}{tail}");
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
    TraceWindow {
        frame: [u32; 2],
        region: Option<Region>,
        oidn: bool,
    },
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
            Self::TraceWindow {
                frame,
                region,
                oidn,
            } => Ok(json!(render_readback::trace_window(frame, region, oidn)?)),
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
