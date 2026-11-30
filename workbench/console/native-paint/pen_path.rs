//! Saved drawing paths and the geometry accepted by the selection rasterizer.
use serde::Deserialize;

type Point = [f64; 2];
pub(crate) const MAX_PATH_ANCHORS: usize = 256;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PenPath {
    pub(crate) closed: bool,
    pub(crate) anchors: Vec<Anchor>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Anchor {
    pub(crate) point: Point,
    #[serde(default)]
    pub(crate) incoming: Point,
    #[serde(default)]
    pub(crate) outgoing: Point,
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
                        .all(|v| v.abs() <= 2.0)
            })
    }
}
