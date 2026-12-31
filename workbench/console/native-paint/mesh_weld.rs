//! Weld selected topological vertices. Face-corner indices stay separate for UVs and normals.
#[path = "mesh_weld_normals.rs"]
mod shading;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::io::{BufReader, Read, Write};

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

fn find_merges(request: &mut Request) -> Result<Vec<(usize, usize)>, &'static str> {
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
    // Store links into the existing input tables. Most occupied cells contain
    // just one point, so a separate vector per cell wastes both memory and time.
    let mut cells = HashMap::<[i64; 3], usize>::new();
    let split = request.fixed.len();
    let mut next = vec![None; split + request.points.len()];
    let bucket = |cell: [i64; 3]| cell.map(|v| v >> 1);
    for (index, &(_, p)) in request.fixed.iter().enumerate() {
        next[index] = cells.insert(bucket(cell(p)?), index);
    }
    let mut merges = Vec::new();
    for (index, &(id, p)) in request.points.iter().enumerate() {
        let origin = cell(p)?;
        let mut nearest_fixed = None::<(f64, usize)>;
        let mut target = None::<usize>;
        // Each three-cell neighborhood spans exactly two pairs per axis.
        let [xs, ys, zs] = origin.map(|v| {
            let here = v >> 1;
            [here, if v & 1 == 0 { here - 1 } else { here + 1 }]
        });
        for x in xs {
            for y in ys {
                for z in zs {
                    let mut head = cells.get(&[x, y, z]).copied();
                    while let Some(row) = head {
                        head = next[row];
                        let (other, q) = if row < split {
                            request.fixed[row]
                        } else {
                            request.points[row - split]
                        };
                        let d = (p[0] - q[0]).hypot(p[1] - q[1]).hypot(p[2] - q[2]);
                        // Preserve the original fine-cell range when a
                        // large coordinate rounds to a neighboring cell.
                        if d > distance
                            || cell(q)?.iter().zip(origin).any(|(&a, b)| a.abs_diff(b) > 1)
                        {
                            continue;
                        }
                        if row < split {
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
        if let Some(other) = nearest_fixed.map(|(_, id)| id).or(target) {
            merges.push((id, other));
        } else {
            let row = split + index;
            next[row] = cells.insert(bucket(origin), row);
        }
    }
    Ok(merges)
}

fn plan(mut request: Request) -> Result<Plan, &'static str> {
    let merges = find_merges(&mut request)?;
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
            // Adjacent duplicates (including the closing corner) are
            // already removed. Only opposite quad corners can still match.
            let pinched = match keep.as_slice() {
                [_, _, _] => false,
                &[a, b, c, d] => mapped[a] == mapped[c] || mapped[b] == mapped[d],
                _ => {
                    let mut seen = HashSet::new();
                    keep.iter().any(|&i| !seen.insert(mapped[i]))
                }
            };
            if pinched {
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
    let result = plan(serde_json::from_reader(BufReader::new(input))?)?;
    Ok(serde_json::to_writer(output, &result)?)
}

// Keep each primitive's local coordinates and vertex IDs in its own spatial index.
pub fn run_batch(input: impl Read, output: impl Write) -> Result<(), Box<dyn std::error::Error>> {
    let requests: Vec<Request> = serde_json::from_reader(BufReader::new(input))?;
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
    fn a_quad_cannot_be_welded_across_its_diagonal() {
        let input = serde_json::json!({
            "distance":0.1, "points":[[0,[0,0,0]],[2,[0.05,0,0]]], "faces":[[0,[0,1,2,3]]]
        });
        let result = super::plan(serde_json::from_value(input).unwrap());
        assert!(matches!(result, Err(msg) if msg.contains("多个环")));
    }

    #[test]
    fn fixed_candidates_win_by_distance_then_id_and_centroids_stay_on_original_rows() {
        let input = serde_json::json!({
            "distance": 1, "centroid":true,
            "fixed": [[20,[1.5,0,0]],[25,[1.75,0,0]],[10,[1.5,0,0]]],
            "points": [[3,[0.5,0,0]],[1,[0,0,0]],[8,[-1.,0,0]],[9,[2.,0,0]]]
        });
        let plan = super::plan(serde_json::from_value(input).unwrap()).unwrap();
        assert_eq!(plan.merges, [(3, 10), (8, 1), (9, 25)]);
        assert_eq!(
            plan.centers,
            [
                (1, [-0.5, 0., 0.]),
                (10, [1., 0., 0.]),
                (25, [1.875, 0., 0.])
            ]
        );
    }

    #[test]
    fn paired_grid_matches_ordered_survivors_across_negative_and_positive_cells() {
        let mut points = Vec::new();
        for id in 0..450 {
            let p = [17, 53, 11].map(|k| ((k * id) % 137) as f64 / 16. - 4.);
            points.push((id, p));
        }
        let mut expected = Vec::new();
        let mut survivors = Vec::<(usize, [f64; 3])>::new();
        for &(id, p) in &points {
            if let Some(&(target, _)) = survivors
                .iter()
                .find(|(_, q)| (p[0] - q[0]).hypot(p[1] - q[1]).hypot(p[2] - q[2]) <= 1.5)
            {
                expected.push((id, target));
            } else {
                survivors.push((id, p));
            }
        }
        points.reverse();
        let input = serde_json::json!({"distance":1.5,"points":points});
        let plan = super::plan(serde_json::from_value(input).unwrap()).unwrap();
        assert_eq!(plan.merges, expected);
    }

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
