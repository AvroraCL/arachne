//! Keep native single-pixel vector selections visible on a 4K edit proxy.
//! Limit the extra sampling to sparse layers and reuse the stroke engine.
use super::*;

pub(super) fn has_strip(edits: &[CoalescedEdit]) -> bool {
    edits.iter().any(|entry| match entry {
        CoalescedEdit::Clear(c) => c.selection.narrower_than(1. / EDITING_SIDE as f64),
        CoalescedEdit::Stroke(s) => s.geometry.selection.narrower_than(1. / EDITING_SIDE as f64),
        _ => false,
    })
}

pub(super) fn needs_detail(edits: &[CoalescedEdit]) -> bool {
    if !has_strip(edits) {
        return false;
    }
    let mut budget = BATCH_PIXELS;
    let scale = (EDITING_SIDE * 2) as f64;
    for edit in edits {
        let (rect, shape) = match edit {
            CoalescedEdit::Clear(clear) => (clear.rect, &clear.selection),
            CoalescedEdit::Stroke(stroke) if stroke.flood.is_none() && stroke.retouch.is_none() => {
                let g = &stroke.geometry;
                let rect = g.rect.or(g.clip).unwrap_or_else(|| g.brush_bounds());
                (rect, &g.selection)
            }
            _ => return false,
        };
        if shape.feather != 0. || shape.coverage.is_some() {
            return false;
        }
        let [left, top, right, bottom] = rect;
        let area = (((right - left) * scale).ceil() + 1.) * (((bottom - top) * scale).ceil() + 1.);
        if area > budget as f64 {
            return false;
        }
        budget -= area as usize;
    }
    true
}

