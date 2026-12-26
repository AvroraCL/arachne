//! Read-only geometry preflight for a GLB assembly.
//!
//! `check-materials` answers "do the primitives point at real material slots".
//! This module answers the question an editing command only asks after it has
//! already failed: where are the non-manifold edges, reversed faces, degenerate
//! triangles and UV islands that land on top of each other. Nothing here
//! rewrites the input, and no number is a quality score.

use crate::registered_glb::with_projection_geometry;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::error::Error;
use std::path::Path;

type Result<T> = std::result::Result<T, Box<dyn Error>>;

/// Zero-area test, relative to the longest edge of the same triangle. Comparing
/// area against `epsilon * edge^2` keeps the verdict independent of whether the
/// asset is authored in metres or millimetres.
const DEGENERATE: f64 = 1e-9;
/// Edge-function value below which a sample counts as exactly on the edge, so
/// the top-left rule below decides which of the two triangles owns it.
const EDGE_ZERO: f64 = 1e-9;
/// UV coordinates slightly outside the unit square still sample through
/// GL_REPEAT; only a clear excursion is reported.
const UV_SLACK: f64 = 1e-6;
/// Upper bound on triangles kept for the UV raster. 4 M triangles is ~192 MB of
/// corner data; beyond that the overlap pass is skipped with a warning instead
/// of exhausting memory, while topology still runs.
const UV_LIMIT: usize = 4_000_000;
const MIN_UV_GRID: usize = 64;
const MAX_UV_GRID: usize = 1024;

#[derive(Default)]
struct Totals {
    triangles: usize,
    vertices: usize,
    welded: usize,
    unused: usize,
    non_manifold: usize,
    open: usize,
    conflicts: usize,
    degenerate: usize,
    duplicate: usize,
    uv_missing: usize,
    uv_out_of_range: usize,
    uv_degenerate: usize,
    uv_skipped: usize,
    uv_checked: usize,
    uv_skipped_triangles: usize,
    uv_missing_triangles: usize,
}

struct Slot {
    name: String,
    meshes: HashSet<usize>,
    primitives: usize,
    triangles: usize,
    non_manifold: usize,
    open: usize,
    uv: Vec<[[f64; 2]; 3]>,
}

