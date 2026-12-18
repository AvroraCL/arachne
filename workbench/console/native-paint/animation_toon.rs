//! Persist the look alongside animation so preview, undo and export agree.
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Look {
    enabled: bool,
    bands: u8,
    shadow: f32,
    light_angle: f32,
    outline: f32,
    distance_fade: f32,
    face: f32,
    hair: f32,
    eye: f32,
    rim: f32,
    bloom: f32,
    aperture: f32,
    focus: f32,
    fringe: f32,
    head: String,
    materials: BTreeMap<String, Surface>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Role {
    Standard,
    Face,
    Hair,
    Eye,
    Skin,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Surface {
    role: Role,
    width: f32,
}

impl Look {
    pub(super) fn valid(&self) -> bool {
        (2..=6).contains(&self.bands)
            && self.head.len() <= 512
            && self.light_angle.abs() <= 180.
            && (0.0..=10000.).contains(&self.focus)
            && (0.0..=6.).contains(&self.outline)
            && [self.distance_fade, self.face, self.shadow]
                .iter()
                .all(|v| (0.0..=1.).contains(v))
            && [
                self.hair,
                self.eye,
                self.rim,
                self.bloom,
                self.aperture,
                self.fringe,
            ]
            .iter()
            .all(|v| (0.0..=3.).contains(v))
            && self.materials.len() <= 4096
            && self.materials.iter().all(|(name, s)| {
                !name.is_empty() && name.len() <= 512 && (0.0..=8.).contains(&s.width)
            })
    }
}
