//! Prepare and sample decals against their frozen registered surface.
use super::{Fill, Layer, ProjectionScene, Result, TileCoordinates, WorkingPixel};
use crate::material_atlas::{FixedTop, MaterialAtlas};
use crate::material_cache::MaterialImage;
use crate::material_mesh::MaterialMesh;
use crate::material_mix::FillSamples;
use crate::material_surface::{DecalMap, PlanarSamples};
use crate::projector::{DecalProjection, SpatialProjector};
use crate::sampling::{sample_material_decal, MaterialUv};
use serde::Deserialize;
use serde_json::Value;
use std::sync::Arc;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PlanarPlacement {
    x: f64,
    y: f64,
    scale: f64,
    rotation: f64,
    #[serde(default = "unit_axes")]
    uv_scale: [f64; 2],
}

fn unit_axes() -> [f64; 2] {
    [1.0, 1.0]
}

enum Placement {
    Canvas(DecalMap),
    Legacy(DecalMap),
    Spatial(SpatialProjector),
    Ready(DecalProjection),
}

pub(super) struct Decal {
    image: Arc<MaterialImage>,
    placement: Placement,
    pub(super) binding: Option<String>,
}

impl Decal {
    pub(super) fn transfer(&mut self, map: &super::uv_transfer::Lookup, allowed: &[u8]) {
        if let Placement::Ready(projection) = &mut self.placement {
            if self.binding.is_some() {
                projection.transfer(|ids| map.sparse(ids, allowed));
            }
        }
    }

    pub(super) fn new(
        entry: &Value,
        image: Arc<MaterialImage>,
        side: usize,
        current: &str,
    ) -> Result<Self> {
        let size = image.bytes().1;
        let placement = if !entry["projector"].is_null() {
            let projector: SpatialProjector = serde_json::from_value(entry["projector"].clone())?;
            Placement::Spatial(projector.with_image(size))
        } else {
            let config: PlanarPlacement = serde_json::from_value(entry.clone())?;
            let canvas = entry["space"] == "uv";
            let plan = DecalMap::prepare(
                [config.x, config.y],
                config.uv_scale,
                config.scale,
                config.rotation,
                side,
                size,
                canvas,
            );
            if canvas {
                Placement::Canvas(plan)
            } else {
                Placement::Legacy(plan)
            }
        };
        let binding = entry["surfaceBinding"]
            .as_str()
            .filter(|key| *key != current)
            .map(str::to_owned);
        Ok(Self {
            image,
            placement,
            binding,
        })
    }

    pub(super) fn requires_top(&self) -> bool {
        matches!(self.placement, Placement::Legacy(_))
    }

    pub(super) fn requires_mesh(&self) -> bool {
        matches!(self.placement, Placement::Spatial(_))
    }

    pub(super) fn prepare(
        &mut self,
        atlas: &MaterialAtlas,
        mesh: Option<&MaterialMesh>,
    ) -> Result<()> {
        if let Placement::Spatial(projector) = &self.placement {
            let mesh = mesh.ok_or("三维贴花缺少登记模型表面")?;
            self.placement = Placement::Ready(DecalProjection::prepare(atlas, mesh, projector)?);
        }
        Ok(())
    }

