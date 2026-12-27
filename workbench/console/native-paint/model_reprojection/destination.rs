//! A paint texel has a single source address. Geometric correspondence
//! alone cannot detect two destination islands competing for that address.
use super::{
    patch,
    spatial::{Index, Triangle},
    Face, Labels, Point, UV,
};

type Row = [u8; 24];

fn decode(row: &Row) -> [UV; 3] {
    let values = row.as_chunks::<4>().0;
    std::array::from_fn(|i| [0, 1].map(|k| f32::from_le_bytes(values[i * 2 + k]) as f64))
}
impl Triangle for Row {
    fn points(&self) -> [Point; 3] {
        decode(self).map(|[x, y]| [x, y, 0.])
    }
}

// Match registration_surface::drawable_uv for both charts.
fn drawable(row: &Row) -> bool {
    let [a, b, c] = decode(row);
    ((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])).abs() > 1e-12
}

// Use one entry per contiguous span, rather than adding several machine
// words to every face just to locate a failed transfer.
pub(super) struct Run {
    start: usize,
    node: usize,
    primitive: usize,
    first: usize,
}
impl Run {
    pub(super) fn new(start: usize, node: usize, primitive: usize, first: usize) -> Self {
        Self {
            start,
            node,
            primitive,
            first,
        }
    }
    pub(super) fn location(&self, i: usize) -> [usize; 3] {
        [self.node, self.primitive, self.first + (i - self.start)]
    }
}
#[derive(Debug, PartialEq, Eq)]
pub(super) enum Problem {
    Collapsed(usize),
    Conflict(usize, usize),
}
impl Problem {
    pub(super) fn report(&self, material: &str, runs: &[Run], labels: &Labels) -> String {
        let at = |i: usize| {
            let [node, primitive, face] =
                runs[runs.partition_point(|r| r.start <= i) - 1].location(i);
            format!("{} 图元 #{primitive} 面 #{face}", labels.name(node))
        };
        match *self {
            Self::Collapsed(i) => format!(
                "「{material}」{} 的新 UV 已退化，无法保留涂装，请重新展开该面",
                at(i)
            ),
            Self::Conflict(i, j) => format!(
                "「{material}」新 UV 重叠，{} 与 {} 对应不同的原涂装，请分开这两个 UV 区域",
                at(i),
                at(j)
            ),
        }
    }
}

pub(super) fn validate(from: &[u8], to: &[u8]) -> Option<Problem> {
    if from == to {
        return None;
    }
    let src = from.as_chunks::<24>().0;
    let dst = to.as_chunks::<24>().0;
    let mut ids = Vec::with_capacity(dst.len());
    for (i, d) in dst.iter().enumerate() {
        if drawable(d) {
            ids.push(i);
        } else if drawable(&src[i]) {
            return Some(Problem::Collapsed(i));
        }
    }
    // Instances of the same part often duplicate every transfer. Keep
    // one representative to avoid quadratic checks on coincident copies.
    ids.sort_unstable_by_key(|&i| (&dst[i], &src[i], i));
    ids.dedup_by_key(|i| (&dst[*i], &src[*i]));
    let tree = Index::subset(dst, ids);
    let face = |i: usize| Face {
        p: dst[i].points(),
        uv: decode(&src[i]),
    };
    for (i, d) in dst.iter().enumerate() {
        if &src[i] == d || !drawable(d) {
            continue;
        }
        let a = face(i);
        for j in tree.query(d) {
            if i == j || (j < i && src[j] != dst[j]) || (src[i] == src[j] && dst[i] == dst[j]) {
                continue;
            }
            if patch::conflicting_uvs(&a, &face(j)) {
                return Some(Problem::Conflict(i, j));
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    type Tri = [[f32; 2]; 3];
    const A: Tri = [[0., 0.], [0.5, 0.], [0., 0.5]];
    const B: Tri = [[1., 1.], [0.5, 1.], [1., 0.5]];
    fn bytes(ts: &[Tri]) -> Vec<u8> {
        ts.iter()
            .flatten()
            .flatten()
            .flat_map(|x| x.to_le_bytes())
            .collect()
    }
    #[test]
    fn shared_paint_is_safe_only_when_sources_agree() {
        let flip = |[a, b, c]: Tri| [c, b, a];
        let check = |old: Tri, new: Tri| validate(&bytes(&[A, old]), &bytes(&[A, new]));
        assert_eq!(check(B, A), Some(Problem::Conflict(1, 0)));
        assert_eq!(check(B, flip(A)), Some(Problem::Conflict(1, 0)));
        assert_eq!(
            check(B, A.map(|[x, y]| [x + 0.1, y])),
            Some(Problem::Conflict(1, 0))
        );
        assert_eq!(check(B, [[0., 0.]; 3]), Some(Problem::Collapsed(1)));
        assert_eq!(
            check(B, [[0., 0.], [1e-7, 0.], [0., 1e-7]]),
            Some(Problem::Collapsed(1))
        );
        assert_eq!(check(flip(A), flip(A)), None);
        assert_eq!(validate(&bytes(&[A, flip(A)]), &bytes(&[B, flip(B)])), None);
        assert_eq!(check(B, [[0.5, 0.5], [0.5, 0.], [0., 0.5]]), None);
    }
}
