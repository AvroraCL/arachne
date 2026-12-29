// Adapted from Chromove by HAREKAZE-467 (38580bf), GPL-3.0-only. See THIRD_PARTY.md.
//! Editable cubic paths in shape-layer coordinates, shared by preview and export.
use crate::pen_path::PenPath;
use crate::shapes::ShapeStyle;
use crate::uv_selection::uv_pixel_bounds;

const BINS: usize = 128;
type Point = [f64; 2];
struct Segment {
    start: Point,
    delta: Point,
    end_y: f64,
    inv_length2: f64,
    distance: f64,
    length: f64,
    left: f64,
    right: f64,
    closed: bool,
}

pub(crate) struct PathEffects {
    pub end_width: Option<f64>,
    pub stroke_end: Option<[f32; 3]>,
    pub fill_end: Option<[f32; 3]>,
    pub svg_ramp: Option<Box<[[f32; 3]; 257]>>,
    pub fill_angle: f64,
    pub mirror_x: bool,
    pub mirror_y: bool,
}

fn mix(a: [f32; 3], b: [f32; 3], t: f32) -> [f32; 3] {
    std::array::from_fn(|i| a[i] + (b[i] - a[i]) * t)
}

// SVG defaults to encoded sRGB. Convert a reusable ramp once per path,
// leaving historical linear-light fills and the inner pixel loop untouched.
pub(crate) fn svg_ramp(
    space: &str, start: [u8; 3], end: [u8; 3],
) -> Result<Box<[[f32; 3]; 257]>, &'static str> {
    let transfer = crate::transfer::WorkingTransfer::new(space);
    let srgb = crate::icc::profile_bytes("srgb")?;
    let profile = crate::icc::profile_bytes(space)?;
    let original = [start, end].map(|[r, g, b]| [r, g, b, 255]);
    let mut stops = original;
    if space != "srgb" {
        crate::icc_pixels::convert_rgba_in_place(&mut stops, profile, srgb)?;
    }
    let [a, b] = stops.map(|[r, g, b, _]| [r, g, b].map(f32::from));
    if space == "srgb" {
        return Ok(Box::new(std::array::from_fn(|i| {
            transfer.decode(mix(a, b, i as f32 / 256.).map(|v| v / 255.))
        })));
    }
    let mut pixels: [[u8; 4]; 257] = std::array::from_fn(|i| {
        let [r, g, b] = mix(a, b, i as f32 / 256.).map(|v| v.round() as u8);
        [r, g, b, 255]
    });
    crate::icc_pixels::convert_rgba_in_place(&mut pixels, srgb, profile)?;
    pixels[0] = original[0];
    pixels[256] = original[1];
    Ok(Box::new(pixels.map(|[r, g, b, _]| {
        transfer.decode([r, g, b].map(|v| f32::from(v) / 255.))
    })))
}

pub(crate) struct PathPaint {
    effects: PathEffects,
    max_radius: f64,
    fill_axis: [f64; 3],
    ink_bounds: [f64; 4],
    grid: [usize; 4],
    center: Point,
    angle: Point,
    scale: Point,
    segments: Vec<Segment>,
    rows: Vec<Vec<u32>>,
    columns: usize,
    width: f64,
    height: f64,
    aa: f64,
    pixel: Point,
    radius: f64,
    fill: Option<[f32; 3]>,
    stroke: [f32; 3],
}

fn bin(y: f64, height: f64) -> usize {
    (((y / height + 0.5) * BINS as f64) as usize).min(BINS - 1)
}

fn column(x: f64, width: f64, columns: usize) -> usize {
    (((x / width + 0.5) * columns as f64) as usize).min(columns - 1)
}

