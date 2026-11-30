use serde_json::Value;

pub(crate) fn resolve_lens(
    follow_target: bool,
    target: f64,
    distance: f64,
    rotation: f64,
) -> [f64; 2] {
    [
        if follow_target { target } else { distance },
        rotation.to_radians(),
    ]
}

pub(crate) fn matches_opts(expected: Option<&Value>, actual: Option<&Value>) -> bool {
    let Some(expected) = expected.filter(|value| !value.is_null()) else {
        return actual.is_none_or(Value::is_null);
    };
    let Some(actual) = actual else { return false };
    if expected["enabled"] != actual["enabled"] || expected["focusMode"] != actual["focusMode"] {
        return false;
    }
    let near = |left: Option<f64>, right: Option<f64>| {
        left.zip(right)
            .is_some_and(|(x, y)| (x - y).abs() < 1e-5 * y.abs().max(1.0))
    };
    let focus = if expected["focusMode"] == "target" {
        actual["targetDistance"].as_f64()
    } else {
        expected["focusDistance"].as_f64()
    };
    focus.is_some_and(|n| n > 0.0)
        && near(actual["focusDistance"].as_f64(), focus)
        && ["fStop", "blades", "rotation", "ratio"]
            .into_iter()
            .all(|key| near(actual[key].as_f64(), expected[key].as_f64()))
}
