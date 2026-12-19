//! Immutable WebGL playback tables. Only coefficients and indices cross
//! the boundary; the GPU applies the current morphs, transforms and normals.
use super::connectivity;
use std::collections::HashMap;

type UV = [f32; 2];
type Row = [f32; 4];
type Tri = [usize; 3];
const EXACT: usize = 1 << 24; // largest consecutive integer in a float texture
const MAX_FAN: usize = 192;

#[derive(Default)]
struct Tables {
    source: Vec<Row>,
    influence: Vec<Row>,
    range: Vec<UV>,
    weights: Vec<UV>,
    vertex: Vec<Row>,
    adjacent: Vec<UV>,
    uv: Vec<UV>,
    index: Vec<u32>,
}

fn write<const N: usize>(out: &mut Vec<u8>, values: &[[f32; N]]) {
    out.extend_from_slice(&((values.len() * N) as u32).to_le_bytes());
    for x in values.iter().flatten() {
        out.extend_from_slice(&x.to_le_bytes());
    }
}
impl Tables {
    fn pack(self) -> Vec<u8> {
        let mut out = Vec::new();
        write(&mut out, &self.source);
        write(&mut out, &self.influence);
        write(&mut out, &self.range);
        write(&mut out, &self.weights);
        write(&mut out, &self.vertex);
        write(&mut out, &self.adjacent);
        write(&mut out, &self.uv);
        out.extend_from_slice(&(self.index.len() as u32).to_le_bytes());
        for id in self.index {
            out.extend_from_slice(&id.to_le_bytes());
        }
        out
    }

    // Only weld vertices whose entire deformation agrees. Touching surfaces
    // with different joints or corrective shapes must be free to separate.
    fn skin(
        &mut self,
        src: &[[f64; 5]],
        bones: &[[f64; 18]],
        edits: &[[f64; 2]],
        deltas: &[[f64; 5]],
        smooth: bool,
    ) -> Option<Vec<usize>> {
        let mut jobs = vec![Vec::<Row>::new(); src.len()];
        for &[i, s, x, y, z] in deltas {
            jobs.get_mut(i as usize)?
                .push([x as f32, y as f32, z as f32, s as f32]);
        }
        let split: Vec<_> = jobs.iter().map(Vec::len).collect();
        let mut start = 0;
        for (bone, m) in bones.iter().enumerate() {
            // Dense default weights use the exact CPU path, including explicit zeros.
            if m[16] != 0. {
                return None;
            }
            let end = m[17] as usize;
            for &[i, w] in edits.get(start..end)? {
                if w < 0. {
                    return None;
                }
                if w > 0. {
                    jobs.get_mut(i as usize)?
                        .push([w as f32, 0., 0., bone as f32]);
                }
            }
            start = end;
        }
        if start != edits.len() {
            return None;
        }
        let mut reps = HashMap::new();
        let mut ids = Vec::with_capacity(src.len());
        for (i, rows) in jobs.into_iter().enumerate() {
            if rows.len() > MAX_FAN {
                return None;
            }
            let p = src[i];
            let pos = [p[0] as f32, p[1] as f32, p[2] as f32, 1.];
            let id = if smooth {
                let mut key = vec![split[i] as u32];
                key.extend(pos.iter().chain(rows.iter().flatten()).map(|&x| {
                    if x == 0. {
                        0
                    } else {
                        x.to_bits()
                    }
                }));
                *reps.entry(key).or_insert(i)
            } else {
                i
            };
            ids.push(id);
            let from = self.influence.len();
            self.influence.extend(rows);
            self.source.push(pos);
            self.source.push([
                from as f32,
                (from + split[i]) as f32,
                self.influence.len() as f32,
                0.,
            ]);
        }
        (self.influence.len() < EXACT).then_some(ids)
    }

    fn stencil(&mut self, terms: impl IntoIterator<Item = (usize, f64)>) -> Option<()> {
        let start = self.weights.len();
        for (v, w) in terms {
            if w != 0. {
                self.weights.push([v as f32, w as f32]);
            }
        }
        let end = self.weights.len();
        if end >= EXACT || end - start > MAX_FAN {
            return None;
        }
        self.range.push([start as f32, end as f32]);
        Some(())
    }