// Dense UV sheets span the entire board. With only a Y index every pixel
// tests hundreds of distant edges. A stroke cannot contribute beyond its
// padded X bounds; fills must still scan to the right to determine parity.
// Build only for dense drawings and bound duplication for long strokes.
fn index_strokes(rows: &mut Vec<Vec<u32>>, edges: &[Segment], width: f64) -> usize {
    const COLUMNS: usize = 64;
    if edges.len() < 512 || rows.iter().map(Vec::len).sum::<usize>() < BINS * 16 {
        return 1;
    }
    let mut bins = vec![Vec::new(); rows.len() * COLUMNS];
    let mut remaining = 1_048_576;
    for (y, row) in rows.iter().enumerate() {
        for &i in row {
            let edge = &edges[i as usize];
            let left = column(edge.left, width, COLUMNS);
            let right = column(edge.right, width, COLUMNS);
            let count = right - left + 1;
            if count > remaining {
                return 1;
            }
            remaining -= count;
            let first = y * COLUMNS + left;
            for bucket in &mut bins[first..first + count] {
                bucket.push(i);
            }
        }
    }
    *rows = bins;
    COLUMNS
}

impl PathPaint {
    pub(crate) fn prepare(
        grid: [usize; 4],
        [cx, cy, extent, angle, sx, sy]: [f64; 6],
        style: &ShapeStyle,
        geometry: &PenPath,
        contours: &[PenPath],
        effects: PathEffects,
    ) -> (Self, [usize; 4]) {
        let [width, height] = style.dimensions;
        let (sin, cos) = angle.to_radians().sin_cos();
        let unit = extent / width.max(height);
        let (sx, sy) = (unit * sx, unit * sy);
        let pixel = [sx, sy].map(|s| 1. / (grid[1] as f64 * s.abs()));
        let aa = pixel[0].max(pixel[1]);
        let radius = style.stroke_width * 0.5;
        let max_radius = radius.max(effects.end_width.unwrap_or(0.) * 0.5);
        let pad = max_radius + aa;
        let (fy,fx) = effects.fill_angle.to_radians().sin_cos();
        let (mut first_ink, mut last_ink) = (f64::INFINITY, f64::NEG_INFINITY);
        let mut rows = vec![Vec::new(); BINS];
        let mut segments = Vec::new();
        let mut lower = [f64::INFINITY; 2];
        let mut upper = [f64::NEG_INFINITY; 2];
        // Share one parity test and fill ramp, but never join separate subpaths.
        for contour in std::iter::once(geometry).chain(contours) {
            let mut prev: Option<Point> = None;
            let mut distance = 0.;
            let first_segment = segments.len();
            let anchors: Vec<_> = contour.anchors.iter().map(|a| a.controls()).collect();
            crate::pen_geometry::flatten(&anchors, contour.closed, |[u,v]| {
                let point = [(u - 0.5) * width, (v - 0.5) * height];
                for i in 0..2 {
                    lower[i] = lower[i].min(point[i]);
                    upper[i] = upper[i].max(point[i]);
                }
                let position = fx*point[0] + fy*point[1];
                first_ink = first_ink.min(position);
                last_ink = last_ink.max(position);
                if let Some(start) = prev {
                    let dx = point[0] - start[0];
                    let dy = point[1] - start[1];
                    let first = bin(start[1].min(point[1]) - pad, height);
                    let last = bin(start[1].max(point[1]) + pad, height);
                    for bucket in &mut rows[first..=last] {
                        bucket.push(segments.len() as u32);
                    }
                    let length = dx.hypot(dy);
                    segments.push(Segment {
                        distance, length, closed: contour.closed,
                        start, delta: [dx,dy], end_y: point[1],
                        inv_length2: 1. / (dx*dx + dy*dy).max(1e-24),
                        left: start[0].min(point[0]) - pad,
                        right: start[0].max(point[0]) + pad,
                    });
                    distance += length;
                }
                prev = Some(point);
            });
            // The parameter follows the actual flattened arc, not anchor indices.
            for segment in &mut segments[first_segment..] {
                segment.distance /= distance.max(1e-12);
                segment.length /= distance.max(1e-12);
            }
        }
        let columns = if style.filled { 1 } else { index_strokes(&mut rows, &segments, width) };
        let range = (last_ink - first_ink).max(1e-12);
        let a = sx.abs() * (lower[0].abs().max(upper[0].abs()) + pad);
        let b = sy.abs() * (lower[1].abs().max(upper[1].abs()) + pad);
        let w = cos.abs()*a + sin.abs()*b;
        let h = sin.abs()*a + cos.abs()*b;
        let bounds = uv_pixel_bounds(grid, [cx-w, cy-h, cx+w, cy+h]);
        (Self {
            grid, center:[cx,cy], angle:[cos,sin], scale:[sx,sy],
            segments, rows, columns, width, height, aa, pixel, radius,
            effects, max_radius,
            fill_axis: [fx/range, fy/range, -first_ink/range],
            ink_bounds: [lower[0]-pad,lower[1]-pad,upper[0]+pad,upper[1]+pad],
            fill: (style.filled && geometry.closed).then_some(style.fill),
            stroke: style.stroke,
        }, bounds)
    }

