//! Magnified view of a document, in output pixels. Only use the 8K grid if
//! each output pixel has an exact source pixel. Unsupported stacks keep the
//! ordinary preview; a failed detail request must never trigger an 8K bake.
use super::*;

pub(crate) fn render_native_region(
    input: &DocumentInput,
    [x, y, width, height]: [usize; 4],
    inspect: Option<&str>,
    mut output: impl std::io::Write,
) -> Result<()> {
    if !(1..=1536).contains(&width) || !(1..=1536).contains(&height) {
        return Err("原生预览块尺寸无效".into());
    }
    let mut renderer = embedded::Renderer::new(&input.embedded_documents, &input.assets);
    let raw = renderer.prepare_document(&input.image_document_id)?;
    let authored = embedded::layers(raw)?;
    let document = Document::deserialize(raw)?;
    let ([w, h], [ox, oy, fw, fh]) = document.canvas()?;
    if x.saturating_add(width) > w || y.saturating_add(height) > h {
        return Err("原生预览块越界".into());
    }
    const GRID: usize = EDITING_SIDE * 2;
    if w.max(h) <= EDITING_SIDE
        || fw * 2. != w as f64
        || fh * 2. != h as f64
        || [ox, oy].iter().any(|v| *v < 0. || (v * 2.).fract() != 0.)
        || ox * 2. + w as f64 > GRID as f64
        || oy * 2. + h as f64 > GRID as f64
    {
        return Ok(());
    }
    // Mask-only requests contain just the mask fields. A layer can also
    // be inspected while hidden, independently of the composite.
    let (layers, indices) = if let Some(id) = inspect {
        let Some(index) = authored.iter().position(|layer| layer["id"] == id) else {
            return Ok(());
        };
        (Vec::new(), vec![index])
    } else {
        let layers = prepare_layers(authored, document.color_space)?;
        let indices = crate::document_stack::drawn_layers(&layers).collect();
        (layers, indices)
    };
    let drawn = indices.iter().map(|&index| (index, &authored[index]));
    let left = (ox * 2.) as usize + x;
    let top = (oy * 2.) as usize + y;
    let Some(plan) = region_plan([left, top, width, height], drawn, &layers, 2) else {
        return Ok(());
    };
    output.write_all(b"N")?;
    if let Some(id) = inspect {
        let pixels = render_mask(&document, authored, &input.assets, plan, id)?;
        output.write_all(pixels.as_flattened())?;
    } else {
        render_stack(
            &mut renderer,
            &document,
            authored,
            &layers,
            plan,
            |pixels, side, frame, working| {
                precision::write_detail(pixels, side, frame, working, &mut output)
            },
        )?;
    }
    Ok(())
}

fn crop(origin: [usize; 2], [w, h]: [usize; 2]) -> PreviewFrame {
    PreviewFrame {
        origin, shape: [w, h], target: [w, h],
        region: [0., 0., w as f32, h as f32], resize: false,
    }
}