    // Expand the same uncreased Catmull-Clark rules as refine_points.
    // All terms reference the skinned cage, so one GPU pass suffices.
    fn subdivide(&mut self, n: usize, tris: &[Tri], uv: &[UV]) -> Option<(Vec<u32>, Vec<UV>)> {
        let plan = connectivity(tris);
        let mut faces = vec![Vec::new(); n];
        let mut edges = vec![Vec::new(); n];
        let mut centers = vec![Vec::new(); plan.edges.len()];
        for (f, t) in tris.iter().enumerate() {
            for (j, &a) in t.iter().enumerate() {
                faces[a].push(f);
                centers[plan.sides[f * 3 + j]].push(f);
            }
        }
        for &(a, b, k) in &plan.edges {
            edges[a].push((b, k));
            edges[b].push((a, k));
        }
        for i in 0..n {
            let rim: Vec<_> = edges[i].iter().filter(|e| e.1 == 1).map(|e| e.0).collect();
            let count = faces[i].len();
            if edges[i].iter().any(|e| e.1 > 2) {
                self.stencil([(i, 1.)])?;
            } else if rim.len() == 2 {
                self.stencil([(i, 0.75), (rim[0], 0.125), (rim[1], 0.125)])?;
            } else if rim.is_empty() && count >= 3 && edges[i].len() == count {
                let k = count as f64;
                let mut terms = vec![(i, (k - 2.) / k)];
                for &f in &faces[i] {
                    terms.extend(tris[f].map(|x| (x, 1. / (3. * k * k))));
                }
                for &(v, _) in &edges[i] {
                    terms.push((v, 1. / (k * k)));
                }
                self.stencil(terms)?;
            } else {
                self.stencil([(i, 1.)])?;
            }
        }
        for t in tris {
            self.stencil(t.map(|x| (x, 1. / 3.)))?;
        }
        for (j, &(a, b, k)) in plan.edges.iter().enumerate() {
            if k == 2 {
                let mut terms = vec![(a, 0.25), (b, 0.25)];
                for &f in &centers[j] {
                    terms.extend(tris[f].map(|v| (v, 1. / 12.)));
                }
                self.stencil(terms)?;
            } else {
                self.stencil([(a, 0.5), (b, 0.5)])?;
            }
        }
        let mut points = Vec::with_capacity(tris.len() * 18);
        let mut coords = Vec::with_capacity(tris.len() * 18);
        for (f, t) in tris.iter().enumerate() {
            let edge = |j| n + tris.len() + plan.sides[f * 3 + j];
            let tex = &uv[f * 3..f * 3 + 3];
            let center = std::array::from_fn(|k| {
                ((tex[0][k] as f64 + tex[1][k] as f64 + tex[2][k] as f64) / 3.) as f32
            });
            for j in 0..3 {
                let prev = (j + 2) % 3;
                let mid = |b: usize| std::array::from_fn(|k| (tex[j][k] + tex[b][k]) * 0.5);
                let ids = [t[j], edge(j), n + f, edge(prev)];
                let attr = [tex[j], mid((j + 1) % 3), center, mid(prev)];
                for k in [0, 1, 2, 0, 2, 3] {
                    points.push(ids[k] as u32);
                    coords.push(attr[k]);
                }
            }
        }
        Some((points, coords))
    }

    fn draw(&mut self, points: &[u32], uv: &[UV], roots: &[usize], original: bool) -> Option<()> {
        let mut spans = vec![[0usize; 2]; roots.len().max(self.source.len() / 2)];
        for &r in roots {
            spans[r][1] += 1;
        }
        let mut at = 0;
        for span in &mut spans {
            if span[1] > MAX_FAN {
                return None;
            }
            let count = span[1];
            *span = [at, at];
            at += count;
        }
        self.adjacent.resize(at, [0.; 2]);
        let mut seen = HashMap::new();
        for (i, &r) in roots.iter().enumerate() {
            let f = i - i % 3;
            self.adjacent[spans[r][1]] = [
                points[f + (i + 1) % 3] as f32,
                points[f + (i + 2) % 3] as f32,
            ];
            spans[r][1] += 1;
        }
        if original {
            for (i, s) in spans.iter().take(self.source.len() / 2).enumerate() {
                self.vertex.push([i as f32, s[0] as f32, s[1] as f32, 0.]);
            }
            return Some(());
        }
        for (i, &r) in roots.iter().enumerate() {
            let key = (r, uv[i].map(f32::to_bits));
            let id = *seen.entry(key).or_insert_with(|| {
                let id = self.vertex.len() as u32;
                self.vertex
                    .push([points[i] as f32, spans[r][0] as f32, spans[r][1] as f32, 0.]);
                self.uv.push(uv[i]);
                id
            });
            self.index.push(id);
        }
        Some(())
    }
}

pub(crate) fn build(
    data: &[f64],
    n: usize,
    count: usize,
    bones: usize,
    edits: usize,
    mode: u32,
) -> Option<Vec<u8>> {
    if n == 0
        || count == 0
        || count % 3 != 0
        || mode > 2
        || count >= EXACT / 6
        || n >= EXACT / 6
        || !data.iter().all(|v| v.is_finite())
    {
        return None;
    }
    let (src, data) = data.split_at_checked(n.checked_mul(5)?)?;
    let (indices, data) = data.split_at_checked(count)?;
    let (m, data) = data.split_at_checked(bones.checked_mul(18)?)?;
    let (weights, deltas) = data.split_at_checked(edits.checked_mul(2)?)?;
    if deltas.len() % 5 != 0 {
        return None;
    }
    let src = src.as_chunks::<5>().0;
    let mut tables = Tables::default();
    let ids = tables.skin(
        src,
        m.as_chunks().0,
        weights.as_chunks().0,
        deltas.as_chunks().0,
        mode != 0,
    )?;
    let mut points = Vec::with_capacity(count);
    let mut uv = Vec::with_capacity(count);
    for &v in indices {
        let i = v as usize;
        points.push(*ids.get(i)? as u32);
        uv.push([src[i][3] as f32, src[i][4] as f32]);
    }
    if mode == 2 {
        let tris: Vec<_> = points
            .as_chunks::<3>()
            .0
            .iter()
            .map(|row| row.map(|i| i as usize))
            .collect();
        (points, uv) = tables.subdivide(n, &tris, &uv)?;
    }
    if mode == 0 {
        let roots: Vec<_> = points.iter().map(|&x| x as usize).collect();
        tables.draw(&points, &uv, &roots, true)?;
    } else {
        // Normalize aliases to first-corner IDs for the shared fan solver.
        let mut first = vec![u32::MAX; n.max(tables.range.len())];
        let keys = points
            .iter()
            .enumerate()
            .map(|(i, &v)| {
                let id = &mut first[v as usize];
                if *id == u32::MAX {
                    *id = i as u32;
                }
                *id
            })
            .collect();
        crate::mesh_shading::smooth_fans::with_roots(keys, |roots| {
            tables.draw(&points, &uv, roots, false)
        })?;
    }
    Some(tables.pack())
}
