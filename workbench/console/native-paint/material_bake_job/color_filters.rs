//! Isolate one layer's linear base color, filter it, then apply its original
//! blend once. Other PBR channels retain their independent masks and blends.
use super::*;

pub(super) struct Filters {
    pub(super) plan: MaskPlan,
    blend: FillBlend,
    publish: u8,
    pub(super) input_only: bool,
    pub(super) pass: bool,
}

impl Filters {
    pub(super) fn prepare(
        effects: &Value,
        color: &mut Fill,
        publish: u8,
        input_only: bool,
        pass: bool,
    ) -> Result<Option<Self>> {
        let plan = MaskPlan::color_filters(effects)?;
        if !pass && !plan.active() {
            return Ok(None);
        }
        let blend = std::mem::replace(&mut color.blend, FillBlend::new(0, 1., "normal", None)?);
        Ok(Some(Self {
            plan,
            blend,
            publish,
            input_only,
            pass,
        }))
    }
}

impl Layer {
    pub(super) fn apply(
        &self,
        result: &mut [WorkingPixel],
        tile: &TileCoordinates<'_>,
        graph_work: &mut [WorkingPixel],
        written: &mut [u8],
    ) -> Result<()> {
        if self.mask_plan.needs_below() {
            let mut below = tile.below.borrow_mut();
            below.clear();
            below.extend_from_slice(result);
        }
        // Compare masks read the real composite above. Clear only the output,
        // including pixels outside the inspected decal and non-color channels.
        if let Some(neutral) = self.inspection.as_deref() {
            result.fill(*neutral);
        }
        if self.data_filters.is_empty() {
            self.apply_filtered(result, tile, graph_work, written)?;
        } else if self.data_input_only {
            self.apply_data(
                &mut result.to_vec(),
                tile,
                graph_work,
                &mut vec![0; result.len()],
            )?;
        } else {
            self.apply_data(result, tile, graph_work, written)?;
        }
        if self.anchor_channels & 4 != 0 && self.decal.is_none() {
            let mask = self.coverage(tile, tile.ids, None)?;
            tile.anchors
                .borrow_mut()
                .entry(self.id.clone())
                .or_default()
                .extra[0] = Some((0..tile.ids.len()).map(|i| mask.at(i) as f32).collect());
        }
        Ok(())
    }

    pub(super) fn local_color_filter(&self) -> bool {
        self.color_filters.as_ref().is_none_or(|f| {
            f.plan.row_blurs() && !f.pass && !f.input_only && f.publish == 0
                && self.anchor_channels == 1 && self.inspection.is_none() && self.geometry.is_none()
                && self.paint.is_none() && self.projection.is_none() && self.decal.is_none()
                && self.graph.is_none() && !self.channels.iter().any(Fill::has_map)
        })
    }

    // For an isolated fill, only premultiplied color and coverage cross the
    // tile boundary. Reuse the ordinary fill blender in small scratch blocks,
    // keeping all other PBR channels and destination pixels in the core.
    fn blur_fill(
        &self, filters: &Filters, result: &mut [WorkingPixel], written: &mut [u8],
        tile: &TileCoordinates<'_>, band: &TileCoordinates<'_>, allowed: &[u8],
    ) -> Result<()> {
        let first = tile.start - band.start;
        let core = first..first + result.len();
        let weights = self.weights(band, band.ids)?;
        if weights.iter().all(|&w| w == 0.) { return Ok(()); }
        let mut rgba = Vec::with_capacity(weights.len());
        for fill in &self.channels {
            if fill.index != 0 {
                fill.apply_constant(result, tile.ids, &weights[core.clone()]);
                continue;
            }
            let mut scratch = vec![[0.; 14]; weights.len().min(8192)];
            for chunk in weights.chunks(scratch.len()) {
                if chunk.iter().all(|&v| v == 0.) {
                    rgba.resize(rgba.len()+chunk.len(), [0.; 4]);
                    continue;
                }
                let pixels = &mut scratch[..chunk.len()];
                pixels.fill([0.; 14]);
                fill.apply_constant(pixels, &band.ids[..chunk.len()], chunk);
                rgba.extend(pixels.iter().zip(chunk).map(|(p, w)| {
                    [p[0], p[1], p[2], (*w * fill.blend.opacity) as f32]
                }));
            }
        }
        if self.mask_plan.generated() {
            for (mark, &w) in written.iter_mut().zip(&weights[core.clone()]) {
                *mark |= u8::from(w > 0.);
            }
        }
        drop(weights);
        let region = &allowed[band.start..band.start + rgba.len()];
        filters.plan.blur_rgba_rows(&mut rgba, region, tile.side);
        let mut ids = Vec::new();
        let mut colors = Vec::new();
        let mut amounts = Vec::new();
        for (i, &[r, g, b, a]) in rgba[core].iter().enumerate() {
            if region[first + i] == 0 || a == 0. { continue; }
            written[i] |= u8::from(a > 0.);
            ids.push(i as isize);
            colors.push(if a > 0. { [r/a, g/a, b/a] } else { [0.; 3] });
            amounts.push(f64::from(a));
        }
        if !ids.is_empty() {
            filters.blend.apply(result, &ids, &amounts, FillSamples::Narrow(&colors), None);
        }
        Ok(())
    }

