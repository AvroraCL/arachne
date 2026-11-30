//! Monotone cubic geometry shared by drawn curves and raster adjustments.

pub(crate) fn curve_spans(points: &[[f64; 2]]) -> Vec<f64> {
    points
        .windows(2)
        .map(|part| part[1][0] - part[0][0])
        .collect()
}

pub(crate) fn curve_tangents(points: &[[f64; 2]], spans: &[f64]) -> Vec<f64> {
    let slopes: Vec<_> = points
        .windows(2)
        .zip(spans)
        .map(|(part, span)| (part[1][1] - part[0][1]) / span)
        .collect();
    let count = points.len();
    let mut tangents = vec![0.0; count];
    tangents[0] = slopes[0];
    tangents[count - 1] = slopes[count - 2];
    for i in 1..count - 1 {
        if slopes[i - 1] * slopes[i] > 0.0 {
            let a = 2.0 * spans[i] + spans[i - 1];
            let b = spans[i] + 2.0 * spans[i - 1];
            tangents[i] = (a + b) / (a / slopes[i - 1] + b / slopes[i]);
        }
    }
    tangents
}

#[cfg(target_arch = "wasm32")]
pub(crate) fn curve_handles(points: &[[f64; 2]], handles: &mut [[f64; 4]]) {
    let spans = curve_spans(points);
    let tangents = curve_tangents(points, &spans);
    for (index, segment) in points.windows(2).enumerate() {
        let [[x, y], [next_x, next_y]] = [segment[0], segment[1]];
        let span = spans[index] / 3.0;
        handles[index] = [
            x + span,
            255.0 - y - span * tangents[index],
            next_x - span,
            255.0 - next_y + span * tangents[index + 1],
        ];
    }
}
