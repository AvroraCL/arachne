//! A short stack of solid rectangles is constant between consecutive edges.
//! Replay one sample per cell, then expand through the usual layer compositor.
//! No new blending rules, and a 4K fill needs one sample instead of 16M.
use super::*;
use crate::document_raster::bands;

pub(super) fn draw(
    canvas: &Canvas<'_>,
    layer: &mut LayerPaint<'_>,
    edits: &[CoalescedEdit],
) -> Result<bool> {
    // Bound the partition to 15 x 15 cells even at the maximum board size.
    if edits.len() > 8 {
        return Ok(false);
    }
    let proxy =
        canvas.native_preview && canvas.grid[1] == EDITING_SIDE && hairline::has_strip(edits);
    let grid = if proxy {
        canvas.grid.map(|n| n * 2)
    } else {
        canvas.grid
    };
    let side = grid[0];
    let mut fills = Vec::with_capacity(edits.len());
    let mut xs = Vec::with_capacity(2 * edits.len());
    let mut ys = Vec::with_capacity(2 * edits.len());
    for edit in edits {
        let (stroke, envelope, selection) = match edit {
            CoalescedEdit::Stroke(s)
                if s.retouch.is_none()
                    && s.flood.is_none()
                    && s.brush_blend.is_none()
                    && s.geometry.clip.is_none() =>
            {
                let Some(rect) = s.geometry.rect else {
                    return Ok(false);
                };
                (Some(s), rect, &s.geometry.selection)
            }
            CoalescedEdit::Clear(c) => (None, c.rect, &c.selection),
            _ => return Ok(false),
        };
        let Some(rect) = selection.as_rectangle(envelope) else {
            return Ok(false);
        };
        if rect[0] > rect[2] || rect[1] > rect[3] {
            return Ok(false);
        }
        let bounds = crate::uv_selection::uv_pixel_bounds(grid, rect);
        let [top, bottom, left, right] = if proxy {
            bounds
        } else {
            layer.bounds(bounds, side)
        };
        if top >= bottom || left >= right {
            continue;
        }
        ys.extend([top, bottom]);
        xs.extend([left, right]);
        fills.push((stroke, [top, bottom, left, right]));
    }
    if fills.is_empty() {
        return Ok(true);
    }
    xs.sort_unstable();
    xs.dedup();
    ys.sort_unstable();
    ys.dedup();
    let cols = xs.len() - 1;
    let mut batch = Vec::with_capacity(fills.len());
    for (stroke, [top, bottom, left, right]) in fills {
        let x0 = xs.partition_point(|&x| x < left);
        let x1 = xs.partition_point(|&x| x < right);
        let y0 = ys.partition_point(|&y| y < top);
        let y1 = ys.partition_point(|&y| y < bottom);
        let ids: Vec<_> = (y0..y1)
            .flat_map(|y| (x0..x1).map(move |x| (y * cols + x) as i32))
            .collect();
        let (color, opacity, erase, preserve_alpha) = if let Some(stroke) = stroke {
            let color = if stroke.erase {
                [0.; 3]
            } else {
                canvas.color(&stroke.color)?
            };
            (
                color,
                stroke.geometry.opacity as f32,
                stroke.erase,
                stroke.preserve_alpha,
            )
        } else {
            ([0.; 3], 1., true, false)
        };
        let mut ink = [None; 8];
        ink[0] = Some(Ink {
            values: color.map(f64::from),
            wide: false,
        });
        batch.push(PaintSamples {
            weights: vec![opacity; ids.len()],
            ids,
            ink,
            erase,
            preserve_alpha,
        });
    }
    let mut paint = SparsePaint::default();
    paint.replay(cols * (ys.len() - 1), &batch)?;
    let Some(color) = &paint.channels[0] else {
        return Ok(true);
    };
    if proxy && layer.measure.is_none() {
        draw_proxy(layer, canvas.grid[0], &xs, &ys, &paint.ids, color);
        return Ok(true);
    }
    for (slot, &id) in paint.ids.iter().enumerate() {
        let a = color.alpha[slot];
        if a <= 0. {
            continue;
        }
        let (y, x) = (id as usize / cols, id as usize % cols);
        let (t, b, l, r) = (ys[y], ys[y + 1], xs[x], xs[x + 1]);
        if let Some(bounds) = &mut layer.measure {
            let ends = [(t * side + l) as i32, ((b - 1) * side + r - 1) as i32];
            bounds.extend_virtual(VirtualFrame::from_grid(grid), &ends, &[a; 2]);
            continue;
        }
        let [red, green, blue] = color.values.as_chunks::<3>().0[slot];
        let pixel = [red, green, blue, a];
        draw_cell(layer, side, [t, b, l, r], pixel);
    }
    Ok(true)
}