/// Audit one GLB without opening a workbench.
///
/// `closed` moves open boundary edges from warnings into blocking issues, for
/// assets that are declared watertight solids. It is a declaration about the
/// asset, not a proof: only edge incidence is checked, so a vertex whose
/// neighbourhood is two cones touching at a point (two tetrahedra sharing one
/// vertex) still passes. Vertex fans and self-intersection are out of scope.
/// `uv_grid` is the resolution the UV overlap raster is sampled at; the cost is
/// quadratic in it.
pub fn check_geometry(path: &Path, closed: bool, uv_grid: usize) -> Result<Value> {
    let grid = uv_grid.clamp(MIN_UV_GRID, MAX_UV_GRID);
    // The projection reader keeps external images out of the picture: an audit of
    // a GLB must not fail just because its textures live in a sibling folder.
    with_projection_geometry(path, |model| {
        let mut totals = Totals::default();
        // glTF does not promise unique material names, so the atlas is keyed by
        // the material index; the label is only what the receipt prints.
        let mut slots: BTreeMap<isize, Slot> = BTreeMap::new();
        let mut issues: Vec<Value> = Vec::new();
        let mut warnings: Vec<Value> = Vec::new();
        let mut nodes = HashSet::new();
        let mut meshes = HashSet::new();
        // Boundary vertices are numbered per primitive; offset them so loops
        // from different primitives cannot merge into one component.
        let mut boundary: Vec<(u64, u64)> = Vec::new();
        let mut base = 0_u64;

        for part in &model.plan.primitives {
            let primitive = model.primitive(part)?;
            let slot_name = model.material_label(part.material).to_string();
            let slot_key = part.material;
            nodes.insert(part.node);
            meshes.insert(part.mesh);

            let vertices = primitive.positions.shape.count;
            // Registered GLB splits a vertex per UV seam and hard edge. Weld the
            // exact stored positions before asking topology questions, or every
            // hard edge is misreported as an open boundary.
            let mut welded: Vec<[f64; 3]> = Vec::with_capacity(vertices);
            let mut lookup: HashMap<[u32; 3], u32> = HashMap::with_capacity(vertices);
            let mut remap: Vec<u32> = Vec::with_capacity(vertices);
            for index in 0..vertices {
                let point = primitive.positions.vector::<3>(index);
                let key = point.map(|value| {
                    // -0.0 and 0.0 are the same point but not the same bits.
                    let value = if value == 0. { 0. } else { value };
                    (value as f32).to_bits()
                });
                let id = *lookup.entry(key).or_insert_with(|| {
                    welded.push(point);
                    (welded.len() - 1) as u32
                });
                remap.push(id);
            }

            // The scene plan already rejects index buffers that are not a whole
            // number of triangles, so no ragged case can reach this loop.
            let triangles = primitive.triangle_count();
            let mut raw_faces: Vec<[u32; 3]> = Vec::with_capacity(triangles);
            let mut used = vec![false; vertices];
            let mut order = primitive.vertex_order();
            for _ in 0..triangles {
                let mut face = [0_u32; 3];
                for corner in &mut face {
                    let vertex = order.next().ok_or("GLB 三角形索引无效")?;
                    used[vertex] = true;
                    *corner = vertex as u32;
                }
                raw_faces.push(face);
            }
            let faces: Vec<[u32; 3]> = raw_faces
                .iter()
                .map(|face| face.map(|index| remap[index as usize]))
                .collect();

            let mut edges: HashMap<(u32, u32), (u32, i32)> = HashMap::new();
            for face in &faces {
                for corner in 0..3 {
                    let (a, b) = (face[corner], face[(corner + 1) % 3]);
                    let key = if a < b { (a, b) } else { (b, a) };
                    let step = if a < b { 1 } else { -1 };
                    let entry = edges.entry(key).or_insert((0, 0));
                    entry.0 += 1;
                    entry.1 += step;
                }
            }
            let mut slot_non_manifold = 0;
            let mut slot_open = 0;
            let mut conflicts = 0;
            for (key, (count, direction)) in &edges {
                match count {
                    1 => {
                        slot_open += 1;
                        boundary.push((base + u64::from(key.0), base + u64::from(key.1)));
                    }
                    2 if direction.abs() == 2 => conflicts += 1,
                    2 => {}
                    _ => slot_non_manifold += 1,
                }
            }

            let mut degenerate = 0;
            for face in &faces {
                if face[0] == face[1] || face[1] == face[2] || face[0] == face[2] {
                    degenerate += 1;
                    continue;
                }
                let [a, b, c] = face.map(|index| welded[index as usize]);
                let first = subtract(b, a);
                let second = subtract(c, a);
                let area = 0.5 * length(cross(first, second));
                let longest = length(first).max(length(second)).max(length(subtract(c, b)));
                if area <= DEGENERATE * longest * longest {
                    degenerate += 1;
                }
            }

            let mut seen: HashSet<[u32; 3]> = HashSet::new();
            let duplicate = faces
                .iter()
                .filter(|face| {
                    let mut key = **face;
                    key.sort_unstable();
                    !seen.insert(key)
                })
                .count();

            let mut uv_missing = 0;
            let mut uv_out_of_range = 0;
            let mut uv_degenerate = 0;
            // Allocated only when the pass actually runs: an asset over the
            // limit must not pay the corner buffer it is about to skip.
            let mut uv_faces: Vec<[[f64; 2]; 3]> = Vec::new();
            match &primitive.uv {
                Some(rows) if totals.triangles + triangles <= UV_LIMIT => {
                    uv_faces.reserve(triangles);
                    totals.uv_checked += triangles;
                    for face in &raw_faces {
                        let triangle = face.map(|index| rows.vector::<2>(index as usize));
                        if triangle
                            .iter()
                            .flatten()
                            .any(|value| !(-UV_SLACK..=1. + UV_SLACK).contains(value))
                        {
                            uv_out_of_range += 1;
                        }
                        let [a, b, c] = triangle;
                        let uv_area = 0.5 * ((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])).abs();
                        let longest = distance2(a, b).max(distance2(b, c)).max(distance2(c, a));
                        if uv_area <= DEGENERATE * longest * longest {
                            uv_degenerate += 1;
                        }
                        uv_faces.push(triangle);
                    }
                }
                Some(_) => {
                    totals.uv_skipped += 1;
                    totals.uv_skipped_triangles += triangles;
                }
                None => {
                    uv_missing = 1;
                    totals.uv_missing_triangles += triangles;
                }
            }

            base += welded.len() as u64;
            totals.triangles += triangles;
            totals.vertices += vertices;
            totals.welded += welded.len();
            totals.unused += used.iter().filter(|used| !**used).count();
            totals.non_manifold += slot_non_manifold;
            totals.open += slot_open;
            totals.conflicts += conflicts;
            totals.degenerate += degenerate;
            totals.duplicate += duplicate;
            totals.uv_missing += uv_missing;
            totals.uv_out_of_range += uv_out_of_range;
            totals.uv_degenerate += uv_degenerate;

            let slot = slots.entry(slot_key).or_insert_with(|| Slot {
                name: slot_name.clone(),
                meshes: HashSet::new(),
                primitives: 0,
                triangles: 0,
                non_manifold: 0,
                open: 0,
                uv: Vec::new(),
            });
            slot.meshes.insert(part.mesh);
            slot.primitives += 1;
            slot.triangles += triangles;
            slot.non_manifold += slot_non_manifold;
            slot.open += slot_open;
            slot.uv.extend(uv_faces);

            let mut faults = [
                ("non_manifold_edges", slot_non_manifold),
                ("winding_conflict_edges", conflicts),
                ("degenerate_triangles", degenerate),
                ("duplicate_faces", duplicate),
            ]
            .into_iter()
            .filter(|(_, count)| *count != 0)
            .map(|(error, count)| {
                json!({"node":part.node,"mesh":part.mesh,"primitive":part.primitive,
                    "slot":slot_name,"error":error,"count":count})
            })
            .collect::<Vec<_>>();
            issues.append(&mut faults);
        }

        // UV coverage is per slot: two slots each occupy their own 0–1 atlas.
        let mut texels = vec![0_u32; grid * grid];
        let mut covered_total = 0_u64;
        let mut overlap_total = 0_u64;
        let mut records: Vec<Value> = Vec::new();
        for slot in slots.values() {
            let name = &slot.name;
            let (covered, overlap) = coverage(&slot.uv, grid, &mut texels);
            covered_total += covered;
            overlap_total += overlap;
            let ratio = if covered == 0 {
                0.
            } else {
                overlap as f64 / covered as f64
            };
            if overlap != 0 {
                warnings.push(json!({"slot":name,"error":"uv_overlap",
                    "texels":overlap,"ratio":(ratio * 1e6).round() / 1e6}));
            }
            records.push(
                json!({"slot":name,"meshes":slot.meshes.len(),"primitives":slot.primitives,
                "triangles":slot.triangles,"nonManifoldEdges":slot.non_manifold,
                "openBoundaryEdges":slot.open,"uvCoveredTexels":covered,"uvOverlapTexels":overlap,
                "uvOverlapRatio":(ratio * 1e6).round() / 1e6}),
            );
        }
        records.sort_by(|left, right| right["triangles"].as_u64().cmp(&left["triangles"].as_u64()));

        // Counted as connected components of the boundary graph, not as closed
        // rings: a chain, a ring and a figure-eight are all 1 here. A ring test
        // would additionally require every vertex in the component to have
        // exactly two boundary edges.
        let open_components = boundary_components(&boundary);
        if closed && totals.open != 0 {
            issues.push(json!({"error":"open_boundary","edges":totals.open,"components":open_components}));
        } else if totals.open != 0 {
            warnings.push(json!({"error":"open_boundary","edges":totals.open,"components":open_components}));
        }
        if totals.uv_skipped != 0 {
            warnings.push(json!({"error":"uv_skipped","primitives":totals.uv_skipped,
                "limit":UV_LIMIT,"hint":"资产三角面超出 UV 光栅上限，本次只做拓扑检查"}));
        }
        if totals.uv_missing != 0 {
            // A flat-colour part may legitimately omit UVs; a textured one cannot
            // sample its own paint. This command cannot tell them apart offline.
            warnings.push(json!({"error":"missing_uv","primitives":totals.uv_missing}));
        }

        let ratio = if covered_total == 0 {
            0.
        } else {
            overlap_total as f64 / covered_total as f64
        };
        Ok(json!({
            "passed": issues.is_empty(),
            "asset": path.display().to_string(),
            "summary": {
                "nodes": nodes.len(),
                "meshes": meshes.len(),
                "materials": slots.len(),
                "primitives": model.plan.primitives.len(),
                "triangles": totals.triangles,
                "vertices": totals.welded,
                "splitVertices": totals.vertices.saturating_sub(totals.welded),
                "unusedVertices": totals.unused,
            },
            "metrics": {
                "nonManifoldEdges": totals.non_manifold,
                "openBoundaryEdges": totals.open,
                "boundaryComponents": open_components,
                "windingConflictEdges": totals.conflicts,
                "degenerateTriangles": totals.degenerate,
                "duplicateFaces": totals.duplicate,
                "uvMissingPrimitives": totals.uv_missing,
                "uvMissingTriangles": totals.uv_missing_triangles,
                "uvOutOfRangeTriangles": totals.uv_out_of_range,
                "uvDegenerateTriangles": totals.uv_degenerate,
                "uvCheckedTriangles": totals.uv_checked,
                "uvSkippedTriangles": totals.uv_skipped_triangles,
                // Every triangle is either checked, skipped over the raster
                // limit, or has no UVs at all: checked + skipped + missing is
                // always the asset total. Complete means no UV-bearing
                // triangle was left unexamined; it says nothing about the
                // primitives that carry no UVs.
                "uvCheckComplete": totals.uv_skipped_triangles == 0,
                "uvGrid": grid,
                "uvCoveredTexels": covered_total,
                "uvOverlapTexels": overlap_total,
                "uvOverlapRatio": (ratio * 1e6).round() / 1e6,
            },
            "slots": records,
            "issues": issues,
            "warnings": warnings,
        }))
    })
}

