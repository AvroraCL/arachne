//! Recompose only the atlas rows touched by a verified rectangular fill.
//! Reuse the export compositor so sampling, overlap flags and UV orientation
//! remain identical to the full preview.
use super::{PreparedPreview, Result, LIVE_STRIDE};
use serde::Deserialize;
use std::io::Write;

#[derive(Deserialize)]
pub(super) struct PreviewPatch {
    rect: [f64; 4],
    window: [usize; 5],
}

impl PreparedPreview {
    pub(super) fn write_patch(self, patch: PreviewPatch, mut output: impl Write) -> Result<()> {
        let Self {
            mut stack,
            source,
            surface_sources,
            model_fingerprint,
            uv_guide,
            live_format,
            step,
            gutter,
        } = self;
        let side = 4096;
        let [x, y, width, height, stride] = patch.window;
        let [top, bottom, left, right] =
            crate::uv_selection::uv_pixel_bounds([side, side, 0, 0], patch.rect);
        if step != 1
            || gutter != 0
            || live_format != "pbr8"
            || !matches!(stride, 3 | LIVE_STRIDE)
            || top >= bottom
            || left >= right
            || [x, y, width, height] != [left, side - bottom, right - left, bottom - top]
        {
            return Err("Invalid material preview patch".into());
        }
        let scene = stack.load_scene(
            source,
            step,
            false,
            &surface_sources,
            model_fingerprint.as_deref().unwrap_or("original"),
            None,
            None,
        )?;
        let atlas = &scene.atlas;
        if atlas.side != side {
            return Err("Invalid patch atlas".into());
        }
        let band = top * side..bottom * side;
        macro_rules! write_rows {
            ($size:expr) => {{
                let mut pixels =
                    stack.bake_rows::<$size>(side, Some(&scene), false, top..bottom)?;
                super::finish_live(
                    &mut pixels.maps,
                    side,
                    height,
                    &atlas.protected[band.clone()],
                    &atlas.collision[band.clone()],
                    &pixels.written,
                    uv_guide.then(|| &atlas.allowed[band]),
                );
                let mut packed = Vec::with_capacity(width * stride);
                for row in pixels.maps.chunks_exact(side) {
                    let span = &row[left..right];
                    if stride == 3 {
                        packed.clear();
                        for texel in span {
                            packed.extend_from_slice(&texel[3..6]);
                        }
                        output.write_all(&packed)?;
                    } else {
                        output.write_all(span.as_flattened())?;
                    }
                }
            }};
        }
        if stride == 3 {
            write_rows!(6);
        } else {
            write_rows!(LIVE_STRIDE);
        }
        Ok(output.flush()?)
    }
}
