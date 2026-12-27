//! Editing metadata travels separately from the appearance copy. A collapsed
//! composite has no source layer protections. Native images have no paintable
//! alpha, so do not map a transparency-only lock to a full edit lock.
use super::{Result, BLEND_NS};
use ag_psd::psd::{LayerColor, ProtectedInfo};
use serde::{Deserialize, Serialize};
use std::fmt::Write;

#[derive(Default, Debug, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Editing {
    pub locked: bool,
    pub position_locked: bool,
    pub color_tag: Option<String>,
    #[serde(skip)]
    pub alpha_locked: bool,
}

const COLORS: &[(&str, LayerColor)] = &[
    ("red", LayerColor::Red),
    ("orange", LayerColor::Orange),
    ("yellow", LayerColor::Yellow),
    ("green", LayerColor::Green),
    ("blue", LayerColor::Blue),
    ("purple", LayerColor::Violet),
    ("gray", LayerColor::Gray),
];

fn tag(value: Option<&str>) -> Option<String> {
    COLORS
        .iter()
        .find(|(s, _)| Some(*s) == value)
        .map(|(s, _)| String::from(*s))
}

fn flag(value: Option<&str>) -> Result<bool> {
    match value.map(str::trim) {
        Some("true" | "1") => Ok(true),
        None | Some("false" | "0") => Ok(false),
        _ => Err("OpenRaster 图层锁定属性无效".into()),
    }
}

impl Editing {
    pub fn source(layer: &serde_json::Value) -> Self {
        Self {
            locked: layer["locked"] == true,
            position_locked: layer["positionLocked"] == true,
            color_tag: tag(layer["colorTag"].as_str()),
            alpha_locked: layer["alphaLocked"] == true,
        }
    }

    pub fn ora(node: roxmltree::Node<'_, '_>) -> Result<Self> {
        Ok(Self {
            locked: flag(node.attribute("edit-locked"))?,
            position_locked: flag(node.attribute((BLEND_NS, "position-locked")))?,
            color_tag: tag(node.attribute((BLEND_NS, "color-tag"))),
            ..Default::default()
        })
    }

    pub fn write_ora(&self, xml: &mut String) -> Result<()> {
        if self.locked {
            xml.push_str(r#" edit-locked="true""#);
        }
        if self.position_locked {
            xml.push_str(r#" ara:position-locked="true""#);
        }
        if let Some(color) = tag(self.color_tag.as_deref()) {
            write!(xml, r#" ara:color-tag="{color}""#)?;
        }
        Ok(())
    }

    pub fn psd(source: &ag_psd::psd::Layer, separate_position: bool) -> (Self, bool) {
        let info = &source.additional_info;
        let protect = info.protected_info.as_ref();
        let composite = protect.and_then(|p| p.composite) == Some(true);
        let position = protect.and_then(|p| p.position) == Some(true);
        let alpha = protect.and_then(|p| p.transparency) == Some(true)
            || source.transparency_protected == Some(true);
        let locked = composite && position && alpha;
        let color_tag = COLORS
            .iter()
            .find(|(_, color)| Some(*color) == info.layer_color)
            .map(|(name, _)| String::from(*name));
        (
            Self {
                locked,
                position_locked: position && (!locked || separate_position),
                color_tag,
                ..Default::default()
            },
            !locked && (alpha || composite),
        )
    }

    pub fn protection(&self) -> Option<ProtectedInfo> {
        (self.locked || self.position_locked || self.alpha_locked).then_some(ProtectedInfo {
            transparency: Some(self.locked || self.alpha_locked),
            composite: Some(self.locked),
            position: Some(self.locked || self.position_locked),
            artboards: None,
        })
    }

    pub fn label(&self) -> Option<LayerColor> {
        COLORS
            .iter()
            .find(|(s, _)| Some(*s) == self.color_tag.as_deref())
            .map(|(_, color)| *color)
    }
}
