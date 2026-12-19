use super::{MaterialImageCache, MaterialPreview, Read, Result, Value, Write, LIVE_STRIDE};

// This entry point is private to the native AX01 worker. Only the server's
// paired stack digests can authorize a skip. Other preview routes ignore it.
pub fn write_material_delta<W: Write>(
    input: impl Read,
    output: &mut W,
    advance: impl Fn(&mut W, usize) -> std::io::Result<()>,
) -> Result<()> {
    let value: Value = serde_json::from_reader(input)?;
    let Some(bounds) = value.get("deltaMask") else {
        return super::write_preview_config(value, output);
    };
    let [index, reach]: [usize; 2] = serde_json::from_value(bounds.clone())?;
    let preview: MaterialPreview = serde_json::from_value(value)?;
    let layer = preview
        .paint
        .layers
        .get(index)
        .ok_or("Missing edited layer")?;
    let Some(file) = layer["mask"]
        .as_str()
        .and_then(|id| preview.assets.get(id))
        .cloned()
    else {
        return preview.write(None, output);
    };
    if preview.live_resolution != 4096
        || preview.live_format != "pbr8"
        || reach > 1024
        || layer["maskEnabled"] != true
        || layer["kind"] != "fill"
        || layer["maskStrokes"]
            .as_array()
            .is_some_and(|s| !s.is_empty())
        || !preview.paint.uv_transfers.is_empty()
        || preview.inspect_mask.is_some()
        || preview.isolated_layer.is_some()
    {
        return preview.write(None, output);
    }
    let mut p = preview.prepare(None)?;
    if p.gutter != 0
        || !p.stack.independent_filters()
        || p.stack.graph.is_some()
        || p.stack
            .layers
            .iter()
            .flatten()
            .any(|l| l.layout.mask.is_some() || l.projection.is_some() || !l.groups.is_empty())
    {
        return p.write(None, None, output);
    }
    let mask = match &p.stack.layers[index] {
        Some(l) => l.mask.clone().ok_or("Missing delta mask")?,
        None => MaterialImageCache::bake_cache().bake_image(file, 1)?,
    };
    let (data, size) = mask.bytes();
    if size != [4096; 2] || data.len() != 4096 * 4096 {
        return p.write(None, None, output);
    }
    let mut active = vec![false; 4096];
    for (row, line) in data.rchunks_exact(4096).enumerate() {
        if line.iter().any(|&v| v != 0) {
            active[row.saturating_sub(reach)..4096.min(row + reach + 1)].fill(true);
        }
    }
    drop(mask);
    let scene = p.stack.load_scene(
        p.source,
        p.step,
        false,
        &p.surface_sources,
        p.model_fingerprint.as_deref().unwrap_or("original"),
        None,
        None,
    )?;
    p.stack
        .stream_preview::<LIVE_STRIDE>(&scene, p.uv_guide, Some(&active), |bytes, skip| {
            if skip != 0 {
                advance(output, skip)
            } else {
                output.write_all(bytes)
            }
        })
}
