//! Supersampled polygon coverage for pen paths.
//!
//! The endpoint and rounding rules follow Pillow's filled polygon rasterizer
//! to preserve the affected pixels of existing documents. See THIRD_PARTY.md.
//! Copyright (c) 1996-2006 Fredrik Lundh
//! Copyright (c) 1997-2006 Secret Labs AB

use std::slice::{from_raw_parts, from_raw_parts_mut};

const SCALE: usize = 4;
const ROWS_PER_STRIP: usize = 128;
const SUBPIXEL_COVERAGE: [u16; 5] = [0, 64, 128, 191, 255];

struct Edge {
    anchor: [i32; 2],
    first: i32,
    last: i32,
    slope: f32,
}

impl Edge {
    fn new(a: [i32; 2], b: [i32; 2]) -> Self {
        let (first, last) = (a[1].min(b[1]), a[1].max(b[1]));
        Self {
            anchor: a, first, last,
            slope: if first == last { 0.0 } else { (b[0] - a[0]) as f32 / (b[1] - a[1]) as f32 },
        }
    }

    fn x(&self, row: i32) -> f32 {
        let rise = (row - self.anchor[1]) as f32;
        let origin = self.anchor[0] as f32;
        if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
            rise.mul_add(self.slope, origin)
        } else {
            rise * self.slope + origin
        }
    }

    fn endpoint(&self, row: i32) -> bool {
        row == self.first || row == self.last
    }
}

fn corner_x<'a>(edge: &Edge, neighbors: impl Iterator<Item = &'a Edge>, row: i32, x: f32) -> f32 {
    let next_row = if row == edge.last { row - 1 } else { row + 1 };
    for other in neighbors {
        if other.slope == 0.0 || !other.endpoint(row) || other.x(row).round() != x.round()
            || !(other.first..=other.last).contains(&next_row)
        {
            continue;
        }
        let (a, b) = (edge.x(next_row), other.x(next_row));
        if x > a + 1.0 && x > b + 1.0 {
            return a.max(b).round() + 1.0;
        }
        if x < a - 1.0 && x < b - 1.0 {
            return a.min(b).round() - 1.0;
        }
        break;
    }
    x
}

fn span(x0: i32, x1: i32, width: usize) -> Option<(usize, usize)> {
    let left = x0.max(0) as usize;
    let right = (x1 + 1).clamp(0, width as i32) as usize;
    (left < right).then_some((left, right))
}

fn rounded_span(pair: &[f32], width: usize) -> Option<(usize, usize)> {
    let first = (pair[0].abs() + 0.5).floor().copysign(pair[0]) as i32;
    let last = (pair[1].abs() - 0.5).ceil().copysign(pair[1]) as i32;
    span(first, last, width)
}

/// Fill the four ordered edges of a wide line segment into the coverage grid.
pub(crate) fn fill_quad(
    vertices: [[i32; 2]; 4], pixels: &mut [u8], [width, height]: [usize; 2],
) {
    let edges = std::array::from_fn::<_, 4, _>(|i| Edge::new(vertices[i], vertices[(i + 1) % 4]));
    let first = vertices.into_iter().map(|point| point[1]).min().unwrap().max(0);
    let last = vertices.into_iter().map(|point| point[1]).max().unwrap().min(height as i32);
    for y in first..=last.min(height as i32 - 1) {
        let row = &mut pixels[y as usize * width..(y as usize + 1) * width];
        let mut crossings = [0.0; 8];
        let mut count = 0;
        for (i, edge) in edges.iter().enumerate() {
            if !(edge.first..=edge.last).contains(&y) { continue; }
            if edge.first == edge.last {
                let a = vertices[i][0];
                let b = vertices[(i + 1) % 4][0];
                if let Some((left, right)) = span(a.min(b), a.max(b), width) {
                    row[left..right].fill(255);
                }
                continue;
            }
            let x = edge.x(y);
            if edge.last == y && y < last {
                crossings[count..count + 2].fill(x);
                count += 2;
            } else {
                crossings[count] = if edge.slope != 0.0 && edge.endpoint(y) {
                    corner_x(edge, edges[..i].iter(), y, x)
                } else { x };
                count += 1;
            }
        }
        crossings[..count].sort_unstable_by(f32::total_cmp);
        for pair in crossings[..count].chunks_exact(2) {
            if let Some((left, right)) = rounded_span(pair, width) {
                row[left..right].fill(255);
            }
        }
    }
}

fn cover_span(row: &mut [u8], left: usize, right: usize) {
    let (first, last) = (left / SCALE, (right - 1) / SCALE);
    if first == last {
        row[first] += (right - left) as u8;
    } else {
        row[first] += (SCALE - left % SCALE) as u8;
        row[first + 1..last].fill(SCALE as u8);
        row[last] += (right - last * SCALE) as u8;
    }
}

