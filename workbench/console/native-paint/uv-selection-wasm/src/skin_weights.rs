//! Shared sparse weight operations. Overrides are transposed once per call.
//! A nonzero default is merged on demand so it never expands to a dense matrix.
use std::collections::HashMap;
type Result<T> = std::result::Result<T, &'static str>;
const INVALID: &str = "蒙皮权重或网格数据无效";

fn take<'a>(data: &mut &'a [f64], len: usize) -> Result<&'a [f64]> {
    let (v, rest) = data.split_at_checked(len).ok_or(INVALID)?;
    *data = rest;
    Ok(v)
}

// Coincident vertices inside one primitive share one ordered neighbor set.
pub fn adjacent(mut data: &[f64], n: usize) -> Result<Vec<u8>> {
    let mut index = HashMap::new();
    let mut groups = Vec::with_capacity(n);
    for p in take(&mut data, n.checked_mul(3).ok_or(INVALID)?)?.chunks_exact(3) {
        let key = [p[0], p[1], p[2]].map(|x| if x == 0. { 0 } else { x.to_bits() });
        let id = index.len();
        groups.push(*index.entry(key).or_insert(id));
    }
    let mut links = vec![Vec::new(); index.len()];
    if data.len() % 3 != 0 {
        return Err(INVALID);
    }
    for face in data.chunks_exact(3) {
        for &a in face {
            let list = &mut links[*groups.get(a as usize).ok_or(INVALID)?];
            for &b in face {
                if a != b && !list.contains(&(b as u32)) {
                    list.push(b as u32);
                }
            }
        }
    }
    pack_links(groups.into_iter(), links)
}

fn pack_links(
    groups: impl ExactSizeIterator<Item = usize>,
    links: Vec<Vec<u32>>,
) -> Result<Vec<u8>> {
    let mut bytes = b"SKW1".to_vec();
    let mut cursor = 0u32;
    let offsets: Vec<_> = links
        .iter()
        .map(|list| {
            let start = cursor;
            cursor += 1 + list.len() as u32;
            start
        })
        .collect();
    bytes.reserve(4 * (groups.len() + cursor as usize));
    for g in groups {
        bytes.extend(offsets[g].to_le_bytes());
    }
    for list in &links {
        bytes.extend((list.len() as u32).to_le_bytes());
        for i in list {
            bytes.extend(i.to_le_bytes());
        }
    }
    Ok(bytes)
}

// Brush flood fill follows triangle edges and a link to the first vertex on
// each seam, including seams across primitives. Preserve Set insertion order
// for the smoothing sum. This differs from the merged groups in adjacent().
fn brush_links(mut data: &[f64], n: usize) -> Result<Vec<u8>> {
    let xyz = take(&mut data, n.checked_mul(3).ok_or(INVALID)?)?;
    let mut first = HashMap::with_capacity(n);
    let seams: Vec<_> = xyz
        .chunks_exact(3)
        .enumerate()
        .map(|(i, p)| {
            let key = [p[0], p[1], p[2]].map(|x| if x == 0. { 0 } else { x.to_bits() });
            *first.entry(key).or_insert(i)
        })
        .collect();
    drop(first);

    let mut links = vec![Vec::new(); n];
    let mut start = 0;
    while !data.is_empty() {
        let h = take(&mut data, 2)?;
        let end = h[0] as usize;
        let indices = take(&mut data, h[1] as usize)?;
        if end < start || end > n || indices.len() % 3 != 0 {
            return Err(INVALID);
        }
        for i in start..end {
            let j = seams[i];
            if j != i {
                links[i].push(j as u32);
                links[j].push(i as u32);
            }
        }
        for face in indices.chunks_exact(3) {
            for &a in face {
                let i = a as usize;
                if !(start..end).contains(&i) || i as f64 != a {
                    return Err(INVALID);
                }
                for &b in face {
                    if b != a {
                        links[i].push(b as u32);
                    }
                }
            }
        }
        start = end;
    }
    if start != n {
        return Err(INVALID);
    }
    // One stamp per vertex keeps duplicate removal linear even at high valence.
    let mut seen = seams;
    seen.fill(usize::MAX);
    for (i, list) in links.iter_mut().enumerate() {
        list.retain(|&j| std::mem::replace(&mut seen[j as usize], i) != i);
    }
    pack_links(0..n, links)
}

// Transpose a brush's active bindings once in bone order. Dense rows cover
// nonzero defaults and the painting bone, which can gain new influences
// before a mirrored stroke is normalized.
fn brush_influences(mut data: &[f64], n: usize, bones: usize) -> Result<Vec<u8>> {
    let mut links = vec![Vec::new(); n];
    for bone in 0..bones {
        let count = take(&mut data, 1)?[0];
        if count == -1. {
            for row in &mut links {
                row.push(bone as u32);
            }
        } else {
            for &vertex in take(&mut data, count as usize)? {
                // A saved binding can outlive a topology change.
                if let Some(row) = links.get_mut(vertex as usize) {
                    row.push(bone as u32);
                }
            }
        }
    }
    if !data.is_empty() {
        return Err(INVALID);
    }
    pack_links(0..n, links)
}

