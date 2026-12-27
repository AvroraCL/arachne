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

/// Closed fill contours still have the stricter polygon budget. A wire drawing
/// can also have independent open strokes. Limit its line and curve counts
/// separately: adding many short straight edges must not admit as many cubic
/// subdivisions. The caller validates the primary path itself.
pub(crate) fn valid_shape_contours(main: &PenPath, paths: &[PenPath], filled: bool) -> bool {
    if paths.is_empty() || (main.closed && valid_contours(paths)) {
        return true;
    }
    if filled || paths.len() >= 1024 {
        return false;
    }
    let mut anchors = 0;
    let mut curved = 0;
    std::iter::once(main).chain(paths).all(|path| {
        anchors += path.anchors.len();
        if anchors > 16_384 || path.anchors.len() < 2 || !path.valid() {
            return false;
        }
        curved += path
            .anchors
            .iter()
            .filter(|a| a.incoming.is_some() || a.outgoing.is_some())
            .count();
        curved <= 2048
    })
}

#[cfg(test)]
mod wire_tests {
    use super::*;

    fn line(closed: bool) -> PenPath {
        PenPath {
            closed,
            anchors: [[0., 0.], [1., 0.], [1., 1.]]
                .map(|point| Anchor {
                    point,
                    incoming: None,
                    outgoing: None,
                })
                .to_vec(),
        }
    }

    #[test]
    fn strokes_allow_open_subpaths_without_relaxing_fills_or_boolean_rings() {
        for main in [line(true), line(false)] {
            let strokes = [line(true), line(false)];
            assert!(valid_shape_contours(&main, &strokes, false));
            assert!(!valid_shape_contours(&main, &strokes, true));
            assert!(!valid_contours(&strokes));
        }
        assert!(!valid_shape_contours(&line(false), &[line(true)], true));
        assert!(valid_shape_contours(&line(true), &[line(true)], true));
    }

    #[test]
    fn stroke_anchor_curve_and_contour_limits_are_independent() {
        let mut stroke = line(false);
        assert!(valid_shape_contours(
            &stroke,
            &vec![stroke.clone(); 1023],
            false
        ));
        assert!(!valid_shape_contours(
            &stroke,
            &vec![stroke.clone(); 1024],
            false
        ));
        stroke.anchors.resize(256, stroke.anchors[0].clone());
        assert!(valid_shape_contours(
            &stroke,
            &vec![stroke.clone(); 63],
            false
        ));
        assert!(!valid_shape_contours(
            &stroke,
            &vec![stroke.clone(); 64],
            false
        ));
        for anchor in &mut stroke.anchors {
            anchor.incoming = Some([0.1, 0.]);
        }
        assert!(!valid_shape_contours(
            &stroke,
            &vec![stroke.clone(); 8],
            false
        ));
        stroke.anchors.truncate(1);
        assert!(!valid_shape_contours(&line(true), &[stroke], false));
    }
}
