//! Hue range parameters and weighting used in the panel and compositor.

pub(crate) const HUES: &[(&str, &str, i32)] = &[
    ("red", "红色", 0),
    ("yellow", "黄色", 60),
    ("green", "绿色", 120),
    ("cyan", "青色", 180),
    ("blue", "蓝色", 240),
    ("magenta", "洋红", 300),
];
pub(crate) const HUE_WIDTH: f64 = 30.0;
pub(crate) const HUE_FALLOFF: f64 = 20.0;

pub(crate) fn hue_center(range: &str, custom: Option<f64>) -> Option<f64> {
    (range != "all").then(|| {
        HUES.iter()
            .find(|&&(name, _, _)| name == range)
            .map_or_else(|| custom.unwrap_or(0.0), |&(_, _, angle)| f64::from(angle))
    })
}

pub(crate) fn angular_distance(hue: f32, center: f32) -> f32 {
    ((hue - center + 180.0).rem_euclid(360.0) - 180.0).abs()
}

pub(crate) fn hue_weight(hue: f32, center: f32, width: f32, falloff: f32) -> f32 {
    let distance = angular_distance(hue, center);
    if falloff != 0.0 {
        let w = (1.0 - (distance - width) / falloff).clamp(0.0, 1.0);
        w * (w * (3.0 - 2.0 * w))
    } else if distance <= width {
        1.0
    } else {
        0.0
    }
}
