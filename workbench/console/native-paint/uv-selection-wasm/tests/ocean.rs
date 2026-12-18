// The library entry point is wasm32-only. Exercise its pure Rust spectrum natively.
#[path = "../src/world/ocean.rs"]
mod ocean;
use base64::{engine::general_purpose::STANDARD, Engine};
use ocean::waves;

#[test]
fn spectrum_is_bounded_and_reusable() {
    let a = waves(13., 57., 1., false).unwrap();
    let b = waves(13., 57., 2., false).unwrap();
    assert!(a.get("ripples").is_none());
    let bands = a["waves"].as_array().unwrap();
    assert!(
        bands
            .iter()
            .map(|v| v[3].as_f64().unwrap() * 1.07)
            .sum::<f64>()
            < 1.5
    );
    assert!(waves(10., 45., 0., true).is_err());
    for i in 0..8 {
        assert_eq!(
            a["waves"][i][0].as_f64().unwrap(),
            b["waves"][i][0].as_f64().unwrap() * 2.
        );
    }
    let first = waves(10., 45., 1., true).unwrap();
    let second = waves(15., 170., 2., true).unwrap();
    assert_eq!(first["ripples"], second["ripples"]);
    let data = STANDARD.decode(first["ripples"].as_str().unwrap()).unwrap();
    assert_eq!(data.len(), 256 * 256 * 4);
    for c in 0..4 {
        let mean = data[c..].iter().step_by(4).map(|&x| x as f64).sum::<f64>() / 65536.;
        assert!((mean - 128.).abs() < 2.);
        assert!(data[c..].iter().step_by(4).any(|x| *x > 190));
    }
}

#[path = "../src/world/horizon.rs"]
mod horizon;

#[test]
fn airlight_ignores_an_isolated_sun_and_preserves_azimuth() {
    let mut colors = vec![[64, 128, 192, 129]; 16 * 48];
    colors[0] = [254, 255, 255, 143];
    colors[47] = [0, 0, 0, 0];
    colors[48..96].fill([128, 64, 1, 130]);
    let v = horizon::horizon(colors).unwrap();
    assert_eq!(v[0], serde_json::json!([0.5, 1.0, 1.5]));
    assert_eq!(v[1][0], 2.0);
    assert!(horizon::horizon(vec![]).is_err());
}