    // Even-odd interiors and round joins. Distance is measured before the
    // layer transform so a nonuniform stretch acts on the entire artwork.
    pub(crate) fn sample(&self, x: f64, y: f64) -> [f32; 4] {
        let mut pixel = self.single(x, y);
        // The copies form one shape. Identical pixels on the axis must not
        // become darker or more opaque when the original crosses its reflection.
        let mut merge = |q: [f32; 4]| {
            if q[3] > pixel[3] { pixel = q; }
        };
        if self.effects.mirror_x { merge(self.single(-x, y)); }
        if self.effects.mirror_y { merge(self.single(x, -y)); }
        if self.effects.mirror_x && self.effects.mirror_y { merge(self.single(-x, -y)); }
        pixel
    }

    fn single(&self, x: f64, y: f64) -> [f32; 4] {
        let [x0, y0, x1, y1] = self.ink_bounds;
        if x < x0 || y < y0 || x > x1 || y > y1 { return [0.; 4]; }
        let mut inside = false;
        let mut d2 = (self.max_radius + self.aa).powi(2);
        let mut normal = [0.; 2];
        let mut progress = 0.;
        let mut closed = false;
        let row = bin(y, self.height);
        let bucket = if self.columns == 1 { row } else {
            row * self.columns + column(x, self.width, self.columns)
        };
        for &i in &self.rows[bucket] {
            let s = &self.segments[i as usize];
            if x > s.right { continue; }
            let [dx,dy] = s.delta;
            let (px,py) = (x - s.start[0], y - s.start[1]);
            if self.fill.is_some() && (s.start[1] > y) != (s.end_y > y) && px < py*dx/dy {
                inside = !inside;
            }
            if x < s.left { continue; }
            let t = ((px*dx + py*dy)*s.inv_length2).clamp(0., 1.);
            let (ex, ey) = (px - t*dx, py - t*dy);
            let sq = ex*ex + ey*ey;
            if sq < d2 {
                // At a round cap the normal is radial. Exactly on the
                // centreline use the segment normal for thin strokes.
                normal = if sq == 0. { [-dy, dx] } else { [ex, ey] };
                d2 = sq;
                progress = s.distance + t * s.length;
                closed = s.closed;
            }
        }
        let distance = d2.sqrt();
        // The maximum width used by the spatial index is conservative.
        // Coverage only needs the pixel width along the closest normal.
        let [ax, ay] = self.pixel;
        let [nx, ny] = normal;
        let aa = if ax == ay || (nx == 0. && ny == 0.) {
            self.aa
        } else {
            (((nx * ax).powi(2) + (ny * ay).powi(2)) / (nx * nx + ny * ny)).sqrt()
        };
        let edge = |d:f64| (0.5 + d/aa).clamp(0.,1.) as f32;
        // On a loop return to the starting style at the closing seam.
        let t = if closed { 1. - (2.*progress - 1.).abs() } else { progress };
        let radius = self.effects.end_width.map_or(self.radius, |w| self.radius + (w * 0.5 - self.radius) * t);
        let line = edge(radius - distance) - edge(-radius - distance);
        let fill = self.fill.map_or(0., |_| {
            let signed = if inside { distance } else { -distance };
            edge(signed - radius)
        });
        if line + fill <= 0. { return [0.; 4]; }
        let mut ink = self.fill.unwrap_or_default();
        if let Some(end) = self.effects.fill_end {
            let [a,b,c] = self.fill_axis;
            let t = (x*a + y*b + c).clamp(0., 1.) as f32;
            ink = if let Some(ramp) = &self.effects.svg_ramp {
                let u = t * 256.;
                let i = (u as usize).min(255);
                mix(ramp[i], ramp[i + 1], u - i as f32)
            } else {
                mix(ink, end, t)
            };
        }
        let color = self.effects.stroke_end.map_or(self.stroke, |end| mix(self.stroke, end, t as f32));
        [ink[0]*fill + color[0]*line, ink[1]*fill + color[1]*line,
         ink[2]*fill + color[2]*line, fill+line]
    }

