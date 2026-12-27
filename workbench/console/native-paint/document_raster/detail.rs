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
    // Checkpoints use the original editing grid. Translated virtual fills
    // have grid-relative bounds too. Neither can be cropped as 8K bytes.
    if drawn.clone().any(|(_, layer)| {
        !layer["raster"].is_null()
            || pixel_strokes(layer)
                .iter()
                .any(|s| s.get("transformUV").is_some())
    }) {
        return Ok(());
    }
    let left = (ox * 2.) as usize + x;
    let top = (oy * 2.) as usize + y;
    let span = (width + left % 2).max(height + top % 2).div_ceil(2);
    let tile = [
        (left / 2).min(EDITING_SIDE - span),
        (top / 2).min(EDITING_SIDE - span),
        span,
    ];
    let Some([gx, gy, n]) = padded_window_at(tile, drawn, &layers, 2, true) else {
        return Ok(());
    };
    let [px, py, side] = [gx * 2, gy * 2, n * 2];
    let frame = PreviewFrame::for_document(
        [side; 2],
        [width, height],
        [left, top, width, height].map(|v| v as f64),
        GRID,
        Some([width, height]),
        Some([px, py]),
    )
    .ok_or("原生预览范围无效")?;
    let plan = Plan {
        grid: [side, GRID, px, GRID - py - side],
        frame,
        window: Some([px, py, side]),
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
