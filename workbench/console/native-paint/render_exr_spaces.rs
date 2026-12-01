//! OpenEXR color spaces shared by the renderer and delivery verification.

use serde::Serialize;

pub(crate) const DEFAULT_EXR: &str = "lin_rec709_scene";

#[derive(Serialize)]
pub(crate) struct ExrSpace {
    pub(crate) label: &'static str,
    pub(crate) primaries: [f64; 8],
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) matrix: Option<[f64; 9]>,
}

pub(crate) const EXR_SPACES: [(&str, ExrSpace); 6] = [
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

pub(crate) fn exr_space(id: &str) -> Option<&'static ExrSpace> {
    EXR_SPACES
        .iter()
        .find(|(name, _)| *name == id)
        .map(|(_, spec)| spec)
}
