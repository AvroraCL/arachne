//! Weld selected topological vertices. Face-corner indices stay separate for UVs and normals.
#[path = "mesh_weld_normals.rs"]
mod shading;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};

#[derive(Deserialize)]
struct Request {
    distance: f64,
    #[serde(default)]
    centroid: bool,
    points: Vec<(usize, [f64; 3])>,
    #[serde(default)]
    faces: Vec<(usize, Vec<usize>)>,
    #[serde(default)]
    fixed: Vec<(usize, [f64; 3])>,
    #[serde(default)]
    shading: Vec<shading::Face>,
    #[serde(default)]
    sharp: bool,
    #[serde(default)]
    marked: Vec<[usize; 2]>,
}

#[derive(Serialize)]
struct Plan {
    #[serde(flatten)]
    shading: shading::Shading,
    // Sorted input order gives a repeatable survivor when multiple vertices qualify.
    merges: Vec<(usize, usize)>,
    centers: Vec<(usize, [f64; 3])>,
    // Original corner indices to keep in each affected polygon.
    faces: Vec<(usize, Vec<usize>)>,
}

fn plan(mut request: Request) -> Result<Plan, &'static str> {
    let distance = request.distance;
    if !distance.is_finite() || distance <= 0.0 {
        return Err("合并距离必须大于零");
    }
    request.points.sort_unstable_by_key(|p| p.0);
    let cell = |p: [f64; 3]| {
        let grid = p.map(|v| (v / distance).floor());
        if grid
            .iter()
            .any(|v| !v.is_finite() || v.abs() >= i64::MAX as f64)
        {
            return Err("该距离超出当前坐标的计算精度");
        }
        Ok(grid.map(|v| v as i64))
    };
    let mut cells = HashMap::<[i64; 3], Vec<(usize, [f64; 3], bool)>>::new();
    // Unselected vertices can receive any number of selected vertices, but never merge with each other.
    for &(id, p) in &request.fixed {
        cells.entry(cell(p)?).or_default().push((id, p, true));
    }
    let mut merges = Vec::new();
    for &(id, p) in &request.points {
        let [x, y, z] = cell(p)?;
        let mut nearest_fixed = None::<(f64, usize)>;
        let mut target = None::<usize>;
        for i in x - 1..=x + 1 {
            for j in y - 1..=y + 1 {
                for k in z - 1..=z + 1 {
                    if let Some(points) = cells.get(&[i, j, k]) {
                        for &(other, q, fixed) in points {
                            let d = (p[0] - q[0]).hypot(p[1] - q[1]).hypot(p[2] - q[2]);
                            if d > distance {
                                continue;
                            }
                            if fixed {
                                let candidate = (d, other);
                                if nearest_fixed.is_none_or(|best| candidate < best) {
                                    nearest_fixed = Some(candidate);
                                }
                            } else {
                                target = Some(target.map_or(other, |old| old.min(other)));
                            }
                        }
                    }
                }
            }
        }
        if let Some(other) = nearest_fixed.map(|(_, id)| id).or(target) {
            merges.push((id, other));
        } else {
            cells.entry([x, y, z]).or_default().push((id, p, false));
        }
    }
    let targets: HashMap<_, _> = merges.iter().copied().collect();
    // Measure all neighbors in their original positions. Move each survivor only
    // after its group is complete, giving each topological vertex one vote.
    let mut centers = Vec::new();
    if request.centroid && !merges.is_empty() {
        let positions: HashMap<_, _> = request.points.into_iter().chain(request.fixed).collect();
        let mut groups = std::collections::BTreeMap::new();
        for &(id, target) in &merges {
            let (sum, count) = groups.entry(target).or_insert((positions[&target], 1usize));
            for (axis, value) in sum.iter_mut().enumerate() {
                *value += positions[&id][axis];
            }
            *count += 1;
        }
        centers.extend(groups.into_iter().map(|(id, (sum, n))| (id, sum.map(|v| v / n as f64))));
    }
    let mut faces = Vec::new();
    for (face, ids) in request.faces {
        if !ids.iter().any(|id| targets.contains_key(id)) {
            continue;
        }
        let mapped: Vec<_> = ids
            .iter()
            .map(|id| *targets.get(id).unwrap_or(id))
            .collect();
        let mut keep: Vec<_> = (0..ids.len())
            .filter(|&i| i == 0 || mapped[i] != mapped[i - 1])
            .collect();
        if keep.len() > 1 && mapped[*keep.last().unwrap()] == mapped[keep[0]] {
            keep.pop();
        }
        if keep.len() < 3 {
            keep.clear();
        } else {
            let mut seen = HashSet::new();
            if !keep.iter().all(|&i| seen.insert(mapped[i])) {
                return Err("合并会将一个面夹成多个环，请缩小距离或分次选择");
            }
        }
        faces.push((face, keep));
    }
    let shading = shading::resolve(
        &request.shading,
        &targets,
        &faces,
        request.sharp,
        &request.marked,
    );
    Ok(Plan {
        merges,
        centers,
        faces,
        shading,
    })
}

pub fn run(input: impl Read, output: impl Write) -> Result<(), Box<dyn std::error::Error>> {
    let result = plan(serde_json::from_reader(input)?)?;
    Ok(serde_json::to_writer(output, &result)?)
}

// Keep each primitive's local coordinates and vertex IDs in its own spatial index.
pub fn run_batch(input: impl Read, output: impl Write) -> Result<(), Box<dyn std::error::Error>> {
    let requests: Vec<Request> = serde_json::from_reader(input)?;
    let plans = requests
        .into_iter()
        .map(plan)
        .collect::<Result<Vec<_>, _>>()?;
    serde_json::to_writer(output, &plans)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn batch_keeps_coincident_objects_separate() {
        let mut bytes = Vec::new();
        super::run_batch(
            &br#"[{"distance":0.0001,"points":[[0,[0,0,0]],[1,[0.00009,0,0]]]},
                  {"distance":0.0001,"points":[[0,[0,0,0]],[1,[0.00011,0,0]]]}]"#[..],
            &mut bytes,
        )
        .unwrap();
        let plans: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(plans[0]["merges"], serde_json::json!([[1, 0]]));
        assert_eq!(plans[1]["merges"], serde_json::json!([]));
    }
}