    pub(crate) fn pixels(&self, [first,last,left,right]: [usize;4])
        -> impl Iterator<Item=(usize,[f32;4])> + Clone + '_ {
        let [side,raster,x0,y0] = self.grid;
        let [cos,sin] = self.angle;
        (first..last).flat_map(move |row| {
            let v = 1. - ((row+y0) as f64 + 0.5)/raster as f64 - self.center[1];
            (left..right).filter_map(move |col| {
                let u = ((col+x0) as f64 + 0.5)/raster as f64 - self.center[0];
                let p = self.sample((cos*u + sin*v)/self.scale[0], (-sin*u + cos*v)/self.scale[1]);
                (p[3] > 0.).then_some((row*side+col,p))
            })
        })
    }
}

#[cfg(test)]
mod wire_tests {
    use super::*;
    use crate::pen_path::Anchor;

    #[test]
    fn nonuniform_scaling_keeps_single_pixel_pen_strokes_opaque() {
        let style = ShapeStyle {
            dimensions: [32., 32.], radius: 0., stroke_width: 0.0625,
            fill: [0.; 3], stroke: [1.; 3], filled: false, rectangle: false,
        };
        let path = PenPath {
            closed: false,
            anchors: [[0.5, 0.], [0.5, 1.]]
                .map(|point| Anchor { point, incoming: None, outgoing: None }).to_vec(),
        };
        for sx in [8., -8.] {
            let (paint, _) = PathPaint::prepare(
                [512, 8192, 0, 0], [0.5, 0.5, 32./4096., 37., sx, 0.125],
                &style, &path, &[],
                PathEffects {
                    end_width: None, stroke_end: None, fill_end: None,
                    svg_ramp: None, fill_angle: 0., mirror_x: false, mirror_y: false,
                },
            );
            assert_eq!(paint.sample(0., 0.)[3], 1.);
            assert_eq!(paint.sample(0.03125, 0.)[3], 0.5);
            assert_eq!(paint.sample(-0.0625, 0.)[3], 0.);
        }
    }

    #[test]
    fn dense_stroke_index_never_connects_paths_or_changes_subpixel_coverage() {
        let style = ShapeStyle {
            dimensions: [256., 256.], radius: 0., stroke_width: 2.,
            fill: [0.; 3], stroke: [1.; 3], filled: false, rectangle: false,
        };
        let paths: Vec<_> = (0..600).map(|i| {
            let col = (i % 24) as f64 / 24.;
            let row = (i / 24) as f64 / 25.;
            PenPath {
                closed: false,
                anchors: [[col, row], [col + 0.015, row + 0.025]]
                    .map(|point| Anchor { point, incoming: None, outgoing: None }).to_vec(),
            }
        }).collect();
        let (indexed, _) = PathPaint::prepare(
            [256, 256, 0, 0], [0.5, 0.5, 1., 0., 1., 1.],
            &style, &paths[0], &paths[1..],
            PathEffects {
                end_width: Some(4.), stroke_end: Some([0.25; 3]),
                fill_end: None, svg_ramp: None, fill_angle: 0.,
                mirror_x: false, mirror_y: false,
            },
        );
        assert!(indexed.columns > 1);
        assert_eq!(indexed.segments.len(), paths.len());
        let points = (0..256).flat_map(|y| (0..256).map(move |x| (x as f64 - 127.5, y as f64 - 127.5)));
        let pixels: Vec<_> = points.clone().map(|(x, y)| indexed.sample(x, y)).collect();
        let mut reference = indexed;
        reference.columns = 1;
        reference.rows = vec![(0..paths.len() as u32).collect(); BINS];
        for ((x, y), pixel) in points.zip(pixels) {
            assert_eq!(reference.sample(x, y), pixel);
        }
    }
}
