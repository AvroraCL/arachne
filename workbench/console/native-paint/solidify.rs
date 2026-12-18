// Angle-weighted vertex offsets and oriented boundary edges, shared across material slots.
use serde::Deserialize;
use std::{
    collections::BTreeMap,
    io::{Read, Write},
};
#[derive(Deserialize)]
struct Input {
    points: Vec<[f64; 3]>,
    faces: Vec<Vec<usize>>,
    distance: f64,
}
fn unit(mut a: [f64; 3]) -> Result<[f64; 3], &'static str> {
    let n = a.iter().map(|v| v * v).sum::<f64>().sqrt();
    if !n.is_finite() || n < 1e-13 {
        return Err("存在退化面或相反法线，请检查网格");
    }
    for v in &mut a {
        *v /= n
    }
    Ok(a)
}
pub fn run(input: impl Read, output: impl Write) -> Result<(), Box<dyn std::error::Error>> {
    let Input {
        points,
        faces,
        distance,
    } = serde_json::from_reader(input)?;
    if distance <= 0. || !distance.is_finite() {
        return Err("厚度必须大于零".into());
    }
    let mut normals = vec![[0.; 3]; points.len()];
    let mut edges = BTreeMap::new();
    for (f, face) in faces.iter().enumerate() {
        let n = face.len();
        if n < 3 || face.iter().any(|&i| i >= points.len()) {
            return Err("无效面".into());
        }
        for (i, &a) in face.iter().enumerate() {
            let b = face[(i + 1) % n];
            let c = face[(i + n - 1) % n];
            let e = edges
                .entry((a.min(b), a.max(b)))
                .or_insert((0usize, a, b, f, i));
            if e.0 > 0 && (e.0 > 1 || e.1 == a) {
                return Err("存在非流形边或面朝向不一致".into());
            }
            e.0 += 1;
            let ray = |j: usize| unit(std::array::from_fn(|k| points[j][k] - points[a][k]));
            let u = ray(b)?;
            let v = ray(c)?;
            let angle = (0..3)
                .map(|k| u[k] * v[k])
                .sum::<f64>()
                .clamp(-1., 1.)
                .acos();
            let dir = unit(std::array::from_fn(|k| {
                let x = (k + 1) % 3;
                let y = (k + 2) % 3;
                u[x] * v[y] - u[y] * v[x]
            }))?;
            for k in 0..3 {
                normals[a][k] += dir[k] * angle
            }
        }
    }
    for normal in &mut normals {
        *normal = unit(*normal)?.map(|v| v * distance);
    }
    let rim: Vec<_> = edges
        .values()
        .filter(|e| e.0 == 1)
        .map(|e| (e.3, e.4))
        .collect();
    Ok(serde_json::to_writer(output, &(normals, rim))?)
}