    fn apply_filtered(
        &self,
        result: &mut [WorkingPixel],
        tile: &TileCoordinates<'_>,
        graph_work: &mut [WorkingPixel],
        written: &mut [u8],
    ) -> Result<()> {
        let Some(filters) = &self.color_filters else {
            return self.apply_raw(result, tile, graph_work, written);
        };
        let scene = tile.surface.ok_or("图层滤镜缺少表面坐标")?;
        if let Some(band) = tile.filter_band {
            return self.blur_fill(filters, result, written, tile, band, &scene.atlas.allowed);
        }
        let allowed = &scene.atlas.allowed[tile.start..tile.start + result.len()];
        let mut isolated = result.to_vec();
        for p in &mut isolated {
            p[..3].fill(0.);
        }
        let mut marks = vec![0; result.len()];
        self.apply_raw(&mut isolated, tile, graph_work, &mut marks)?;
        let Some(alpha) = tile
            .anchors
            .borrow_mut()
            .get_mut(&self.id)
            .and_then(|a| a.coverage.take())
        else {
            // No color strokes intersect this tile, but other channels may exist.
            if !filters.input_only {
                for (i, p) in isolated.iter().enumerate() {
                    result[i][3..].copy_from_slice(&p[3..]);
                    written[i] |= marks[i];
                }
            }
            return Ok(());
        };
        let mut ids = Vec::new();
        let mut rgba = Vec::new();
        // Pointwise corrections must not erase the other two channels in UV gutters.
        let pointwise = filters.plan.pointwise_only();
        for (i, p) in isolated.iter().enumerate() {
            if !filters.input_only {
                result[i][3..].copy_from_slice(&p[3..]);
                written[i] |= marks[i];
            }
            if (pointwise || allowed[i] != 0)
                && self
                    .geometry
                    .as_ref()
                    .is_none_or(|g| g.allows(scene, tile.start + i))
            {
                ids.push((tile.start + i) as isize);
                rgba.push(if filters.pass {
                    [result[i][0], result[i][1], result[i][2], 1.]
                } else {
                    [p[0], p[1], p[2], alpha[i]]
                });
            }
        }
        filters
            .plan
            .filter_rgba(&ids, scene.atlas.allowed.len(), &mut rgba)?;
        let mut anchor = PaintAnchors {
            extra: tile
                .anchors
                .borrow_mut()
                .remove(&self.id)
                .unwrap_or_default()
                .extra,
            coverage: (filters.publish & 1 != 0).then(|| vec![0.; result.len()]),
            luminance: (filters.publish & 2 != 0).then(|| vec![0.; result.len()]),
        };
        let mut weights = Vec::with_capacity(ids.len());
        let mut colors = Vec::with_capacity(ids.len());
        for (id, [r, g, b, a]) in ids.iter_mut().zip(rgba) {
            *id -= tile.start as isize;
            let i = *id as usize;
            let color = if a > 0. {
                [r / a, g / a, b / a]
            } else {
                [0.; 3]
            };
            let a = if filters.pass { alpha[i] } else { a };
            let weight = f64::from(a) * filters.blend.opacity;
            if let Some(values) = &mut anchor.coverage {
                values[i] = weight as f32;
            }
            if let Some(values) = &mut anchor.luminance {
                values[i] =
                    (weight * crate::transfer::linear_luminance64(color.map(f64::from))) as f32;
            }
            if !filters.input_only {
                written[i] |= u8::from(a > 0.);
                weights.push(f64::from(a));
                colors.push(color);
            }
        }
        if filters.publish != 0 {
            tile.anchors.borrow_mut().insert(self.id.clone(), anchor);
        }
        if !filters.input_only && !ids.is_empty() {
            filters
                .blend
                .apply(result, &ids, &weights, FillSamples::Narrow(&colors), None);
        }
        Ok(())
    }
}

