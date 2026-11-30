//! Shared lighting presets and coordinates for the workbench and legacy Cycles.

pub(crate) struct Profile {
    pub(crate) positions: [[f64; 3]; 3],
    pub(crate) sizes: [f64; 3],
    // Workbench intensity followed by legacy Cycles power.
    pub(crate) intensities: [[f64; 3]; 2],
}

pub(crate) fn profile(preset: &str) -> Option<Profile> {
    Some(match preset {
        "studio" => Profile {
            positions: [[1.2, -1.0, 1.7], [-1.1, -0.5, 0.6], [0.4, 1.4, 1.0]],
            sizes: [0.8, 1.2, 0.7],
            intensities: [[2.8, 0.8, 2.0], [90.0, 25.0, 70.0]],
        },
        "soft" => Profile {
            positions: [[1.0, -1.0, 2.0], [-1.0, -0.4, 1.0], [0.3, 1.5, 1.2]],
            sizes: [1.8, 2.0, 1.7],
            intensities: [[2.0, 1.4, 1.2], [65.0, 45.0, 40.0]],
        },
        "daylight" => Profile {
            positions: [[1.0, -0.8, 2.8], [-1.0, 0.0, 1.0], [0.0, 1.0, 1.4]],
            sizes: [0.3, 1.5, 1.0],
            intensities: [[3.3, 0.5, 1.0], [110.0, 15.0, 35.0]],
        },
        _ => return None,
    })
}

pub(crate) fn rotate([x, y, z]: [f64; 3], (sin, cos): (f64, f64)) -> [f64; 3] {
    [x * cos - y * sin, x * sin + y * cos, z]
}
