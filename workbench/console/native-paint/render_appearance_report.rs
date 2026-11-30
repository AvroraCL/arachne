use serde_json::Value;

pub(crate) fn matches_appearance(expected: Option<&Value>, actual: Option<&Value>) -> bool {
    let Some(expected) = expected.filter(|value| !value.is_null()) else {
        return true;
    };
    let Some(actual) = actual.filter(|value| !value.is_null()) else {
        return false;
    };
    actual["viewTransform"] == expected["viewTransform"]
        && actual["look"] == expected["look"]
        && ["exposure", "gamma"].into_iter().all(|key| {
            expected[key]
                .as_f64()
                .zip(actual[key].as_f64())
                .is_some_and(|(a, b)| (a - b).abs() < 1e-5)
        })
}