pub(super) struct DataFilter {
    pub(super) plan: MaskPlan,
    pub(super) pass: bool,
    blend: FillBlend,
    anchor: usize,
}
impl DataFilter {
    pub(super) fn needed(effects: &Value, name: &str, mode: &Value) -> bool {
        mode == "passthrough"
            || effects
                .as_array()
                .into_iter()
                .flatten()
                .any(|e| e["enabled"] == true && e["channel"] == name && e["kind"] != "levels")
    }
    pub(super) fn prepare(
        effects: &Value,
        name: &str,
        mode: &Value,
        blend: &mut FillBlend,
    ) -> Result<Self> {
        let mut active = 0;
        for (i, e) in effects.as_array().into_iter().flatten().enumerate() {
            if i >= 12 {
                return Err("图层滤镜过多".into());
            }
            if e["enabled"] == true && e["channel"] == name {
                active |= 1 << i;
            }
        }
        let plan = MaskPlan::bake(1., effects, active, false)?;
        let original = std::mem::replace(blend, FillBlend::new(blend.column, 1., "normal", None)?);
        Ok(Self {
            plan,
            pass: mode == "passthrough",
            blend: original,
            anchor: crate::material_stack::anchor_index(name).ok_or("不支持该滤镜通道")?,
        })
    }
}

impl Layer {
    // White minus black reveals residual transparency even for partial
    // paint strokes, projected decals and image documents. Only touched
    // data channels are isolated, then blended once with their own mode.
    fn apply_data(
        &self,
        result: &mut [WorkingPixel],
        tile: &TileCoordinates<'_>,
        graph_work: &mut [WorkingPixel],
        written: &mut [u8],
    ) -> Result<()> {
        let scene = tile.surface.ok_or("滤镜缺少 UV 表面")?;
        let mut white = vec![[1.; 14]; result.len()];
        self.apply_raw(&mut white, tile, graph_work, &mut vec![0; result.len()])?;
        let prior = result.to_vec();
        for f in &self.data_filters {
            for p in result.iter_mut() {
                p[f.blend.column] = 0.;
            }
        }
        self.apply_filtered(result, tile, graph_work, written)?;
        for f in &self.data_filters {
            let k = f.blend.column;
            let mut ids = Vec::new();
            let mut rgba = Vec::new();
            let mut amounts = Vec::new();
            for (i, p) in result.iter_mut().enumerate() {
                let ink = std::mem::replace(&mut p[k], prior[i][k]);
                let id = tile.start + i;
                if scene.atlas.allowed[id] == 0
                    || self.geometry.as_ref().is_some_and(|g| !g.allows(scene, id))
                {
                    continue;
                }
                let a = (1. - (white[i][k] - ink)).clamp(0., 1.);
                ids.push(id as isize);
                amounts.push(a);
                rgba.push(if f.pass {
                    [p[k], 0., 0., 1.]
                } else {
                    [ink, 0., 0., a]
                });
            }
            f.plan
                .filter_rgba(&ids, scene.atlas.allowed.len(), &mut rgba)?;
            let mut weights = Vec::new();
            let mut values = Vec::new();
            let mut anchor =
                (self.anchor_channels & (4 << f.anchor) != 0).then(|| vec![0.; result.len()]);
            for (j, id) in ids.iter_mut().enumerate() {
                *id -= tile.start as isize;
                let a = rgba[j][3];
                let v = if a > 0. { rgba[j][0] / a } else { 0. };
                let weight = if f.pass { amounts[j] } else { a };
                weights.push(f64::from(weight));
                values.push([v]);
                if let Some(ref mut px) = anchor {
                    px[*id as usize] = v * weight * f.blend.opacity as f32;
                }
                if weight > 0. {
                    written[*id as usize] |= 1;
                }
            }
            if let Some(px) = anchor {
                tile.anchors
                    .borrow_mut()
                    .entry(self.id.clone())
                    .or_default()
                    .extra[f.anchor] = Some(px);
            }
            if !ids.is_empty() {
                f.blend
                    .apply(result, &ids, &weights, FillSamples::Narrow(&values), None);
            }
        }
        Ok(())
    }
}