pub(super) fn draw(side: usize, layer: &mut LayerPaint<'_>, ids: &[i32], color: &PaintChannel) {
    // SparsePaint IDs are unique and sorted. Accumulate premultiplied color
    // and alpha from a pair of rows, including transparent missing pixels.
    let mut row = vec![[0_f32; 4]; side];
    let mut cursor = 0;
    for pair in ids.chunk_by(|a, b| *a as usize / (4 * side) == *b as usize / (4 * side)) {
        let base = pair[0] as usize / (4 * side) * side;
        let (mut left, mut right) = (side, 0);
        for &id in pair {
            let x = id as usize / 2 % side;
            left = left.min(x);
            right = right.max(x + 1);
            let rgb = &color.values[3 * cursor..];
            for c in 0..3 {
                row[x][c] += rgb[c] * 0.25;
            }
            row[x][3] += color.alpha[cursor] * 0.25;
            cursor += 1;
        }
        layer.draw((left..right).filter_map(|x| (row[x][3] > 0.).then_some((base + x, row[x]))));
        row[left..right].fill([0.; 4]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::document_raster::{prepare_layers, WorkingTransfer};
    use serde_json::json;

    #[test]
    fn cropped_preview_matches_the_premultiplied_native_grid_and_measures_real_bounds() -> Result<()>
    {
        let assets = Default::default();
        let mut canvas = Canvas {
            native_preview: true,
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
        let strip = |x: usize, color: &str, opacity: f64| {
            let (l, r) = (x as f64 / 8192., (x + 1) as f64 / 8192.);
            json!({
                "rect":[0.5,0.25,0.5+1./4096.,0.75],
                "regions":[[[[l,0.25],[r,0.25],[r,0.75],[l,0.75]]]],
                "color":color,"opacity":opacity,"erase":false
            })
        };
        let edits = [strip(4096, "#ff0000", 1.), strip(4097, "#00ff00", 0.5)];
        let lo = 4091. / 8192.;
        let hi = lo + 1. / 8192.;
        let background =
            json!({"rect":[0.,0.,1.,1.],"color":"#0000ff","opacity":0.5,"erase":false});
        let clear = json!({"clearUV":[0.,lo,1.,hi + 1./8192.],
            "regions":[[[[0.,lo],[1.,lo],[1.,hi],[0.,hi]]]]});
        for n in [1, 2, 3, 4, 5] {
            let mut strokes = edits[..n.min(2)].to_vec();
            if n > 2 {
                strokes.insert(0, background.clone());
            }
            if n > 3 {
                strokes.push(clear.clone());
            }
            if n > 4 {
                strokes.push(json!({"clearUV":[0.5,0.,0.5+1./8192.,1.]}));
            }
            let raw = [
                json!({"id":"x","kind":"pixel","visible":true,"blend":"normal",
                "maskEnabled":false,"opacity":1.0,"strokes":strokes}),
            ];
            let layers = prepare_layers(&raw, "srgb")?;
            let mut result = vec![[0.; 4]; 64];
            canvas.grid = [8, 4096, 2045, 2042];
            canvas.native_preview = true;
            canvas.composite(&raw, &layers, &mut result)?;
            let [left, _, right, _] = canvas.layout_bounds(&raw[0], &layers[0])?.unwrap();
            if n <= 2 {
                assert_eq!((right - left) * 8192., n as f64);
                let mut slow = raw.clone();
                // A clip forces sparse stroke replay instead of partitioning.
                slow[0]["strokes"][0]["clip"] = json!([0., 0., 1., 1.]);
                let mut sparse = vec![[0.; 4]; 64];
                canvas.composite(&slow, &prepare_layers(&slow, "srgb")?, &mut sparse)?;
                assert_eq!(result, sparse);
            } else {
                assert_eq!((left, right), (2045. / 4096., 2053. / 4096.));
            }
            canvas.grid = [16, 8192, 4090, 4084];
            let mut full = vec![[0.; 4]; 256];
            let mut slow = raw.clone();
            slow[0]["strokes"][0]["clip"] = json!([0., 0., 1., 1.]);
            canvas.composite(&slow, &prepare_layers(&slow, "srgb")?, &mut full)?;
            for (id, out) in result.iter().enumerate() {
                let from = id / 8 * 32 + (id % 8) * 2;
                let expected: Pixel = std::array::from_fn(|c| {
                    [0, 1, 16, 17]
                        .iter()
                        .map(|&v| full[from + v][c] * 0.25)
                        .sum()
                });
                assert_eq!(*out, expected);
            }
            if n <= 2 {
                assert_eq!(result[3][3], if n == 1 { 0.5 } else { 0.75 });
            }
            if n == 1 {
                // An ordinary 4K image keeps its original center samples.
                canvas.grid = [8, 4096, 2045, 2042];
                canvas.native_preview = false;
                result.fill([0.; 4]);
                canvas.composite(&raw, &layers, &mut result)?;
                assert!(result.iter().all(|p| p[3] == 0.));
            }
        }
        Ok(())
    }

    #[test]
    fn native_auto_select_obeys_one_pixel_masks_at_each_corner_and_interior() -> Result<()> {
        use crate::document_raster::{render_layout_probe, DocumentInput, LayoutProbe};
        for size in [4096, 8192] {
            let n = size - 1;
            for (x, y) in [(0, 0), (0, n), (n, n), (n, 0), (125, 907), (2062, 2030)] {
                let uv = |v: usize| v as f64 / size as f64;
                let pixel = [x, y, x + 1, y + 1].map(uv);
                let layer = |id: &str, rect| {
                    json!({
                        "id":id,"kind":"pixel","visible":true,"opacity":1,"blend":"normal",
                        "maskEnabled":false,"strokes":[{"rect":rect,"color":"#334455","opacity":1,"erase":false}]
                    })
                };
                let base = layer("back", [0., 0., 1., 1.]);
                let mut masked = layer("masked", [0., 0., 1., 1.]);
                masked["maskEnabled"] = json!(true);
                masked["maskBase"] = json!(1.);
                masked["maskStrokes"] = json!([{"rect":pixel,"uv":true,"value":0,"opacity":1}]);
                let layers = [base, layer("dot", pixel), masked];
                let mut input: DocumentInput = serde_json::from_value(json!({
                    "imageDocumentId":"doc","assets":{},"paint":{"imageDocuments":{"doc":{
                        "width":size,"height":size,"colorSpace":"srgb","layers":layers
                    }}}
                }))?;
                input.merge_documents();
                for (col, top) in [(x, "dot"), (if x < n { x + 1 } else { x - 1 }, "masked")] {
                    let probe = LayoutProbe::Hit {
                        point: [col, y].map(|v| uv(v) + 0.5 / size as f64),
                        all_hits: true,
                        native_pixel: true,
                    };
                    let got = render_layout_probe(&input, 256, probe)?;
                    assert_eq!(got, json!({"hit":top,"hits":[top,"back"]}));
                }
            }
        }
        Ok(())
    }
}
