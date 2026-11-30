//! One catalog for render settings, Blender compositor sockets and EXR validation.

use serde::Serialize;
use std::collections::HashSet;

#[derive(Serialize)]
pub(crate) struct Pass {
    #[serde(skip)]
    pub id: &'static str,
    pub label: &'static str,
    pub layer: &'static str,
    pub channels: &'static str,
    pub enable: Option<&'static str>,
    pub output: &'static str,
    pub kind: &'static str,
}

pub(crate) static AVAILABLE: [Pass; 7] = [
    Pass {
        id: "depth",
        label: "深度",
        layer: "Depth",
        channels: "V",
        enable: Some("use_pass_z"),
        output: "Depth",
        kind: "FLOAT",
    },
    Pass {
        id: "normal",
        label: "法线",
        layer: "Normal",
        channels: "XYZ",
        enable: Some("use_pass_normal"),
        output: "Normal",
        kind: "VECTOR",
    },
    Pass {
        id: "ao",
        label: "环境遮蔽",
        layer: "AO",
        channels: "RGBA",
        enable: Some("use_pass_ambient_occlusion"),
        output: "Ambient Occlusion",
        kind: "RGBA",
    },
    Pass {
        id: "diffuse",
        label: "漫反射颜色",
        layer: "Diffuse",
        channels: "RGBA",
        enable: Some("use_pass_diffuse_color"),
        output: "Diffuse Color",
        kind: "RGBA",
    },
    Pass {
        id: "specular",
        label: "光泽颜色",
        layer: "Specular",
        channels: "RGBA",
        enable: Some("use_pass_glossy_color"),
        output: "Glossy Color",
        kind: "RGBA",
    },
    Pass {
        id: "emission",
        label: "自发光",
        layer: "Emission",
        channels: "RGBA",
        enable: Some("use_pass_emit"),
        output: "Emission",
        kind: "RGBA",
    },
    Pass {
        id: "environment",
        label: "环境光",
        layer: "Environment",
        channels: "RGBA",
        enable: Some("use_pass_environment"),
        output: "Environment",
        kind: "RGBA",
    },
];

pub(crate) static COMBINED: Pass = Pass {
    id: "",
    label: "",
    layer: "Combined",
    channels: "RGBA",
    enable: None,
    output: "Image",
    kind: "RGBA",
};

pub(crate) const BIT_DEPTH: u8 = 32;
pub(crate) const INVALID: &str = "Cycles 渲染通道无效";

pub(crate) fn select<'a>(
    names: impl IntoIterator<Item = &'a str>,
) -> Result<Vec<&'static Pass>, &'static str> {
    let mut visited = HashSet::new();
    names
        .into_iter()
        .map(|name| {
            AVAILABLE
                .iter()
                .find(|pass| name == pass.id && visited.insert(pass.id))
                .ok_or(INVALID)
        })
        .collect()
}

#[cfg(target_arch = "wasm32")]
pub(crate) const BUDGET: usize = 768 * 1024 * 1024;

#[cfg(not(target_arch = "wasm32"))]
pub(crate) const EXR_STEM: &str = "cycles-passes";

#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn file_name() -> String {
    format!("{EXR_STEM}.exr")
}

#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn exr_channels(selected: &[&Pass]) -> Vec<String> {
    std::iter::once(&COMBINED)
        .chain(selected.iter().copied())
        .flat_map(|pass| {
            pass.channels
                .chars()
                .map(|channel| format!("{}.{channel}", pass.layer))
        })
        .collect()
}

#[cfg(all(test, not(target_arch = "wasm32")))]
mod tests {
    use super::*;

    #[test]
    fn multilayer_channels_keep_native_types_and_reject_ambiguous_selections() {
        let passes = select(["normal", "depth"]).unwrap();
        assert_eq!(passes[0].kind, "VECTOR");
        assert_eq!(passes[1].kind, "FLOAT");
        assert_eq!(
            exr_channels(&passes),
            [
                "Combined.R",
                "Combined.G",
                "Combined.B",
                "Combined.A",
                "Normal.X",
                "Normal.Y",
                "Normal.Z",
                "Depth.V",
            ]
        );
        assert!(select(["normal", "normal"]).is_err());
        assert!(select(["Combined"]).is_err());
    }
}