fn subtract(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn length(a: [f64; 3]) -> f64 {
    (a[0] * a[0] + a[1] * a[1] + a[2] * a[2]).sqrt()
}

fn distance2(a: [f64; 2], b: [f64; 2]) -> f64 {
    ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2)).sqrt()
}

/// Count connected components over boundary edges: one number per open seam,
/// whether that seam is a chain, a ring or a figure-eight.
fn boundary_components(pairs: &[(u64, u64)]) -> usize {
    fn find(parent: &mut HashMap<u64, u64>, start: u64) -> u64 {
        let mut root = start;
        while parent[&root] != root {
            root = parent[&root];
        }
        let mut node = start;
        while parent[&node] != root {
            let next = parent[&node];
            parent.insert(node, root);
            node = next;
        }
        root
    }

    let mut parent: HashMap<u64, u64> = HashMap::new();
    let mut size: HashMap<u64, usize> = HashMap::new();
    for &(a, b) in pairs {
        for vertex in [a, b] {
            parent.entry(vertex).or_insert(vertex);
            size.entry(vertex).or_insert(1);
        }
        let (left, right) = (find(&mut parent, a), find(&mut parent, b));
        if left != right {
            // Union by size keeps the forest shallow; path compression above
            // keeps repeated walks near constant time.
            let (small, large) = if size[&left] < size[&right] {
                (left, right)
            } else {
                (right, left)
            };
            parent.insert(small, large);
            let total = size[&small] + size[&large];
            size.insert(large, total);
        }
    }
    let roots = parent.keys().copied().collect::<Vec<_>>();
    roots
        .into_iter()
        .map(|vertex| find(&mut parent, vertex))
        .collect::<HashSet<_>>()
        .len()
}

