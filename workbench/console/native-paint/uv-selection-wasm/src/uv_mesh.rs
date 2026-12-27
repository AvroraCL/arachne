//! Map a glTF primitive to UV vertices, edges and edge-connected islands.
use crate::file_hash::digest_hex;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;

pub(super) mod wire;

#[derive(Deserialize)]
struct Mesh {
    positions: Vec<[f64; 3]>,
    uv: Vec<[f64; 2]>,
    indices: Vec<usize>,
    groups: Option<Vec<usize>>,
    #[serde(default, rename = "pinTopology")]
    pin_key: bool,
}

fn root(parents: &mut [usize], mut i: usize) -> usize {
    while parents[i] != i {
        parents[i] = parents[parents[i]];
        i = parents[i];
    }
    i
}

pub(super) fn process(bytes: &[u8]) -> Value {
    let Ok(Mesh {
        positions,
        uv,
        indices,
        groups,
        pin_key,
    }) = serde_json::from_slice(bytes)
    else {
        return json!({"error":"UV 网格格式无效"});
    };
    if positions.len() != uv.len()
        || indices.len() % 3 != 0
        || indices.iter().any(|&i| i >= uv.len())
        || groups.as_ref().is_some_and(|g| g.len() != uv.len())
    {
        return json!({"error":"UV 与顶点索引不匹配"});
    }
    let Topology {
        vertices,
        rows,
        corners,
        islands,
        aliases,
    } = topology(&positions, &uv, &indices, groups.as_deref());
    let aliases = groups.unwrap_or_else(|| aliases.into_iter().map(|i| i as usize).collect());
    let mut reply = json!({"vertices":vertices,"rows":rows,"corners":corners,"islands":islands,"aliases":aliases});
    if pin_key {
        reply["pinTopology"] = json!(pin_topology(&indices, &aliases, &corners));
    }
    reply
}

// Pin IDs refer to the first encounter of each UV vertex, not to coordinates.
// Keep them across an ordinary move or relaxation. Reject reordered faces,
// seam splits, weld changes and rewiring even when all counts are unchanged.
fn pin_topology(indices: &[usize], aliases: &[usize], corners: &[usize]) -> String {
    let mut hash = Sha256::new();
    hash.update(b"arachne-uv-pins-v2");
    hash.update((indices.len() as u64).to_le_bytes());
    for (&index, &corner) in indices.iter().zip(corners) {
        // A different UV channel can split a glTF row without changing
        // this channel's mesh or UV topology. Compare logical vertices.
        hash.update((aliases[index] as u64).to_le_bytes());
        hash.update((corner as u64).to_le_bytes());
    }
    digest_hex(hash.finalize())
}

pub(super) struct Topology {
    vertices: Vec<[f64; 2]>,
    rows: Vec<Option<usize>>,
    corners: Vec<usize>,
    pub islands: Vec<usize>,
    aliases: Vec<u32>,
}

// Input lengths and indices have already been checked by the caller.
pub(super) fn topology(
    positions: &[[f64; 3]],
    uv: &[[f64; 2]],
    indices: &[usize],
    groups: Option<&[usize]>,
) -> Topology {
    build::<true>(positions, uv, indices, groups)
}

fn build<const KEEP_ROWS: bool>(
    positions: &[[f64; 3]],
    uv: &[[f64; 2]],
    indices: &[usize],
    groups: Option<&[usize]>,
) -> Topology {
    let mut aliases = vec![0; positions.len()];
    if groups.is_none() {
        crate::model_weld::position_aliases(positions, &mut aliases);
    }
    let mut unique = HashMap::new();
    let mut vertices = Vec::new();
    let mut rows = if KEEP_ROWS {
        vec![None; uv.len()]
    } else {
        Vec::new()
    };
    let mut corners = Vec::with_capacity(indices.len());
    for &row in indices {
        let xy = uv[row];
        let key = (
            groups.as_ref().map_or(aliases[row] as usize, |g| g[row]),
            xy.map(|x| if x == 0.0 { 0 } else { x.to_bits() }),
        );
        let index = *unique.entry(key).or_insert_with(|| {
            vertices.push(xy);
            vertices.len() - 1
        });
        if KEEP_ROWS {
            rows[row] = Some(index);
        }
        corners.push(index);
    }
    drop(unique);
    let mut parents: Vec<_> = (0..corners.len() / 3).collect();
    let mut edges = HashMap::new();
    for (face, tri) in corners.chunks_exact(3).enumerate() {
        for i in 0..3 {
            let (a, b) = (tri[i], tri[(i + 1) % 3]);
            if a == b {
                continue;
            }
            let other = *edges.entry((a.min(b), a.max(b))).or_insert(face);
            if other != face {
                let x = root(&mut parents, face);
                let y = root(&mut parents, other);
                parents[x] = y;
            }
        }
    }
    let islands: Vec<_> = (0..parents.len()).map(|i| root(&mut parents, i)).collect();
    Topology {
        vertices,
        rows,
        corners,
        islands,
        aliases,
    }
}

/// # Safety
/// The buffer holds count writable UV pairs and does not overlap the six coefficients.
#[no_mangle]
pub unsafe extern "C" fn transform_uv_pairs(
    data: *mut [f64; 2],
    count: usize,
    matrix: *const [f64; 6],
) {
    let [a, b, c, d, x, y] = unsafe { *matrix };
    for p in unsafe { std::slice::from_raw_parts_mut(data, count) } {
        let [u, v] = *p;
        *p = [a * u + c * v + x, b * u + d * v + y];
    }
}
