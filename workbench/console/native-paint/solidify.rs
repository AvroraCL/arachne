// Angle-weighted vertex offsets and oriented boundary edges, shared across material slots.
use serde::Deserialize;
use std::io::{BufReader, Read, Write};
#[derive(Deserialize)]
struct Input {
    points: Vec<[f64; 3]>,
    faces: Vec<Vec<usize>>,
    distance: f64,
    #[serde(default)]
    legacy: bool,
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
fn cross(u: [f64; 3], v: [f64; 3]) -> [f64; 3] {
    std::array::from_fn(|k| {
        let x = (k + 1) % 3;
        let y = (k + 2) % 3;
        u[x] * v[y] - u[y] * v[x]
    })
}
fn dot(u: [f64; 3], v: [f64; 3]) -> f64 {
    (0..3).map(|k| u[k] * v[k]).sum()
}
// Orient reflex and straight corners against the polygon's signed area. Work
// relative to its first point, then remove the area scale before normalizing.
fn facing(points: &[[f64; 3]], face: &[usize]) -> Result<[f64; 3], &'static str> {
    let relative = |j: usize| std::array::from_fn(|k| points[j][k] - points[face[0]][k]);
    let mut area = [0.; 3];
    for edge in face[1..].windows(2) {
        let a = cross(relative(edge[0]), relative(edge[1]));
        for k in 0..3 {
            area[k] += a[k];
        }
    }
    let scale = area.iter().map(|v| v.abs()).fold(0., f64::max);
    unit(area.map(|v| v / scale))
}
pub fn run(input: impl Read, output: impl Write) -> Result<(), Box<dyn std::error::Error>> {
    let Input {
        points,
        faces,
        distance,
        legacy,
    } = serde_json::from_reader(BufReader::new(input))?;
    if distance <= 0. || !distance.is_finite() {
        return Err("厚度必须大于零".into());
    }
    let mut normals = vec![[0.; 3]; points.len()];
    // Bucket undirected edges by the smaller vertex. Prefix offsets keep
    // the incidence table contiguous even for very large, sparse meshes.
    let mut starts = vec![0usize; points.len() + 1];
    for face in &faces {
        if face.len() < 3 || face.iter().any(|&i| i >= points.len()) {
            return Err("无效面".into());
        }
        for (&a, &b) in face.iter().zip(face.iter().cycle().skip(1)) {
            starts[a.min(b)] += 1;
        }
    }
    let mut total = 0;
    for end in &mut starts {
        total += *end;
        *end = total;
    }
    let mut edges = vec![(0usize, 0usize, 0usize); total];
    for (f, face) in faces.iter().enumerate() {
        let n = face.len();
        let axis = if !legacy && n > 3 {
            Some(facing(&points, face)?)
        } else {
            None
        };
        for (i, &a) in face.iter().enumerate() {
            let b = face[(i + 1) % n];
            let c = face[(i + n - 1) % n];
            let end = &mut starts[a.min(b)];
            *end -= 1;
            edges[*end] = (a.max(b), f, i);
            let ray = |j: usize| unit(std::array::from_fn(|k| points[j][k] - points[a][k]));
            let u = ray(b)?;
            let v = ray(c)?;
            let cosine = dot(u, v).clamp(-1., 1.);
            let mut angle = cosine.acos();
            let corner = cross(u, v);
            let dir = match axis {
                Some(normal) if cosine < 0. && dot(corner, corner) < 1e-26 => normal,
                Some(normal) if dot(corner, normal) < 0. => {
                    angle = std::f64::consts::TAU - angle;
                    unit(corner)?.map(|v| -v)
                }
                _ => unit(corner)?,
            };
            for k in 0..3 {
                normals[a][k] += dir[k] * angle
            }
        }
    }
    let mut rim = Vec::new();
    for range in starts.windows(2) {
        let fan = &mut edges[range[0]..range[1]];
        // Preserve the original lexicographic rim order (including holes).
        fan.sort_unstable_by_key(|edge| edge.0);
        for pair in fan.chunk_by(|a, b| a.0 == b.0) {
            match pair {
                &[(_, f, i)] => rim.push((f, i)),
                &[(_, f, i), (_, g, j)] if faces[f][i] != faces[g][j] => {}
                _ => return Err("存在非流形边或面朝向不一致".into()),
            }
        }
    }
    for normal in &mut normals {
        *normal = unit(*normal)?.map(|v| v * distance);
    }
    Ok(serde_json::to_writer(output, &(normals, rim))?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn offsets(faces: Vec<Vec<usize>>, points: &[[i32; 3]], legacy: bool) -> Vec<[f64; 3]> {
        let input = json!({"points": points, "faces": faces, "legacy": legacy, "distance": 1});
        let mut out = vec![];
        run(input.to_string().as_bytes(), &mut out).unwrap();
        serde_json::from_slice::<(Vec<[f64; 3]>, serde_json::Value)>(&out)
            .unwrap()
            .0
    }

    #[test]
    fn rim_keeps_sorted_edge_order_and_original_face_corners() {
        let input = json!({
            "points":[[0,0,0],[1,0,0],[1,1,0],[0,1,0]],
            "faces":[[2,3,0],[1,2,0]],"distance":1
        });
        let mut out = vec![];
        run(input.to_string().as_bytes(), &mut out).unwrap();
        let result: serde_json::Value = serde_json::from_slice(&out).unwrap();
        // (0,1), (0,3), (1,2), (2,3). The shared diagonal emits no rim.
        assert_eq!(result[1], json!([[1, 2], [0, 1], [1, 0], [0, 0]]));
    }

    #[test]
    fn rejects_inconsistent_winding_and_non_manifold_incidence() {
        for faces in [
            json!([[0, 1, 2], [2, 0, 3]]),
            json!([[0, 1, 2], [0, 2, 3], [2, 0, 4]]),
        ] {
            let input = json!({
                "points":[[0,0,0],[1,0,0],[1,1,0],[0,1,0],[0,0,1]],
                "faces":faces,"distance":1
            });
            let err = run(input.to_string().as_bytes(), std::io::sink()).unwrap_err();
            assert!(err.to_string().contains("非流形边"));
        }
    }

    #[test]
    fn reflex_and_straight_corners_follow_the_polygon_in_both_windings() {
        let points = [
            [0, 0, 0],
            [1, 0, 0],
            [2, 0, 0],
            [2, 1, 0],
            [1, 1, 0],
            [1, 2, 0],
            [0, 2, 0],
        ];
        let face: Vec<_> = (0..points.len()).collect();
        for sign in [1., -1.] {
            let mut ordered = face.clone();
            if sign < 0. {
                ordered.reverse();
            }
            assert_eq!(
                offsets(vec![ordered], &points, false),
                vec![[0., 0., sign]; 7]
            );
        }
    }

    #[test]
    fn reflex_corner_contributes_270_degrees_to_a_shared_vertex() {
        let points = [
            [0, 0, 0],
            [2, 0, 0],
            [2, 1, 0],
            [1, 1, 0],
            [1, 2, 0],
            [0, 2, 0],
            [1, 1, 1],
        ];
        let faces = vec![vec![0, 1, 2, 3, 4, 5], vec![3, 2, 6]];
        let [x, y, z] = offsets(faces.clone(), &points, false)[3];
        assert!(x.abs() < 1e-12 && y < 0. && (3. * y + z).abs() < 1e-12);
        assert!(offsets(faces, &points, true)[3][2] < 0.);
    }
}