/// Rasterise UV triangles of one slot and return (covered, covered twice).
///
/// Samples are texel centres. A centre that lands exactly on a shared edge is
/// delivered to exactly one of the two triangles by the top-left rule, so a
/// tiled island covers every texel once instead of losing the seam texels to a
/// strict-interior test.
fn coverage(faces: &[[[f64; 2]; 3]], grid: usize, texels: &mut [u32]) -> (u64, u64) {
    texels.fill(0);
    let limit = grid as f64;
    for triangle in faces {
        let points = triangle.map(|point| [point[0] * limit, point[1] * limit]);
        let [a, mut b, mut c] = points;
        if cross2(a, b, c) == 0. {
            continue;
        }
        if cross2(a, b, c) < 0. {
            std::mem::swap(&mut b, &mut c);
        }
        let low = [0_usize, 1].map(|axis| [a, b, c].iter().map(|p| p[axis]).fold(f64::MAX, f64::min));
        let high = [0_usize, 1].map(|axis| [a, b, c].iter().map(|p| p[axis]).fold(f64::MIN, f64::max));
        if high[0] < 0. || high[1] < 0. || low[0] >= limit || low[1] >= limit {
            continue;
        }
        let start = [low[0].max(0.).floor(), low[1].max(0.).floor()];
        let end = [high[0].min(limit - 1.).ceil(), high[1].min(limit - 1.).ceil()];
        for y in start[1] as usize..=end[1].max(0.) as usize {
            let sample_y = y as f64 + 0.5;
            for x in start[0] as usize..=end[0].max(0.) as usize {
                let sample_x = x as f64 + 0.5;
                if inside([sample_x, sample_y], a, b, c) {
                    texels[y * grid + x] += 1;
                }
            }
        }
    }
    let mut covered = 0_u64;
    let mut overlap = 0_u64;
    for count in texels.iter() {
        if *count != 0 {
            covered += 1;
            if *count > 1 {
                overlap += 1;
            }
        }
    }
    (covered, overlap)
}

