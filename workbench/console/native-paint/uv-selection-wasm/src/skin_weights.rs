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
        free.visit(src, |id, w| values.push((id, w)));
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