    pub(super) fn apply(
        &self,
        layer: &Layer,
        tile: &TileCoordinates<'_>,
        scene: &ProjectionScene,
        result: &mut [WorkingPixel],
        written: &mut [u8],
    ) -> Result<()> {
        let allowed = &scene.atlas.allowed;
        let end = tile.start + tile.ids.len();
        match &self.placement {
            Placement::Ready(projection) => {
                let (ids, uv) = projection.tile(tile.start, end, allowed);
                let mask_uv: Vec<_> = ids.iter().map(|&id| tile.uv[id as usize]).collect();
                self.blend(
                    layer,
                    tile,
                    &ids,
                    MaterialUv::Narrow(&uv),
                    MaterialUv::Wide(&mask_uv),
                    result,
                    written,
                )
            }
            Placement::Canvas(plan) | Placement::Legacy(plan) => {
                let reference: Option<&FixedTop> = if self.requires_top() {
                    match &self.binding {
                        Some(key) => scene.references.get(key),
                        None => scene.atlas.top.as_ref(),
                    }
                } else {
                    None
                };
                if let Some(map) = layer
                    .layout
                    .image
                    .as_ref()
                    .filter(|_| self.binding.is_some() || !self.requires_top())
                {
                    let (ids, uv): (Vec<_>, Vec<_>) = (tile.start..end)
                        .filter(|&id| allowed[id] != 0)
                        .filter_map(|id| {
                            let coords = if let Some(top) = reference {
                                let source = map.source(id)?;
                                if top.eligible[source] == 0 {
                                    return None;
                                }
                                top.uv[source].map(f64::from)
                            } else {
                                map.uv(id)?
                            };
                            Some(((id - tile.start) as isize, plan.at(coords)?))
                        })
                        .unzip();
                    return self.blend(
                        layer,
                        tile,
                        &ids,
                        MaterialUv::Wide(&uv),
                        MaterialUv::Wide(&uv),
                        result,
                        written,
                    );
                }
                match plan.tile(allowed, reference, tile.start, end) {
                    PlanarSamples::Canvas(ids, uv) => self.blend(
                        layer,
                        tile,
                        &ids,
                        MaterialUv::Wide(&uv),
                        MaterialUv::Wide(&uv),
                        result,
                        written,
                    ),
                    PlanarSamples::Legacy(ids, uv) => self.blend(
                        layer,
                        tile,
                        &ids,
                        MaterialUv::Narrow(&uv),
                        MaterialUv::Narrow(&uv),
                        result,
                        written,
                    ),
                }
            }
            Placement::Spatial(_) => Err("三维贴花的登记表面尚未准备".into()),
        }
    }

    fn blend(
        &self,
        layer: &Layer,
        tile: &TileCoordinates<'_>,
        ids: &[isize],
        uv: MaterialUv<'_>,
        mask_uv: MaterialUv<'_>,
        result: &mut [WorkingPixel],
        written: &mut [u8],
    ) -> Result<()> {
        if ids.is_empty() {
            return Ok(());
        }
        if layer.inspection {
            return layer.inspect(tile, ids, mask_uv, result);
        }
        let ink = sample::<4, true>(&self.image, uv, true)?;
        let mask = layer.coverage(tile, ids, mask_uv)?;
        let mut weights = Vec::with_capacity(ids.len());
        for (i, (&id, &[_, _, _, alpha])) in ids.iter().zip(&ink).enumerate() {
            let weight = (layer.opacity * alpha) * mask.at(i);
            written[id as usize] |= u8::from(weight > 0.0);
            weights.push(weight);
        }
        for fill in &layer.channels {
            apply_channel(fill, uv, &ink, result, ids, &weights)?;
        }
        Ok(())
    }
}

fn sample<const C: usize, const PREMULTIPLY: bool>(
    image: &MaterialImage,
    uv: MaterialUv<'_>,
    srgb: bool,
) -> Result<Vec<[f64; C]>> {
    let (bytes, size) = image.bytes();
    sample_material_decal::<C, PREMULTIPLY>(bytes, size, uv, srgb)
        .ok_or_else(|| "贴花图像坐标无效".into())
}

fn apply_channel(
    fill: &Fill,
    uv: MaterialUv<'_>,
    ink: &[[f64; 4]],
    result: &mut [WorkingPixel],
    ids: &[isize],
    weights: &[f64],
) -> Result<()> {
    use super::ValueInput::{Normal, Scalar, Srgb};
    if fill.blend.column == 0 {
        let color: Vec<_> = ink
            .iter()
            .map(|&[r, g, b, a]| {
                if a > 0.0 {
                    [r / a, g / a, b / a]
                } else {
                    [0.0; 3]
                }
            })
            .collect();
        fill.blend
            .apply(result, ids, weights, FillSamples::Wide(&color), None);
    } else if let Some(texture) = &fill.texture {
        match fill.constant {
            Scalar(_) => fill.blend.apply(
                result,
                ids,
                weights,
                FillSamples::Wide(&sample::<1, false>(texture, uv, false)?),
                None,
            ),
            Srgb(_) | Normal(_) => fill.blend.apply(
                result,
                ids,
                weights,
                FillSamples::Wide(&sample::<3, false>(
                    texture,
                    uv,
                    matches!(fill.constant, Srgb(_)),
                )?),
                None,
            ),
        }
    } else {
        fill.apply_constant(result, ids, weights);
    }
    Ok(())
}
