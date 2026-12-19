//! A verified pointwise edit can affect only texels with nonzero mask weight.
//! Evaluate those positions through the ordinary stack, including other masks,
//! then send sorted (destination index, complete PBR texel) records.
use super::{
    finish_live, mask_strokes, pack_material_pixels, MaskStrokes, MaterialImageCache,
    MaterialPreview, ProjectionScene, Result, TileCoordinates, LIVE_STRIDE,
};
use std::{cell::RefCell, io::Write};

const SIDE: usize = 4096;
const LIMIT: usize = SIDE * SIDE / 16;

// Match the wide, clamped bilinear addressing in sample_material_decal.
// Inverting V twice can give the adjacent texel a small but nonzero weight.
fn addresses(invert: bool) -> Vec<(usize, usize)> {
    let edge = (SIDE - 1) as f64;
    (0..SIDE)
        .map(|n| {
            let uv = if invert {
                1.0 - (SIDE - 1 - n) as f64 / edge
            } else {
                n as f64 / edge
            };
            let p = uv * edge;
            (p.floor() as usize, p.ceil() as usize)
        })
        .collect()
}

fn affected(mask: &[u8]) -> Option<Vec<u32>> {
    let xs = addresses(false);
    let mut indices = Vec::new();
    for (y, (a, b)) in addresses(true).into_iter().enumerate() {
        let upper = &mask[a * SIDE..(a + 1) * SIDE];
        let lower = &mask[b * SIDE..(b + 1) * SIDE];
        for (x, &(l, r)) in xs.iter().enumerate() {
            if upper[l] | upper[r] | lower[l] | lower[r] != 0 {
                if indices.len() == LIMIT {
                    return None;
                }
                indices.push((y * SIDE + x) as u32);
            }
        }
    }
    Some(indices)
}

impl MaterialPreview {
    pub(super) fn write_mask_edit(self, index: usize, output: impl Write) -> Result<()> {
        let layer = self.paint.layers.get(index).ok_or("Missing edited layer")?;
        let file = layer["mask"]
            .as_str()
            .and_then(|key| self.assets.get(key))
            .cloned();
        if self.live_resolution != SIDE
            || self.live_format != "pbr8"
            || !self.paint.uv_transfers.is_empty()
            || layer["kind"] != "fill"
            || layer["maskEnabled"] != true
            || layer["maskStrokes"]
                .as_array()
                .is_some_and(|a| !a.is_empty())
            || self.inspect_mask.is_some()
            || self.isolated_layer.is_some()
            || file.is_none()
        {
            return self.write(None, output);
        }
        let mut preview = self.prepare(None)?;
        let stack = &preview.stack;
        if preview.gutter != 0
            || stack.graph.is_some()
            || stack.layers.iter().flatten().any(|l| {
                l.mask_plan.active()
                    || l.geometry.is_some()
                    || l.graph.is_some()
                    || l.paint.is_some()
                    || l.decal.is_some()
                    || l.projection.is_some()
                    || l.color_filters.is_some()
                    || !l.data_filters.is_empty()
                    || !l.groups.is_empty()
                    || l.anchor_channels != 0
                    || l.channels.iter().any(|f| f.has_map())
                    || matches!(&l.mask_strokes,Some(MaskStrokes::Authored(s)) if s.len()!=1)
            })
        {
            return preview.write(None, None, output);
        }
        // Hidden layers are absent from the prepared stack. Read their mask
        // through exactly the same decoder as for a visible layer.
        let mask = match &stack.layers[index] {
            Some(layer) => layer.mask.clone().ok_or("Missing layer mask")?,
            None => MaterialImageCache::bake_cache().bake_image(file.unwrap(), 1)?,
        };
        let (bytes, size) = mask.bytes();
        let Some(indices) = (size == [SIDE; 2]).then(|| affected(bytes)).flatten() else {
            return preview.write(None, None, output);
        };
        drop(mask);
        let scene = preview.stack.load_scene(
            preview.source,
            1,
            false,
            &preview.surface_sources,
            preview.model_fingerprint.as_deref().unwrap_or("original"),
            None,
            None,
        )?;
        if scene.atlas.side != SIDE
            || preview
                .stack
                .layers
                .iter()
                .flatten()
                .any(|l| !matches!(l.mask_strokes, None | Some(MaskStrokes::Rectangle(_))))
        {
            return Err("Unsupported sparse mask coordinates".into());
        }
        preview
            .stack
            .write_sparse(&scene, preview.uv_guide, &indices, output)
    }
}

impl super::Stack {
    fn write_sparse(
        &self,
        scene: &ProjectionScene,
        guide: bool,
        indices: &[u32],
        mut output: impl Write,
    ) -> Result<()> {
        let atlas = &scene.atlas;
        output.write_all(b"AP01")?;
        output.write_all(&(indices.len() as u32).to_le_bytes())?;
        let edge = (SIDE - 1) as f64;
        let ids: Vec<isize> = (0..32768).collect();
        for batch in indices.chunks(ids.len()) {
            let n = batch.len();
            let source: Vec<_> = batch
                .iter()
                .map(|&id| {
                    let dest = id as usize;
                    (SIDE - 1 - dest / SIDE) * SIDE + dest % SIDE
                })
                .collect();
            let uv: Vec<_> = source
                .iter()
                .map(|&i| [(i % SIDE) as f64 / edge, 1. - (i / SIDE) as f64 / edge])
                .collect();
            let gather = |plane: &[u8]| source.iter().map(|&i| plane[i]).collect::<Vec<_>>();
            let allowed = gather(&atlas.allowed);
            let coords = mask_strokes::TileCoordinates::selected(SIDE, &source, &allowed);
            let tile = TileCoordinates {
                grid: false,
                side: SIDE,
                uv: &uv,
                ids: &ids[..n],
                texels: &[],
                surface: Some(scene),
                start: 0,
                filter_band: None,
                mask_coordinates: RefCell::new(coords),
                anchors: RefCell::default(),
                below: RefCell::default(),
            };
            let mut result = vec![[0.; 14]; n];
            let mut written = vec![0; n];
            self.tile(&tile, &mut result, &mut [], &mut written)?;
            let mut packed = vec![[0; LIVE_STRIDE]; n];
            pack_material_pixels(&result, &mut packed, true);
            finish_live(
                &mut packed,
                n,
                1,
                &gather(&atlas.protected),
                &gather(&atlas.collision),
                &written,
                guide.then_some(allowed.as_slice()),
            );
            let mut records = Vec::with_capacity(n * (4 + LIVE_STRIDE));
            for (id, pixel) in batch.iter().zip(packed) {
                records.extend_from_slice(&id.to_le_bytes());
                records.extend_from_slice(&pixel);
            }
            output.write_all(&records)?;
        }
        Ok(output.flush()?)
    }
}
