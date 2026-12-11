//! M-01 "Traverse" field surveyor. +Y is up, +Z faces forward.
mod finish;
mod geometry;
use geometry::*;
use std::f32::consts::TAU;
use std::path::Path;
fn bolts(m: &mut Model, o: V, axis: V, r: f32, n: usize) {
    let u = if axis[0].abs() > 0.5 { Z } else { X };
    let v = if axis[1].abs() > 0.5 { Z } else { Y };
    for i in 0..n {
        let t = TAU * (i as f32 + 0.5) / n as f32;
        let p = add(o, add(mul(u, t.cos() * r), mul(v, t.sin() * r)));
        m.disc(STEEL, p, axis, 3.4, 2.);
        m.disc(RUBBER, add(p, axis), axis, 1.65, 1.);
    }
}
fn hull(m: &mut Model) {
    m.part("Keel");
    m.panel(FRAME, [0., 427., -8.], [274., 124., 563.], 30.);
    m.panel(RUBBER, [0., 385., -8.], [253., 63., 524.], 21.);
    m.part("Spine");
    m.panel(SLATE, [0., 490., -10.], [312., 91., 566.], 30.);
    m.panel(FRAME, [0., 520., -6.], [315., 73., 568.], 31.);
    m.part("Dorsal");
    m.panel(IVORY, [0., 541., -5.], [322., 74., 574.], 32.);
    m.part("Service");
    m.panel(FRAME, [0., 578., -21.], [210., 11., 237.], 5.);
    m.panel(IVORY, [0., 583., -21.], [201., 12., 228.], 5.);
    for x in [-88., 88.] {
        for z in [-121., 79.] {
            m.disc(SLATE, [x, 590., z], Y, 4., 2.);
        }
    }
    m.part("Radiator");
    m.panel(RUBBER, [0., 578., -201.], [187., 12., 92.], 5.);
    for i in -6..=6 {
        m.panel(SLATE, [i as f32 * 13., 585., -201.], [7., 9., 78.], 3.);
    }
    m.part("Tail");
    m.panel(ORANGE, [0., 467., -289.], [275., 132., 56.], 23.);
    m.panel(FRAME, [0., 467., -314.], [234., 90., 24.], 10.);
    for i in -2..=2 {
        m.panel(
            RUBBER,
            [0., 465. + i as f32 * 14., -327.],
            [132., 8., 6.],
            2.,
        );
    }
    for (s, side) in [(-1., "L"), (1., "R")] {
        m.part(&format!("Flank_{side}"));
        m.panel(IVORY, [154. * s, 484., -8.], [27., 103., 244.], 12.);
        m.panel(FRAME, [165. * s, 411., -6.], [18., 36., 206.], 7.);
        for i in -6..=6 {
            m.panel(RUBBER, [174. * s, 410., i as f32 * 13.], [4., 22., 7.], 1.8);
        }
        m.part(&format!("Rail_{side}"));
        m.rod(ORANGE, [128. * s, 598., -224.], [128. * s, 598., 143.], 8.);
        for z in [-224., 143.] {
            m.rod(ORANGE, [128. * s, 598., z], [128. * s, 561., z], 8.);
            m.panel(FRAME, [128. * s, 578., z], [31., 15., 37.], 5.);
            m.disc(ORANGE, [128. * s, 598., z], X, 8.4, 11.);
        }
        m.part(&format!("Battery_{side}"));
        m.panel(SLATE, [63. * s, 371., -18.], [118., 56., 328.], 12.);
        m.panel(ORANGE, [63. * s, 346., -72.], [78., 13., 71.], 5.);
        m.panel(LED, [93. * s, 468., -326.], [10., 49., 6.], 2.);
        m.part(&format!("Telemetry_{side}"));
        let a = [121. * s, 571., -243.];
        let b = [142. * s, if s > 0. { 744. } else { 701. }, -281.];
        m.rod(FRAME, a, mix(a, b, 0.29), 10.);
        m.rod(RUBBER, mix(a, b, 0.24), b, 4.3);
        m.rod(ORANGE, mix(a, b, 0.88), b, 5.);
    }
    m.part("Scanner_mount");
    m.disc(SLATE, [0., 597., 144.], Y, 72., 38.);
    m.disc(RUBBER, [0., 617., 144.], Y, 66., 12.);
    m.part("Lidar");
    m.disc(GLASS, [0., 644., 144.], Y, 59., 46.);
    m.disc(LED, [0., 652., 144.], Y, 59.5, 4.);
    m.disc(ORANGE, [0., 669., 144.], Y, 64., 15.);
    m.disc(FRAME, [0., 677., 144.], Y, 47., 4.);
    bolts(m, [0., 679., 144.], Y, 38., 6);
}
fn head(m: &mut Model) {
    m.part("Gimbal");
    m.panel(FRAME, [0., 494., 286.], [193., 134., 102.], 24.);
    m.disc(SLATE, [0., 514., 308.], X, 66., 306.);
    m.part("Cowl");
    m.panel(IVORY, [0., 521., 351.], [374., 189., 159.], 55.);
    m.part("Chin");
    m.panel(ORANGE, [0., 450., 353.], [324., 57., 144.], 26.);
    m.panel(FRAME, [0., 429., 378.], [177., 26., 71.], 10.);
    m.part("Visor_seal");
    m.panel(RUBBER, [0., 525., 402.], [351., 166., 88.], 42.);
    m.part("Visor");
    m.panel(GLASS, [0., 526., 411.], [335., 150., 84.], 40.);
    m.part("Bridge");
    m.panel(SLATE, [0., 523., 453.], [28., 73., 8.], 3.);
    m.panel(RUBBER, [0., 523., 457.], [19., 64., 7.], 3.);
    for y in [506., 523., 540.] {
        m.disc(LED, [0., y, 461.], Z, 3., 3.);
    }
    for (s, side) in [(-1., "L"), (1., "R")] {
        let x = s * 84.;
        m.part(&format!("Optic_{side}"));
        for (mat, z, r, d) in [
            (FRAME, 451., 60., 15.),
            (STEEL, 460., 54., 7.),
            (RUBBER, 464., 49., 7.),
            (LED, 468., 42., 4.),
            (GLASS, 471., 36., 6.),
            (SLATE, 474., 27., 3.),
            (GLASS, 476., 24., 5.),
            (LED, 479., 11., 2.),
            (GLASS, 481., 8., 3.),
        ] {
            m.disc(mat, [x, 526., z], Z, r, d);
        }
        m.disc(LED, [x - 11., 540., 479.], Z, 3.8, 2.);
        bolts(m, [x, 526., 458.], Z, 56., 6);
        m.part(&format!("Ear_{side}"));
        m.disc(FRAME, [185. * s, 515., 347.], X, 49., 12.);
        m.disc(ORANGE, [193. * s, 515., 347.], X, 41., 12.);
        m.disc(RUBBER, [200. * s, 515., 347.], X, 29., 6.);
        m.disc(SLATE, [204. * s, 515., 347.], X, 20., 6.);
        bolts(m, [200. * s, 515., 347.], mul(X, s), 35., 6);
        m.part(&format!("Marker_{side}"));
        m.panel(FRAME, [s * 112., 608., 352.], [66., 17., 32.], 7.);
        m.panel(LED, [s * 112., 617., 352.], [49., 6., 15.], 2.);
    }
}
fn leg(m: &mut Model, s: f32, f: f32, label: &str) {
    let hip = [221. * s, 452., f * 200.];
    let knee = [258. * s, 268., f * 94.];
    let ankle = [293. * s, 70., f * 288.];
    let axis = mul(X, s);
    let joint = |p: V, x: f32| add(p, mul(axis, x));
    let part = |m: &mut Model, name: &str| m.part(&format!("{label}_{name}"));
    part(m, "Pivot");
    m.disc(FRAME, joint(hip, -44.), X, 77., 107.);
    m.disc(RUBBER, joint(hip, -27.), X, 80., 19.);
    part(m, "Shoulder");
    m.disc(IVORY, hip, X, 81., 47.);
    m.disc(FRAME, joint(hip, 24.), X, 67., 10.);
    part(m, "Drive");
    m.disc(ORANGE, joint(hip, 33.), X, 57., 15.);
    m.disc(SLATE, joint(hip, 41.), X, 41., 6.);
    m.disc(FRAME, joint(hip, 46.), X, 34., 7.);
    m.disc(STEEL, joint(hip, 50.), X, 19., 5.);
    bolts(m, joint(hip, 41.), axis, 49., 8);
    part(m, "Femur");
    m.arm(FRAME, hip, knee, 76., 109., 14., 0.72);
    part(m, "Guard");
    m.arm(
        IVORY,
        joint(mix(hip, knee, 0.21), 22.),
        joint(mix(hip, knee, 0.91), 22.),
        59.,
        106.,
        18.,
        0.74,
    );
    m.arm(
        ORANGE,
        joint(mix(hip, knee, 0.69), 22.),
        joint(mix(hip, knee, 0.77), 22.),
        53.,
        94.,
        8.,
        0.97,
    );
    part(m, "Knee");
    m.disc(SLATE, knee, X, 51., 89.);
    m.disc(RUBBER, joint(knee, 45.), X, 43., 7.);
    m.disc(IVORY, joint(knee, 51.), X, 34., 10.);
    m.disc(FRAME, joint(knee, 57.), X, 15., 4.);
    bolts(m, joint(knee, 56.), axis, 26., 5);
    part(m, "Tibia");
    m.arm(FRAME, knee, ankle, 55., 84., 11., 0.58);
    m.arm(
        SLATE,
        joint(mix(knee, ankle, 0.10), 22.),
        joint(ankle, 12.),
        20.,
        62.,
        7.,
        0.53,
    );
    part(m, "Gaiter");
    m.arm(
        ORANGE,
        mix(knee, ankle, 0.25),
        mix(knee, ankle, 0.69),
        68.,
        86.,
        13.,
        0.72,
    );
    m.arm(
        RUBBER,
        mix(knee, ankle, 0.68),
        mix(knee, ankle, 0.74),
        52.,
        64.,
        5.,
        0.98,
    );
    part(m, "Piston");
    let a = add(mix(knee, ankle, 0.12), [0., 28., 32. * f]);
    let b = add(ankle, [0., 6., -5. * f]);
    m.rod(STEEL, a, b, 10.);
    m.rod(SLATE, a, mix(a, b, 0.55), 16.);
    m.rod(RUBBER, mix(a, b, 0.49), mix(a, b, 0.57), 18.);
    part(m, "Harness");
    let cable = [
        add(hip, [0., 0., -59. * f]),
        add(mix(hip, knee, 0.41), [-13. * s, 0., -79. * f]),
        add(knee, [-16. * s, 28., -57. * f]),
        add(knee, [-12. * s, -42., -47. * f]),
        mix(knee, ankle, 0.29),
    ];
    for w in cable.windows(2) {
        m.rod(RUBBER, w[0], w[1], 6.);
    }
    part(m, "Ankle");
    m.disc(FRAME, ankle, X, 34., 74.);
    m.disc(STEEL, joint(ankle, 38.), X, 20., 7.);
    m.disc(RUBBER, joint(ankle, 42.), X, 10., 3.);
    part(m, "Shoe");
    let foot = |y| [ankle[0], y, ankle[2] + 9. * f];
    m.panel(SLATE, foot(44.), [89., 48., 116.], 18.);
    m.panel(ORANGE, foot(32.), [93., 14., 119.], 6.);
    part(m, "Sole");
    m.panel(RUBBER, foot(19.), [98., 26., 128.], 12.);
    for i in -2..=2 {
        m.panel(
            RUBBER,
            add(foot(7.), [0., 0., 24. * i as f32]),
            [92., 14., 17.],
            5.,
        );
    }
}
fn surveyor() -> Model {
    let mut model = Model::default();
    hull(&mut model);
    head(&mut model);
    for (s, f, label) in [
        (1., 1., "RF"),
        (-1., 1., "LF"),
        (1., -1., "RR"),
        (-1., -1., "LR"),
    ] {
        leg(&mut model, s, f, label);
    }
    model
}

fn main() {
    surveyor().save(Path::new(
        &std::env::args().nth(1).expect("output directory"),
    ));
}