fn rasterize_strip(points: &[[f64; 2]], output: &mut [u8], side: usize, top: usize) {
    let height = output.len() / side * SCALE;
    let width = side * SCALE;
    // Truncate after rebasing y. A fractional vertex above a strip
    // contributes a different integer coordinate than one below it.
    let origin = (top * SCALE) as f64;
    let integer = |[x, y]: [f64; 2]| [x as i32, (y - origin) as i32];
    let mut bottom = 0;
    let mut edges = Vec::new();
    let mut starts = Vec::new();
    let mut horizontals = Vec::new();
    for (i, (&a, &b)) in points.iter().zip(points.iter().cycle().skip(1)).enumerate() {
        let (a, b) = (integer(a), integer(b));
        if i + 1 == points.len() && a == b {
            continue;
        }
        let (first, last) = (a[1].min(b[1]), a[1].max(b[1]));
        bottom = bottom.max(last.min(height as i32));
        if last < 0 || first >= height as i32 {
            continue;
        }
        if first == last {
            if let Some(run) = span(a[0].min(b[0]), a[0].max(b[0]), width) {
                horizontals.push((first, run));
            }
        } else {
            starts.push((first.max(0), edges.len()));
            edges.push(Edge::new(a, b));
        }
    }
    starts.sort_unstable();
    horizontals.sort_unstable();
    let mut starts = starts.into_iter().peekable();
    let mut horizontals = horizontals.into_iter().peekable();
    let mut active: Vec<usize> = Vec::new();
    let mut intersections = Vec::new();
    let mut spans = Vec::new();
    let mut counts = vec![0_u8; side];
    let mut vertical = vec![0_u16; side];
    for (y, result) in output.chunks_exact_mut(side).enumerate() {
        vertical.fill(0);
        for subpixel in 0..SCALE {
            let row = (y * SCALE + subpixel) as i32;
            active.retain(|&i| edges[i].last >= row);
            while starts.peek().is_some_and(|&(first, _)| first == row) {
                let (_, i) = starts.next().unwrap();
                active.insert(active.partition_point(|&existing| existing < i), i);
            }
            intersections.clear();
            for (index, &i) in active.iter().enumerate() {
                let edge = &edges[i];
                let x = edge.x(row);
                if edge.last == row && row < bottom {
                    // Repeat the ending intersection to keep the scanline pairing.
                    intersections.extend([x, x]);
                } else {
                    let x = if edge.slope != 0.0 && edge.endpoint(row) {
                        corner_x(edge, active[..index].iter().map(|&j| &edges[j]), row, x)
                    } else {
                        x
                    };
                    intersections.push(x);
                }
            }
            intersections.sort_unstable_by(f32::total_cmp);
            spans.clear();
            for pair in intersections.chunks_exact(2) {
                if let Some(run) = rounded_span(pair, width) {
                    spans.push(run);
                }
            }
            while horizontals.peek().is_some_and(|&(y, _)| y == row) {
                spans.push(horizontals.next().unwrap().1);
            }
            if spans.is_empty() {
                continue;
            }
            spans.sort_unstable();
            counts.fill(0);
            let mut run = spans[0];
            for &(left, right) in &spans[1..] {
                if left <= run.1 {
                    run.1 = run.1.max(right);
                } else {
                    cover_span(&mut counts, run.0, run.1);
                    run = (left, right);
                }
            }
            cover_span(&mut counts, run.0, run.1);
            for (sum, &count) in vertical.iter_mut().zip(&counts) {
                *sum += SUBPIXEL_COVERAGE[count as usize];
            }
        }
        for (value, &sum) in result.iter_mut().zip(&vertical) {
            *value = ((sum + 2) / SCALE as u16) as u8;
        }
    }
}

/// Fill the flattened path. The output is the same coverage grid used by
/// other document selections.
///
/// # Safety
/// Vertices has count finite normalized pairs and count >= 2. Output has
/// side * side zero-initialized bytes and does not overlap vertices.
#[no_mangle]
pub unsafe extern "C" fn arachne_path_selection_v1(
    vertices: *const [f64; 2], count: usize, side: usize, output: *mut u8,
) {
    let vertices = unsafe { from_raw_parts(vertices, count) };
    let output = unsafe { from_raw_parts_mut(output, side * side) };
    fill_path(vertices, side, output);
}

pub(crate) fn fill_path(vertices: &[[f64; 2]], side: usize, output: &mut [u8]) {
    let points: Vec<_> = vertices.iter()
        .map(|&[x, y]| [x * side as f64 * SCALE as f64, y * side as f64 * SCALE as f64])
        .collect();
    let first = points.iter().map(|p| p[1]).fold(f64::INFINITY, f64::min);
    let last = points.iter().map(|p| p[1]).fold(f64::NEG_INFINITY, f64::max);
    let top = (first / SCALE as f64).floor() as usize;
    let bottom = ((last / SCALE as f64).ceil() as usize).min(side);
    if top >= bottom {
        return;
    }
    for (i, strip) in output[top * side..bottom * side].chunks_mut(ROWS_PER_STRIP * side).enumerate() {
        rasterize_strip(&points, strip, side, top + i * ROWS_PER_STRIP);
    }
}
