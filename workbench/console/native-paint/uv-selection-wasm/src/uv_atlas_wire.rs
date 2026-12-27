//! Only options and per-primitive metadata cross JSON. The binary body is
//! unaligned, so read little-endian numbers without casting the byte slice.
use super::{layout, Part, Request};
use serde::Deserialize;
use std::collections::HashSet;
type Result<T> = std::result::Result<T, &'static str>;
const INVALID: &str = "UV 布局数据无效";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Header {
    parts: Vec<Descriptor>,
    angle: Option<f64>,
    margin: u32,
    size: Option<[u32; 2]>,
    tile: Option<u16>,
    rotate: bool,
    normalize: bool,
    correct: bool,
    #[serde(default)]
    repair: bool,
    #[serde(default)]
    share: bool,
    #[serde(default)]
    recover: bool,
    #[serde(default)]
    compact: bool,
    #[serde(default)]
    report: bool,
    keep_size: bool,
}
#[derive(Deserialize)]
struct Descriptor {
    vertices: usize,
    corners: usize,
    cached: bool,
    groups: Option<Vec<usize>>,
    selected: Option<HashSet<usize>>,
    #[serde(default)]
    seams: Vec<[usize; 2]>,
    matrix: Option<[f64; 16]>,
}

fn rows<const N: usize>(bytes: &mut &[u8], count: usize) -> Result<Vec<[f64; N]>> {
    let (src, rest) = bytes
        .split_at_checked(count.checked_mul(N * 8).ok_or(INVALID)?)
        .ok_or(INVALID)?;
    *bytes = rest;
    src.chunks_exact(N * 8)
        .map(|row| {
            let data = std::array::from_fn(|i| {
                f64::from_le_bytes(row[i * 8..i * 8 + 8].try_into().unwrap())
            });
            data.iter()
                .all(|x| x.is_finite())
                .then_some(data)
                .ok_or(INVALID)
        })
        .collect()
}
fn ids(bytes: &mut &[u8], count: usize) -> Result<Vec<usize>> {
    rows::<1>(bytes, count)?
        .into_iter()
        .map(|[n]| {
            let id = n as usize;
            (id as f64 == n).then_some(id).ok_or(INVALID)
        })
        .collect()
}
pub fn pack(bytes: &[u8], header: usize) -> Result<Vec<u8>> {
    let (meta, mut data) = bytes.split_at_checked(header).ok_or(INVALID)?;
    let h: Header = serde_json::from_slice(meta).map_err(|_| INVALID)?;
    let mut parts = Vec::new();
    let mut charts = Vec::new();
    for d in h.parts {
        let mut positions = rows::<3>(&mut data, d.vertices)?;
        let uv = rows::<2>(&mut data, d.vertices)?;
        let indices = ids(&mut data, d.corners)?;
        if indices.len() % 3 != 0
            || indices.iter().any(|&i| i >= uv.len())
            || d.groups.as_ref().is_some_and(|g| g.len() != uv.len())
        {
            return Err("UV 与顶点索引不匹配");
        }
        // Island identities are local to the undeformed mesh, before scene transforms.
        let islands = if d.cached {
            ids(&mut data, d.corners / 3)?
        } else {
            crate::uv_mesh::topology(&positions, &uv, &indices, d.groups.as_deref()).islands
        };
        for &id in &islands {
            charts.extend((id as u32).to_le_bytes());
        }
        if let Some(m) = d.matrix {
            for p in &mut positions {
                let [x, y, z] = *p;
                let w = 1. / (m[3] * x + m[7] * y + m[11] * z + m[15]);
                *p = std::array::from_fn(|i| {
                    (m[i] * x + m[4 + i] * y + m[8 + i] * z + m[12 + i]) * w
                });
                if !p.iter().all(|v| v.is_finite()) {
                    return Err(INVALID);
                }
            }
        }
        parts.push(Part {
            positions,
            uv,
            indices,
            islands,
            groups: d.groups,
            selected: d.selected,
            seams: d.seams,
        });
    }
    if !data.is_empty() {
        return Err(INVALID);
    }
    let plan = layout(
        Request {
            parts,
            angle: h.angle,
            margin: h.margin,
            size: h.size,
            tile: h.tile,
            rotate: h.rotate,
            normalize: h.normalize,
            correct: h.correct,
            repair: h.repair,
            share: h.share,
            recover: h.recover,
            compact: h.compact,
            report: h.report,
            keep_size: h.keep_size,
        },
        usize::MAX,
    )?;
    let mut out = if plan.report.is_empty() { b"UVA1" } else { b"UVA3" }.to_vec();
    let [a, b] = plan.adjusted.unwrap_or_default();
    for n in [
        plan.count,
        plan.fixed,
        plan.adjusted.is_some() as usize,
        a,
        b,
    ] {
        out.extend((n as u32).to_le_bytes());
    }
    out.extend(plan.area.to_le_bytes());
    for uv in plan.coords.into_iter().flatten() {
        for x in uv {
            out.extend(x.to_le_bytes());
        }
    }
    out.extend(charts);
    for n in plan.report.into_iter().flatten() {
        out.extend(n.to_le_bytes());
    }
    Ok(out)
}
