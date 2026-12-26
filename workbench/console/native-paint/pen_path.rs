//! Saved drawing paths and the geometry accepted by the selection rasterizer.
use serde::{Deserialize, Deserializer, Serialize};

type Point = [f64; 2];
pub(crate) const MAX_PATH_ANCHORS: usize = 256;

#[derive(Clone, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PenPath {
    pub(crate) closed: bool,
    pub(crate) anchors: Vec<Anchor>,
}

#[derive(Clone, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Anchor {
    pub(crate) point: Point,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "handle"
    )]
    pub(crate) incoming: Option<Point>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "handle"
    )]
    pub(crate) outgoing: Option<Point>,
}

fn handle<'de, D: Deserializer<'de>>(value: D) -> Result<Option<Point>, D::Error> {
    Point::deserialize(value).map(Some)
}

impl Anchor {
    pub(crate) fn controls(&self) -> [Point; 3] {
        [
            self.point,
            self.incoming.unwrap_or_default(),
            self.outgoing.unwrap_or_default(),
        ]
    }
}

impl PenPath {
    pub(crate) fn valid(&self) -> bool {
        let minimum = if self.closed { 2 } else { 1 };
        (minimum..=MAX_PATH_ANCHORS).contains(&self.anchors.len())
            && self.anchors.iter().all(|anchor| {
                anchor.point.into_iter().all(|v| (0.0..=1.0).contains(&v))
                    && anchor
                        .incoming
                        .into_iter()
                        .chain(anchor.outgoing)
                        .flatten()
                        .all(|v| v.abs() <= 2.0)
            })
    }
}

/// Additional closed subpaths are interpreted together with the main contour
/// using the even-odd fill rule. Bound the aggregate work, not just each ring.
pub(crate) fn valid_contours(paths: &[PenPath]) -> bool {
    paths.len() <= 64
        && paths.iter().map(|p| p.anchors.len()).sum::<usize>() <= 2048
        && paths.iter().all(|p| p.closed && p.valid())
}
