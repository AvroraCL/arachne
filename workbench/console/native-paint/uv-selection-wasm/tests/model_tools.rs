// Import the same geometry planner as the wasm32-only library entry point.
#[path = "../src/model_tools.rs"]
mod model_tools;
use model_tools::process;
use serde_json::json;

#[test]
fn shallow_bend_preserves_the_midpoint_and_signed_sagitta() {
    for angle in [-1.1e-7_f64, 1.1e-7, -180., 180.] {
        let width = 10_000.;
        let request = json!({
            "mode": "bend", "angle": angle, "points": [
                [-5000., 0., 0.], [0., 0.0002, 1.], [5000., 0., 0.]
            ]
        });
        let out = process(request.to_string().as_bytes());
        assert_eq!(out[1], json!([0., 0.0002, 1.]));
        let radians = angle.to_radians();
        let sagitta = 2. * width / radians * (radians / 4.).sin().powi(2);
        for i in [0, 2] {
            let actual = out[i][1].as_f64().unwrap();
            assert!((actual / sagitta - 1.).abs() < 1e-12);
        }
    }
}