fn region_plan<'a>(
    [left, top, width, height]: [usize; 4],
    drawn: impl Iterator<Item = (usize, &'a Value)>,
    layers: &[Layer<'_>], density: usize,
) -> Option<Plan> {
    let span = (width + left % density).max(height + top % density).div_ceil(density);
    let limit = EDITING_SIDE.checked_sub(span)?;
    let tile = [(left / density).min(limit), (top / density).min(limit), span];
    let window = padded_window_at(tile, drawn, layers, density, WindowPurpose::Preview)?;
    let [px, py, side] = window.bounds.map(|v| v * density);
    let resolution = EDITING_SIDE * density;
    Some(Plan {
        grid: [side, resolution, px, resolution - py - side],
        frame: crop([left - px, top - py], [width, height]),
        window: Some([px, py, side]),
    })
}

/// Resolve the exact contributions to an eyedropper region before compositing.
/// Nonlocal layers still get the entire grid, but only the contributing rows
/// are converted to working bytes, even in that fallback.
pub(crate) fn sample_document(input: &DocumentInput, region: [usize; 4]) -> Result<(Vec<[u8; 4]>, &str)> {
    render_probe(input, region, |frame| {
        let filter = crate::bicubic_resize::SampleFilter::new(frame, region)
            .ok_or("请选择图像范围内的取样点")?;
        Ok((filter.bounds(), filter))
    }, |pixels, side, frame, space, filter| {
        Ok(crate::framed_document::sample_frame(pixels, side, frame, space, filter))
    })
}

pub(super) fn render_probe<F, T>(
    input: &DocumentInput, [x, y, width, height]: [usize; 4],
    footprint: impl FnOnce(&PreviewFrame) -> Result<([usize; 4], F)>,
    finish: impl FnOnce(&[Pixel], usize, &PreviewFrame, &str, F) -> Result<T>,
) -> Result<(T, &str)> {
    let mut renderer = embedded::Renderer::new(&input.embedded_documents, &input.assets);
    let raw = renderer.prepare_document(&input.image_document_id)?;
    let authored = embedded::layers(raw)?;
    let document = Document::deserialize(raw)?;
    let layers = prepare_layers(authored, document.color_space)?;
    let mut plan = document.plan(OutputFrame::Canvas, authored, &layers)?;
    if !(1..=101).contains(&width) || !(1..=101).contains(&height)
        || x.saturating_add(width) > plan.frame.target[0] || y.saturating_add(height) > plan.frame.target[1]
    {
        return Err("请选择图像范围内的取样点".into());
    }
    let ([x, y, w, h], filter) = footprint(&plan.frame)?;
    let [side, resolution, ox, bottom] = plan.grid;
    let left = plan.frame.origin[0] + x;
    let top = plan.frame.origin[1] + y;
    let region = [ox + left, resolution - bottom - side + top, w, h];
    let drawn = crate::document_stack::drawn_layers(&layers).map(|i| (i, &authored[i]));
    plan.frame = crop([left, top], [w, h]);
    let plan = region_plan(region, drawn, &layers, resolution / EDITING_SIDE).unwrap_or(plan);
    let result = render_stack(&mut renderer, &document, authored, &layers, plan, |pixels, side, frame, space| {
        finish(pixels, side, frame, space, filter)
    })?;
    Ok((result, document.color_space))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn ink_sampling_matches_full_canvas_at_fractional_edges_and_both_pass_orders() {
        let board = json!({
            "width": 47, "height": 13, "frame": [2027, 2012, 41, 78], "colorSpace": "srgb",
            "layers": [
                {"id":"ramp", "kind":"gradient", "visible":true, "opacity":0.7, "maskEnabled":false,
                 "gradient":{"kind":"linear","start":[0.49,0.5],"end":[0.51,0.507],
                 "colors":["#cc6600","#337799"],"alpha":[0.31,0.87]}},
                {"id":"ink", "kind":"pixel", "visible":true, "opacity":0.8, "maskEnabled":false,
                 "strokes":[{"uv":true,"rect":[0.495,0.497,0.501,0.503],
                   "opacity":0.65,"color":"#fc4466","erase":false}]},
                {"id":"blur","kind":"adjustment","visible":true,"opacity":1.0,"maskEnabled":false,
                 "adjustment":{"type":"gaussianBlur","radius":1.25}}
            ]
        });
        let mut input: DocumentInput = serde_json::from_value(json!({
            "paint":{"imageDocuments":{"art":board}}, "imageDocumentId":"art", "assets":{}
        })).unwrap();
        input.merge_documents();
        for (w, h, bounds) in [
            (47, 13, [2027., 2012., 41., 78.]),
            (12, 61, [2027., 2012., 41., 78.]),
            (41, 78, [2027., 2012., 41., 78.]),
            (41, 11, [2027., 2012., 41., 78.]),
            (7, 78, [2027., 2012., 41., 78.]),
            (25, 53, [2027.25, 2012.75, 41.125, 78.5]),
        ] {
            let image = input.embedded_documents.get_mut("art").unwrap();
            image["width"] = json!(w);
            image["height"] = json!(h);
            image["frame"] = json!(bounds);
            let full = render_document("art", &input.embedded_documents, &input.assets, OutputFrame::Canvas, pack).unwrap();
            for [x, y] in [[0, 0], [w-1, h-1], [0, h-1], [w-1, 0], [w/2, h/2], [w/3, h/3]] {
                let (sample, _) = sample_document(&input, [x, y, 1, 1]).unwrap();
                assert_eq!(sample, [full.pixels[y*w+x]], "{w}x{h} at {x},{y}");
            }
            let (sample, _) = sample_document(&input, [2, 3, w - 2, h - 4]).unwrap();
            let expected: Vec<_> = full.pixels.chunks_exact(w).skip(3).take(h - 4)
                .flat_map(|row| row[2..].iter().copied()).collect();
            assert_eq!(sample, expected);
            assert!(sample_document(&input, [w, 0, 1, 1]).is_err());
            assert!(sample_document(&input, [0, h, 1, 1]).is_err());
            assert!(sample_document(&input, [usize::MAX, 0, 1, 1]).is_err());
        }
    }

    #[test]
    fn odd_native_ink_coordinates_keep_their_exact_texel() {
        let plan = region_plan([8191, 4001, 1, 1], std::iter::empty(), &[], 2).unwrap();
        assert_eq!(plan.grid, [2, 8192, 8190, 4190]);
        assert_eq!(plan.frame.origin, [1, 1]);
        assert_eq!(plan.frame.shape, [1, 1]);
        assert!(region_plan([0, 0, 4097, 1], std::iter::empty(), &[], 2).is_none());
    }
}
