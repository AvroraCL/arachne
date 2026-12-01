//! Expand each edge by the offset and three-sigma extent of a text shadow.

pub(crate) fn shadow_outsets(blur: f64, offset: f64) -> [f64; 2] {
    let radius = blur * 3.0;
    [(radius - offset).max(0.0), (radius + offset).max(0.0)]
}
