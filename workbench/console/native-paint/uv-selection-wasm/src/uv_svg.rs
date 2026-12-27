//! Export each chart as editable pen trails. Split an Euler tour at virtual
//! edges incident to odd-degree vertices, so each real edge appears once.
//! Never join two UV charts just because their coordinates happen to match.
use crate::pen_path::MAX_PATH_ANCHORS;
use std::collections::HashMap;
use std::fmt::Write;

type Point = [f64; 2];
type Edge = [Point; 2];

fn clip([a, b]: Edge, size: Point) -> Option<(Edge, [bool; 2])> {
    let (mut start, mut end): (f64, f64) = (0., 1.);
    for i in 0..2 {
        let d = b[i] - a[i];
        if d == 0. {
            if !(0.0..=size[i]).contains(&a[i]) {
                return None;
            }
        } else {
            let (u, v) = (-a[i] / d, (size[i] - a[i]) / d);
            start = start.max(u.min(v));
            end = end.min(u.max(v));
        }
    }
    if end <= start {
        return None;
    }
    let at = |t: f64| [0, 1].map(|i| (a[i] + t * (b[i] - a[i])).clamp(0., size[i]));
    let points = [at(start), at(end)];
    (points[0] != points[1]).then_some((points, [start > 0., end < 1.]))
}

#[derive(Default)]
struct Vertex {
    island: u32,
    point: Point,
    edges: Vec<(usize, usize)>,
}

fn connect(graph: &mut [Vertex], a: usize, b: usize, id: usize) {
    graph[a].edges.push((b, id));
    graph[b].edges.push((a, id));
}

// Keep each emitted path within the drawing editor's anchor capacity.
// Long trails share just their split vertex. Short rings stay closed.
fn write_paths(out: &mut String, graph: &[Vertex], mut trail: &[usize], number: &mut usize) {
    while trail.len() > 1 {
        let n = trail.len().min(MAX_PATH_ANCHORS);
        let closed = n >= 4 && trail[0] == trail[n - 1];
        let island = graph[trail[0]].island as u64 + 1;
        *number += 1;
        write!(out, "<path id=\"UV-{island}-{number}\" d=\"M").unwrap();
        for (i, &v) in trail[..n - usize::from(closed)].iter().enumerate() {
            let [x, y] = graph[v].point;
            if i != 0 {
                out.push('L');
            }
            write!(out, "{x:.4} {y:.4}").unwrap();
        }
        if closed {
            out.push('Z');
        }
        out.push_str("\"/>\n");
        trail = &trail[n - 1..];
    }
}

fn trails(mut graph: Vec<Vertex>, mut count: usize, mut number: usize) -> String {
    for v in 1..graph.len() {
        if graph[v].edges.len() % 2 != 0 {
            connect(&mut graph, 0, v, count);
            count += 1;
        }
    }
    let mut taken = vec![false; count];
    let (mut out, mut stack, mut tour) = (String::new(), Vec::new(), Vec::new());
    for root in 0..graph.len() {
        if graph[root].edges.is_empty() {
            continue;
        }
        stack.push(root);
        tour.clear();
        while let Some(&v) = stack.last() {
            if let Some((next, id)) = graph[v].edges.pop() {
                if !taken[id] {
                    taken[id] = true;
                    stack.push(next);
                }
            } else {
                tour.push(v);
                stack.pop();
            }
        }
        for segment in tour.split(|&v| v == 0) {
            write_paths(&mut out, &graph, segment, &mut number);
        }
    }
    out
}

// Per edge: three little-endian u32 IDs, then the four f32 positions in
// page pixels. Chunking happens at the caller, bounding the graph's heap.
pub(super) fn paths(header: &[u8], bytes: &[u8]) -> Result<Vec<u8>, &'static str> {
    let bad = "UV 矢量线稿参数无效";
    let [width, height, offset]: [u32; 3] = serde_json::from_slice(header).map_err(|_| bad)?;
    if width == 0 || height == 0 || bytes.len() % 28 != 0 || bytes.len() / 28 > 32768 {
        return Err(bad);
    }
    let size = [width as f64, height as f64];
    let mut graph = vec![Vertex::default()]; // 0 is the virtual hub
    let mut vertices = HashMap::new();
    let mut count = 0;
    for row in bytes.chunks_exact(28) {
        let read = |i: usize| u32::from_le_bytes(row[i..i + 4].try_into().unwrap());
        let island = read(0);
        let point = |i| {
            [
                f32::from_bits(read(i)) as f64,
                f32::from_bits(read(i + 4)) as f64,
            ]
        };
        let edge = [point(12), point(20)];
        if edge.iter().flatten().any(|v| !v.is_finite()) {
            return Err(bad);
        }
        let Some((points, cut)) = clip(edge, size) else {
            continue;
        };
        let [a, b] = [0, 1].map(|j| {
            let mut add = || {
                let v = graph.len();
                graph.push(Vertex {
                    island,
                    point: points[j],
                    edges: vec![],
                });
                v
            };
            // A clipped endpoint belongs to this segment only.
            if cut[j] {
                add()
            } else {
                *vertices
                    .entry((island, read(4 + j * 4)))
                    .or_insert_with(add)
            }
        });
        if a != b {
            connect(&mut graph, a, b, count);
            count += 1;
        }
    }
    Ok(trails(graph, count, offset as usize).into_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn emit(edges: &[(u32, u32, u32, [f32; 4])]) -> String {
        let mut bytes = vec![];
        for &(island, a, b, points) in edges {
            for k in [island, a, b] {
                bytes.extend(k.to_le_bytes());
            }
            for x in points {
                bytes.extend(x.to_le_bytes());
            }
        }
        String::from_utf8(paths(b"[1024,512,0]", &bytes).unwrap()).unwrap()
    }
    #[test]
    fn clipped_edges_do_not_connect_across_the_page_border() {
        let result = emit(&[
            (0, 0, 1, [-10., 12., 1040., 12.]),
            (0, 0, 2, [-10., 12., 50., 72.]),
            (0, 3, 4, [50., 513., 55., 550.]),
        ]);
        assert_eq!(result.matches("<path ").count(), 2);
        assert!(result.contains("1024.0000 12.0000"));
        assert!(result.contains("0.0000 22.0000"));
    }
    #[test]
    fn same_coordinates_in_two_charts_do_not_weld() {
        let mut edges = vec![];
        for island in [0, 1] {
            edges.extend([
                (island, 0, 1, [0., 0., 3., 0.]),
                (island, 1, 2, [3., 0., 3., 4.]),
                (island, 0, 2, [0., 0., 3., 4.]),
            ]);
        }
        let out = emit(&edges);
        assert_eq!(out.matches('Z').count(), 2);
        assert_eq!(out.matches('L').count(), 4);
    }
    #[test]
    fn junctions_do_not_create_extra_edges() {
        let out = emit(&[
            (1, 0, 1, [0., 3., 2., 3.]),
            (1, 1, 2, [2., 3., 7., 3.]),
            (1, 1, 3, [2., 3., 2., 6.]),
        ]);
        assert_eq!(out.matches('M').count(), 2);
        assert_eq!(out.matches('L').count(), 3);
        assert_eq!(out.matches('Z').count(), 0);
    }
    #[test]
    fn editing_limit_splits_long_paths_without_losing_or_repeating_edges() {
        let edges = (0..600)
            .map(|i| (0, i, i + 1, [i as f32, 0., (i + 1) as f32, 0.]))
            .collect::<Vec<_>>();
        let out = emit(&edges);
        assert_eq!(out.matches('L').count(), 600);
        assert_eq!(out.matches('M').count(), 3);
    }
}