type Pair = (usize, f64);
#[derive(Default)]
struct Weights {
    defaults: Vec<Pair>,
    rows: HashMap<usize, Vec<Pair>>,
}
impl Weights {
    fn visit(&self, i: usize, mut f: impl FnMut(usize, f64)) {
        let mut defaults = self.defaults.as_slice();
        if let Some(row) = self.rows.get(&i) {
            for &(id, w) in row {
                while let Some(&(k, d)) = defaults.first() {
                    if k > id {
                        break;
                    }
                    defaults = &defaults[1..];
                    if k < id {
                        f(k, d);
                    }
                }
                if w > 0. {
                    f(id, w);
                }
            }
        }
        for &(id, w) in defaults {
            f(id, w);
        }
    }
}

fn emit(out: &mut Vec<u8>, i: usize, id: usize, w: f64, cap: usize) -> Result<()> {
    if out.len() / 16 >= cap {
        return Err("权重数量超出工程限制");
    }
    out.extend((i as u32).to_le_bytes());
    out.extend((id as u32).to_le_bytes());
    out.extend(w.to_le_bytes());
    Ok(())
}

pub fn process(mut data: &[f64], action: u32, n: usize, bones: usize) -> Result<Vec<u8>> {
    if action == 0 {
        return adjacent(data, n);
    }
    if action == 6 {
        return brush_links(data, n);
    }
    if action == 7 {
        return brush_influences(data, n, bones);
    }
    let header = take(&mut data, 4)?;
    let (threshold, limit, cap, offset) = (
        header[0],
        header[1] as usize,
        header[2] as usize,
        header[3] as usize,
    );
    let mut free = Weights::default();
    let mut locked = Weights::default();
    for id in 0..bones {
        let h = take(&mut data, 3)?;
        let dst = if h[0] == 1. { &mut locked } else { &mut free };
        if h[1] > 0. {
            dst.defaults.push((id, h[1]));
        }
        for p in take(&mut data, (h[2] as usize).checked_mul(2).ok_or(INVALID)?)?.chunks_exact(2) {
            dst.rows.entry(p[0] as usize).or_default().push((id, p[1]));
        }
    }
    let mut out = b"SKW1".to_vec();
    let mut values = Vec::new();
    let mut sums = vec![0.; bones];
    let mut ids = Vec::new();
    let table = if action == 3 {
        take(&mut data, n)?
    } else {
        &[]
    };
    for i in 0..n {
        let mut budget = 1.;
        let mut used = 0;
        locked.visit(i, |_, w| {
            budget -= w;
            used += 1;
        });
        if budget < -1e-7 || action == 2 && used > limit {
            return Err("锁定权重已超出限制");
        }
        // Each projected point carries 3 source IDs and barycentric weights.
        // Keep only sparse influences and apply locks in destination space.
        let surface = if action == 8 {
            Some(take(&mut data, 6)?)
        } else {
            None
        };
        let src = if action == 4 {
            take(&mut data, 1)?[0] as usize
        } else {
            i + offset
        };
        let neighbors = if action == 3 {
            let mut links = data.get(table[i] as usize..).ok_or(INVALID)?;
            let count = take(&mut links, 1)?[0] as usize;
            take(&mut links, count)?
        } else {
            &[]
        };
        if budget <= 0. {
            continue;
        }
        values.clear();
        if let Some(row) = surface {
            if row[..3]
                .iter()
                .any(|v| !v.is_finite() || *v != *v as u32 as f64)
                || row[3..].iter().any(|v| !(0.0..=1.0).contains(v))
                || (row[3..].iter().sum::<f64>() - 1.).abs() > 1e-6
            {
                return Err(INVALID);
            }
            ids.clear();
            for j in 0..3 {
                if row[j + 3] == 0. {
                    continue;
                }
                free.visit(row[j] as usize, |id, w| {
                    if sums[id] == 0. {
                        ids.push(id);
                    }
                    sums[id] += w * row[j + 3];
                });
            }
            for &id in &ids {
                values.push((id, sums[id]));
                sums[id] = 0.;
            }
            values.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
            if used > limit {
                return Err("锁定权重已超出限制");
            }
            values.truncate(limit - used);
        } else {
            free.visit(src, |id, w| values.push((id, w)));
        }
        if !neighbors.is_empty() {
            ids.clear();
            for &j in neighbors {
                free.visit(j as usize, |id, w| {
                    if sums[id] == 0. {
                        ids.push(id);
                    }
                    sums[id] += w;
                });
            }
            for (id, w) in &mut values {
                *w = (*w + sums[*id] / neighbors.len() as f64) / 2.;
                sums[*id] = 0.;
            }
            for &id in &ids {
                if sums[id] > 0. {
                    values.push((id, sums[id] / neighbors.len() as f64 / 2.));
                    sums[id] = 0.;
                }
            }
            values.sort_unstable_by_key(|p| p.0);
        }
        if action == 1 || action == 2 {
            values.sort_by(|a, b| b.1.total_cmp(&a.1));
            if action == 2 {
                values.truncate(limit - used);
            } else {
                while values.len() > 1 && values.last().unwrap().1 < threshold {
                    values.pop();
                }
            }
        }
        let sum: f64 = values.iter().map(|p| p.1).sum();
        // Export an explicit bind joint when the painted influences leave a remainder.
        if action == 5 && sum < 1. - 1e-8 {
            values.push((bones, 1. - sum));
        }
        let divisor = if action == 5 { sum.max(1.) } else { sum };
        for &(id, w) in &values {
            emit(&mut out, i, id, (w / divisor * budget).min(1.), cap)?;
        }
    }
    if action != 3 && !data.is_empty() {
        return Err(INVALID);
    }
    Ok(out)
}
