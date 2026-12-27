//! Native GLB coordinates enter as exact f32 words. Do not pass a second
//! full set of nested arrays or serialize the row map for a read-only layout.
use super::{build, pin_topology, Topology};

const INVALID: &str = "UV 与顶点索引不匹配";

fn coordinates<const N: usize>(data: &[u32]) -> Result<Vec<[f64; N]>, &'static str> {
    data.chunks_exact(N)
        .map(|row| {
            let v = std::array::from_fn(|i| f64::from(f32::from_bits(row[i])));
            v.iter().all(|x| x.is_finite()).then_some(v).ok_or(INVALID)
        })
        .collect()
}

pub(crate) fn pack(
    data: &[u32],
    count: usize,
    corners: usize,
    flags: u32,
) -> Result<Vec<u8>, &'static str> {
    let grouped = flags & 1 != 0;
    let guide = flags & 2 != 0;
    if flags > 3
        || corners % 3 != 0
        || count == 0
        || count
            .checked_mul(if grouped { 6 } else { 5 })
            .and_then(|n| n.checked_add(corners))
            != Some(data.len())
    {
        return Err(INVALID);
    }
    let (positions, rest) = data.split_at(3 * count);
    let (uv, rest) = rest.split_at(2 * count);
    let (ids, groups) = rest.split_at(corners);
    if ids.iter().any(|&n| n as usize >= count) {
        return Err(INVALID);
    }
    let ids: Vec<_> = ids.iter().map(|&n| n as usize).collect();
    let groups = grouped.then(|| groups.iter().map(|&n| n as usize).collect::<Vec<_>>());
    let Topology {
        vertices,
        corners,
        islands,
        aliases,
        ..
    } = build::<false>(
        &coordinates(positions)?,
        &coordinates(uv)?,
        &ids,
        groups.as_deref(),
    );
    let aliases = groups.unwrap_or_else(|| aliases.into_iter().map(|n| n as usize).collect());
    let key = pin_topology(&ids, &aliases, &corners);
    let links = if guide { &[][..] } else { aliases.as_slice() };
    let words = vertices.len() * 2 + corners.len() + islands.len() + links.len();
    let mut out = Vec::with_capacity(72 + 4 * words);
    out.extend_from_slice(b"UVC1");
    out.extend((vertices.len() as u32).to_le_bytes());
    out.extend_from_slice(key.as_bytes());
    for xy in vertices {
        for value in xy {
            out.extend((value as f32).to_le_bytes());
        }
    }
    for &id in corners.iter().chain(&islands).chain(links) {
        out.extend((id as u32).to_le_bytes());
    }
    Ok(out)
}