/// Twice the signed area of `a, b, c`; positive when the winding is counter
/// clockwise in UV space.
fn cross2(a: [f64; 2], b: [f64; 2], c: [f64; 2]) -> f64 {
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}

/// Twice the signed area of `a, b, p`: positive on the inner side of the
/// counter-clockwise edge `a -> b`.
fn edge(p: [f64; 2], a: [f64; 2], b: [f64; 2]) -> f64 {
    (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])
}

/// Top-left rule: a sample exactly on an edge belongs to the triangle for which
/// that directed edge points up, or points right along the horizontal. Reversing
/// the edge (which is what the neighbouring triangle sees) flips the verdict, so
/// the shared edge is owned exactly once.
fn owns(a: [f64; 2], b: [f64; 2]) -> bool {
    let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
    dy > 0. || (dy == 0. && dx > 0.)
}

fn inside(p: [f64; 2], a: [f64; 2], b: [f64; 2], c: [f64; 2]) -> bool {
    for (start, end) in [(a, b), (b, c), (c, a)] {
        let mut value = edge(p, start, end);
        if value.abs() < EDGE_ZERO {
            value = 0.;
        }
        if value < 0. || (value == 0. && !owns(start, end)) {
            return false;
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    const QUAD: [[f64; 2]; 6] = [[0., 0.], [1., 0.], [1., 1.], [0., 0.], [1., 1.], [0., 1.]];

    fn quad(offset: f64, scale: f64) -> Vec<[[f64; 2]; 3]> {
        QUAD.chunks(3)
            .map(|face| std::array::from_fn(|i| [face[i][0] * scale + offset, face[i][1] * scale + offset]))
            .collect()
    }

    #[test]
    fn adjacent_triangles_do_not_count_their_shared_diagonal() {
        let faces = quad(0., 1.);
        let mut texels = vec![0_u32; 64 * 64];
        let (covered, overlap) = coverage(&faces, 64, &mut texels);
        assert_eq!(covered, 64 * 64, "a UV-mapped quad must cover every texel once");
        assert_eq!(overlap, 0, "one quad must not overlap itself");
    }

    #[test]
    fn seam_texels_are_owned_once_not_dropped() {
        // The quad's diagonal runs through the texel centres of an 8x8 grid;
        // before the top-left rule those centres were claimed by neither
        // triangle and 8 of 64 texels went missing.
        let faces = quad(0., 1.);
        let mut texels = vec![0_u32; 8 * 8];
        let (covered, overlap) = coverage(&faces, 8, &mut texels);
        assert_eq!((covered, overlap), (64, 0));
    }

    #[test]
    fn stacked_islands_are_counted_as_overlap() {
        let mut faces = quad(0., 1.);
        faces.extend(quad(0., 1.));
        let mut texels = vec![0_u32; 64 * 64];
        let (covered, overlap) = coverage(&faces, 64, &mut texels);
        assert!(overlap > 0);
        assert!((overlap as f64 / covered as f64) > 0.9);
    }

    #[test]
    fn islands_outside_the_unit_square_are_clipped_not_counted() {
        let faces = quad(1.5, 0.5);
        let mut texels = vec![0_u32; 32 * 32];
        let (covered, overlap) = coverage(&faces, 32, &mut texels);
        assert_eq!((covered, overlap), (0, 0));
    }

    #[test]
    fn boundary_components_keep_separate_primitives_apart() {
        let square = [(0_u64, 1), (1, 2), (2, 3), (3, 0)];
        assert_eq!(boundary_components(&square), 1);
        let mut two = square.to_vec();
        // Offsets simulate the per-primitive numbering the audit applies.
        two.extend([(4, 5), (5, 6), (6, 7), (7, 4)]);
        assert_eq!(boundary_components(&two), 2);
    }
}
