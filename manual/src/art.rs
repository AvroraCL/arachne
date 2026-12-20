// Draw the sweep once at build time. Each cross-section is normal to the
// projected tangent. The last pass crosses in front to hide the join.
use std::f64::consts::TAU;
use std::fmt::Write;

pub fn weave() -> String {
    let mut orbits = String::new();
    for i in -14..=14 {
        let angle = i as f64 * 1.5 - 8.;
        write!(
            orbits,
            r#"<ellipse cx="240" cy="108" rx="223" ry="46" transform="rotate({angle} 240 108)"/>"#
        )
        .unwrap();
    }

    let mut ribs = String::new();
    let mut front = String::new();
    for i in -180_i32..180 {
        let t = i as f64 * TAU / 360.;
        let x = 240. + 149. * t.sin();
        let y = 108. + 56. * (2. * t).sin() - 30. * t.sin();
        let dx = 149. * t.cos();
        let dy = 112. * (2. * t).cos() - 30. * t.cos();
        let angle = dy.atan2(dx).to_degrees() - 90.;
        let r = 30. + 5. * t.cos();
        let rib = format!(
            r##"<use xlink:href="#rib" transform="translate({x:.1} {y:.1}) rotate({angle:.1}) scale({r:.1})"/>"##
        );
        ribs += &rib;
        if i.abs() < 29 {
            front += &rib;
        }
    }
    include_str!("art/weave.svg")
        .replace("{{orbits}}", &orbits)
        .replace("{{ribs}}", &ribs)
        .replace("{{front}}", &front)
}