fn draw_cell(layer: &mut LayerPaint<'_>, side: usize, [t, b, l, r]: [usize; 4], pixel: Pixel) {
    for [first, last, _, _] in bands([t, b, l, r]) {
        layer.draw(
            (first..last).flat_map(|row| (row * side + l..row * side + r).map(move |i| (i, pixel))),
        );
    }
}

// Insert both sides of odd sample boundaries in the proxy. Each output cell
// then covers the same four source cells everywhere, even for one-pixel strips.
fn draw_proxy(
    layer: &mut LayerPaint<'_>,
    side: usize,
    xs: &[usize],
    ys: &[usize],
    ids: &[i32],
    color: &PaintChannel,
) {
    let project = |edges: &[usize]| {
        let mut result: Vec<_> = edges.iter().flat_map(|&e| [e / 2, e.div_ceil(2)]).collect();
        result.dedup();
        result
    };
    let width = xs.len() + 1;
    // An extra transparent border handles the first and last half-covered cells.
    let mut values = vec![[0.; 4]; width * (ys.len() + 1)];
    for (slot, &id) in ids.iter().enumerate() {
        let (y, x) = (id as usize / (xs.len() - 1), id as usize % (xs.len() - 1));
        let [r, g, b] = color.values.as_chunks::<3>().0[slot];
        values[(y + 1) * width + x + 1] = [r, g, b, color.alpha[slot]];
    }
    let columns = project(xs);
    for row in project(ys).windows(2) {
        let rows = [0, 1].map(|n| ys.partition_point(|&v| v <= 2 * row[0] + n) * width);
        for col in columns.windows(2) {
            let bounds = layer.bounds([row[0], row[1], col[0], col[1]], side);
            if bounds == [0; 4] {
                continue;
            }
            let cols = [0, 1].map(|n| xs.partition_point(|&v| v <= 2 * col[0] + n));
            let mut pixel = [0.; 4];
            for y in rows {
                for x in cols {
                    for (out, c) in pixel.iter_mut().zip(values[y + x]) {
                        *out += c * 0.25;
                    }
                }
            }
            if pixel[3] > 0. {
                draw_cell(layer, side, bounds, pixel);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::document_raster::{prepare_layers, Pick, WorkingTransfer};
    use serde_json::json;

    #[test]
    fn feathered_fill_and_clear_keep_full_raster_density_across_tile_boundaries() -> Result<()> {
        let rect = [0.496, 0.489, 0.513, 0.508];
        let stack = [
            json!({"rect":rect,"color":"#4777dd","opacity":0.87,"erase":false,"feather":5}),
            json!({"clearUV":rect,"feather":11.5}),
        ];
        let halo = window_padding(&json!({"kind":"pixel"}), &stack, 0.0, 2, true).unwrap().reach;
        assert!(halo > 0 && halo <= 40);
        let assets = Default::default();
        for raster in [4096, 8192] {
            let pad = halo * raster / EDITING_SIDE;
            let side = 64 + 2 * pad;
            for entry in &stack {
                let shape: SelectionShape = serde_json::from_value(entry.clone())?;
                // Only the small rectangle and its halo are allocated.
                let full = shape.selection([raster, raster, raster, raster, 0, 0], rect, None)?;
                let mut sources = StrokeSources::new(&assets);
                for origin_x in [raster / 2 - 64, raster / 2, raster / 2 + 64] {
                    let origin_y = raster / 2 - 32;
                    let grid = [side, raster, origin_x - pad, origin_y - pad];
                    let tile = sources.selection(grid, rect, &shape)?;
                    for y in 0..64 {
                        for x in 0..64 {
                            assert_eq!(
                                full.coverage(x + origin_x, y + origin_y),
                                tile.coverage(x + pad, y + pad),
                                "{raster} {entry} {origin_x} {x} {y}"
                            );
                        }
                    }
                }
            }
        }
        Ok(())
    }

    #[test]
    fn rectangular_cells_match_pixel_replay_in_cropped_tiles_and_hit_tests() -> Result<()> {
        let assets = Default::default();
        let mut canvas = Canvas {
            native_preview: false,
            image_cache: None,
            mask_cache: None,
            tile_cache: None,
            grid: [0; 4],
            window: None,
            space: "srgb",
            transfer: WorkingTransfer::new("srgb"),
            assets: &assets,
            embedded: Default::default(),
        };
        let fills = [
            json!({"rect":[0.15,0.15,0.85,0.85],"color":"#efac23","opacity":0.3,"erase":false}),
            json!({"rect":[0.25,0.37,0.52,0.91],"color":"#444499","opacity":0.7,"erase":false}),
            json!({"rect":[0.38,0.16,0.722,0.729],"color":"#ff0088","opacity":0.62,"erase":false,"preserveAlpha":true}),
            json!({"rect":[0.1,0.6,0.6,1.0],"color":"#ff00cc","opacity":0.775,"erase":true}),
            json!({"rect":[0.3,0.3,0.47,0.74],"color":"#000000","opacity":1,"erase":true}),
            json!({"rect":[0.25,0.25,0.252,0.9],"color":"#ff3311","opacity":1,"erase":false}),
            json!({"rect":[0.2,0.85,0.8,0.92],"color":"#441133","opacity":0.66,"erase":false}),
            json!({"rect":[0.28,0.331,0.29,0.739],"color":"#17bb72","opacity":0.93,"erase":false}),
        ];
        for grid in [[93, 93, 0, 0], [96, 192, 50, 67], [43, 8192, 2027, 2204]] {
            canvas.grid = grid;
            let side = grid[0];
            for count in 1..=fills.len() {
                let mut stack = [
                    json!({"id":"a","kind":"pixel","visible":true,"blend":"multiply",
                    "maskEnabled":true,"maskBase":0.81,"maskDensity":0.89,"opacity":0.61,
                    "strokes":&fills[..count]}),
                ];
                let result = |stack: &[Value]| -> Result<_> {
                    let layers = prepare_layers(stack, "srgb")?;
                    let bounds = canvas.layout_bounds(&stack[0], &layers[0])?;
                    let mut pixels = vec![[0.42, 0.03, 0.39, 0.56]; side * side];
                    canvas.composite(stack, &layers, &mut pixels)?;
                    for id in [0, side * side / 2, side * side / 3, side * side - 1] {
                        let mut local = vec![[0.42, 0.03, 0.39, 0.56]; side * side];
                        canvas.composite_pick(
                            stack,
                            &layers,
                            &mut local,
                            Some(Pick { id, local: true }),
                            None,
                        )?;
                        assert_eq!(local[id], pixels[id]);
                    }
                    Ok((bounds, pixels))
                };
                let compact = result(&stack)?;
                // Full clip is ignored by a rectangle fill but forces normal stroke replay.
                stack[0]["strokes"][0]["clip"] = json!([0., 0., 1., 1.]);
                let pixel = result(&stack)?;
                assert_eq!(compact.0, pixel.0);
                assert!(compact.1 == pixel.1, "grid {grid:?}, count {count}");
            }
        }
        Ok(())
    }
}
