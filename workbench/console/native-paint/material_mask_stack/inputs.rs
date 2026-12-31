use super::{mask_component, Anchor, Coverage, Deserialize, MaskPlan, Op, Scene};
use crate::{
    material_channels::CHANNELS, material_cache::MaterialImage, material_mix::WorkingPixel,
};
use std::sync::Arc;
pub(super) type Image = Arc<MaterialImage>;

#[derive(Deserialize)]
pub(super) struct Texture {
    asset: Option<String>,
    pattern: String,
    projection: String,
    scale: f64,
    rotation: f64,
    #[serde(rename = "offsetX")]
    x: f64,
    #[serde(rename = "offsetY")]
    y: f64,
    #[serde(skip)]
    image: Option<Image>,
}

impl MaskPlan {
    pub(crate) fn needs_below(&self) -> bool {
        self.effects
            .iter()
            .any(|e| matches!(e.op, Op::Compare { .. } | Op::MicroRelief { .. }))
    }
    pub(crate) fn bind_images<E>(
        &mut self,
        mut load: impl FnMut(&str, bool) -> Result<Image, E>,
    ) -> Result<(), E> {
        for effect in &mut self.effects {
            match &mut effect.op {
                Op::Texture { params: t } if t.pattern == "image" => {
                    if let Some(id) = &t.asset {
                        t.image = Some(load(id, false)?);
                    }
                }
                Op::ColorId { asset, image, .. } => *image = Some(load(asset, true)?),
                _ => {}
            }
        }
        Ok(())
    }
}

fn uv(id: usize, side: usize) -> [f64; 2] {
    if crate::material_resolution::proxy(side) {
        return crate::surface_levels::mask_uv(id, side);
    }
    let n = (side - 1).max(1) as f64;
    [(id % side) as f64 / n, 1. - (id / side) as f64 / n]
}

impl Texture {
    pub(super) fn sample(&self, ids: &[isize], scene: &Scene) -> Option<Vec<f32>> {
        let side = scene.atlas_count.isqrt();
        let (s, c) = self.rotation.to_radians().sin_cos();
        let extent = (0..3)
            .map(|i| scene.high[i] - scene.low[i])
            .fold(1e-8, f32::max);
        let coords: Vec<_> = ids
            .iter()
            .map(|&id| {
                let p = |i| {
                    f64::from(
                        (unsafe { mask_component(&scene.points, id as usize, i) } - scene.low[i])
                            / extent,
                    )
                };
                let [u, v] = match self.projection.as_str() {
                    "xy" => [p(0), 1. - p(1)],
                    "xz" => [p(0), 1. - p(2)],
                    "yz" => [p(1), 1. - p(2)],
                    _ => uv(id as usize, side),
                };
                let (x, y) = (u - 0.5, v - 0.5);
                [
                    (c * x + s * y) * self.scale + 0.5 + self.x,
                    (c * y - s * x) * self.scale + 0.5 + self.y,
                ]
            })
            .collect();
        if self.pattern == "image" {
            let (bytes, size) = self.image.as_ref()?.bytes();
            return Some(
                crate::sampling::sample_material_fill::<1>(bytes, size, &coords, true, false)?
                    .into_iter()
                    .map(|[x]| x as f32)
                    .collect(),
            );
        }
        Some(
            coords
                .into_iter()
                .map(|[u, v]| {
                    let x = u.rem_euclid(1.) < 0.5;
                    let y = v.rem_euclid(1.) < 0.5;
                    match self.pattern.as_str() {
                        "checker" => f32::from(x != y),
                        "dots" => f32::from((u.round() - u).hypot(v.round() - v) < 0.32),
                        _ => f32::from(x),
                    }
                })
                .collect(),
        )
    }
}

pub(super) fn id_field(
    image: &Image,
    colors: &[String],
    tolerance: u8,
    ids: &[isize],
    scene: &Scene,
) -> Option<Vec<f32>> {
    let picked = crate::id_selection::Selection::new(colors, tolerance).ok()?;
    let (bytes, [w, h]) = image.bytes();
    let pixels = crate::sampling::GraphImage { bytes, width: w, height: h };
    let side = scene.atlas_count.isqrt();
    Some(
        ids.iter()
            .map(|&id| {
                let [u, v] = uv(id as usize, side);
                let x = ((u * w as f64) as usize).min(w - 1);
                let y = ((v * h as f64) as usize).min(h - 1);
                f32::from(picked.mask(pixels.texel(x + w * y))) / 255.
            })
            .collect(),
    )
}

// Cache a signed difference per tile. A comparison with the mask itself
// is completed later, in stack order, after any earlier generators.
pub(super) fn compare(op: &Op, below: &[WorkingPixel]) -> Option<Vec<f32>> {
    let Op::Compare {
        input,
        against,
        threshold,
        ..
    } = op
    else {
        return None;
    };
    let column = |name: &str| CHANNELS.iter().find(|c| c.name == name).map(|c| c.start);
    let src = column(input)?;
    let dst = column(against);
    Some(
        below
            .iter()
            .map(|px| {
                px[src] - dst.map_or(if against == "mask" { 0. } else { *threshold }, |k| px[k])
            })
            .collect(),
    )
}
pub(super) fn comparison_field<T: Coverage>(
    op: &Op,
    current: &[T],
    ids: &[isize],
    anchor: &Anchor,
) -> Option<Vec<f32>> {
    let Op::Compare {
        against,
        test,
        softness,
        tolerance,
        ..
    } = op
    else {
        return None;
    };
    if anchor.values.is_null() {
        return None;
    }
    let values = unsafe { std::slice::from_raw_parts(anchor.values, anchor.count) };
    ids.iter()
        .zip(current)
        .map(|(&id, &value)| {
            let d = values.get((id - anchor.first) as usize)?
                - if against == "mask" {
                    value.into() as f32
                } else {
                    0.
                };
            let margin = match test.as_str() {
                "less" => -d - tolerance,
                "near" => tolerance - d.abs(),
                _ => d - tolerance,
            };
            Some(if *softness > 0. {
                (0.5 + margin / softness).clamp(0., 1.)
            } else {
                f32::from(margin > 0. || test == "near" && margin == 0.)
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compare_signed_channels_and_mask() {
        let mut px = [[0.; 14]; 2];
        px[0][4] = 0.8;
        px[0][8] = 0.2;
        px[1][4] = 0.4;
        px[1][8] = 0.5;
        let check = |against: &str, test: &str| {
            let op = Op::Compare {
                input: "roughness".into(),
                against: against.into(),
                test: test.into(),
                threshold: 0.5,
                tolerance: 0.15,
                softness: 0.,
            };
            let data = compare(&op, &px).unwrap();
            let anchor = Anchor {
                first: 10,
                count: data.len(),
                values: data.as_ptr(),
            };
            comparison_field(&op, &[1f32, 0.], &[10, 11], &anchor).unwrap()
        };
        assert_eq!(check("height", "near"), [0., 1.]);
        assert_eq!(check("value", "greater"), [1., 0.]);
        assert_eq!(check("mask", "less"), [1., 0.]);
    }
}
