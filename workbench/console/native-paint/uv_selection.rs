//! Even-odd rasterization of UV selection regions.

use std::slice::{from_raw_parts, from_raw_parts_mut};

type Point = [f64; 2];

struct Edge {
    start: Point,
    end: Point,
}

#[repr(C)]
pub struct SelectionFrame {
    raster: usize,
    origin_x: usize,
    origin_y: usize,
    left: usize,
    right: usize,
    top: usize,
    bottom: usize,
}

impl SelectionFrame {
    fn row_at(&self, v: f64) -> isize {
        self.raster as isize - (v * self.raster as f64 - 0.5).ceil() as isize - self.origin_y as isize
    }

    fn column_at(&self, u: f64) -> usize {
        let column = (u * self.raster as f64 - 0.5).ceil() as isize - self.origin_x as isize;
        column.clamp(self.left as isize, self.right as isize) as usize - self.left
    }

    fn rasterize(&self, edges: &[Edge], crossings: &mut Vec<f64>, output: &mut [u8]) {
        let (min_v, max_v) = edges.iter().fold((f64::INFINITY, f64::NEG_INFINITY), |(low, high), edge| {
            (low.min(edge.start[1]), high.max(edge.start[1]))
        });
        let start = self.row_at(max_v).max(self.top as isize);
        let stop = self.row_at(min_v).min(self.bottom as isize);
        let width = self.right - self.left;
        for row in start..stop {
            let v = 1.0 - ((row as usize + self.origin_y) as f64 + 0.5) / self.raster as f64;
            crossings.clear();
            for edge in edges {
                let [x, y] = edge.start;
                let [next_x, next_y] = edge.end;
                if (y > v) != (next_y > v) {
                    crossings.push(x + (v - y) * (next_x - x) / (next_y - y));
                }
            }
            crossings.sort_unstable_by(f64::total_cmp);
            let offset = (row as usize - self.top) * width;
            let pixels = &mut output[offset..offset + width];
            // Each region pairs its own crossings, so holes are respected
            // within a region and overlapping regions are combined by union.
            for span in crossings.chunks_exact(2) {
                pixels[self.column_at(span[0])..self.column_at(span[1])].fill(1);
            }
        }
    }
}

/// Rasterize polygon rings into an existing selection tile.
///
/// # Safety
/// Vertices has vertex_count aligned points with finite normalized coordinates.
/// Rings has ring_count + 1 ascending vertex offsets. Regions has region_count
/// + 1 ascending ring offsets. Each ring and region is nonempty. Output is
/// independently writable, zero-initialized, and sized to the frame's area.
#[no_mangle]
pub unsafe extern "C" fn arachne_raster_uv_regions_v1(
    frame: &SelectionFrame, vertices: *const Point, vertex_count: usize,
    rings: *const usize, ring_count: usize, regions: *const usize, region_count: usize,
    output: *mut u8,
) {
    let (vertices, rings, regions, output) = unsafe {
        (from_raw_parts(vertices, vertex_count), from_raw_parts(rings, ring_count + 1),
         from_raw_parts(regions, region_count + 1),
         from_raw_parts_mut(output, (frame.right - frame.left) * (frame.bottom - frame.top)))
    };
    let mut edges = Vec::new();
    let mut crossings = Vec::new();
    for region in regions.windows(2) {
        edges.clear();
        for ring in rings[region[0]..=region[1]].windows(2) {
            let points = &vertices[ring[0]..ring[1]];
            for (&start, &end) in points.iter().zip(points.iter().cycle().skip(1)) {
                edges.push(Edge { start, end });
            }
        }
        frame.rasterize(&edges, &mut crossings, output);
    }
}
