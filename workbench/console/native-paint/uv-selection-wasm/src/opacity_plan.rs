//! Layer order and eligibility for the live backdrop opacity compositor.

use super::{
    layout::{bounds_union, clip_bounds, Bounds},
    placement::{Affine, Placement, IDENTITY_IMAGE_SPACE},
};
use crate::document_dimensions::GRID;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Image<'a> {
    layer_id: &'a str,
    color_space: &'a str,
    width: f64,
    height: f64,
    frame: Option<[f64; 4]>,
    #[serde(default)]
    include_bounds: bool,
    #[serde(borrow)]
    layers: Vec<Layer<'a>>,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Layer<'a> {
    id: &'a str,
    kind: &'a str,
    blend: &'a str,
    parent_id: Option<&'a str>,
    visible: bool,
    opacity: f64,
    clipped: bool,
    mask_enabled: bool,
    blend_if: bool,
    warp: bool,
    embedded: bool,
    edge_decontaminate: bool,
    rotation: f64,
    scale: Option<f64>,
    x: Option<f64>,
    y: Option<f64>,
    stretch: Option<[f64; 2]>,
    pixel_size: Option<[f64; 2]>,
    gradient_clip: Option<Bounds>,
    gradient_transform: Option<[f64; 6]>,
    styles: Option<HashMap<&'a str, Style>>,
    adjustment_type: Option<&'a str>,
    #[serde(borrow)]
    shape: Option<Shape<'a>>,
}

#[derive(Deserialize)]
struct Style {
    #[serde(default)]
    enabled: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Shape<'a> {
    kind: &'a str,
    width: Option<f64>,
    height: Option<f64>,
    corner_radius: Option<f64>,
    stroke: Option<&'a str>,
    fill: Option<&'a str>,
}

impl Layer<'_> {
    fn has_effects(&self) -> bool {
        self.styles
            .as_ref()
            .is_some_and(|styles| styles.values().any(|style| style.enabled))
    }

    fn bounds(&self) -> Option<Bounds> {
        if self.warp || self.has_effects() {
            return None;
        }
        if self.kind == "gradient" {
            return Some(self.gradient_clip.map_or([0., 0., 1., 1.], |clip| {
                clip_bounds(
                    clip,
                    Affine(self.gradient_transform.unwrap_or(IDENTITY_IMAGE_SPACE)),
                )
            }));
        }
        let [width, height] = self.pixel_size?;
        Some(
            Placement {
                width,
                height,
                x: self.x?,
                y: self.y?,
                scale: self.scale?,
                stretch: self.stretch.unwrap_or([1.; 2]),
                rotation: self.rotation,
            }
            .bounds(),
        )
    }
}

#[derive(Serialize)]
pub(super) struct Plan<'a> {
    fill: &'a str,
    planes: Vec<Plane<'a>>,
}

#[derive(Serialize)]
struct Plane<'a> {
    mode: &'a str,
    ids: Vec<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    opacity: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    bounds: Option<Option<Bounds>>,
}

type Children<'a, 'layer> = HashMap<Option<&'a str>, Vec<&'layer Layer<'a>>>;

fn collect<'a>(
    children: &Children<'a, '_>,
    parent: Option<&'a str>,
    base: &str,
    planes: &mut Vec<Plane<'a>>,
    include_bounds: bool,
) -> Option<()> {
    for layer in children.get(&parent).into_iter().flatten() {
        if layer.id == base || !layer.visible || layer.opacity == 0. {
            continue;
        }
        if layer.clipped || layer.blend_if || layer.embedded {
            return None;
        }
        if layer.kind == "group" {
            if layer.blend != "passThrough"
                || layer.opacity != 1.
                || layer.mask_enabled
                || layer.has_effects()
            {
                return None;
            }
            collect(children, Some(layer.id), base, planes, include_bounds)?;
            continue;
        }
        let (mode, opacity) = if layer.kind == "adjustment" {
            if layer.adjustment_type != Some("invert")
                || layer.blend != "normal"
                || layer.edge_decontaminate
            {
                return None;
            }
            ("invert", Some(layer.opacity))
        } else {
            match layer.blend {
                "normal" | "multiply" | "screen" | "overlay" => (layer.blend, None),
                _ => return None,
            }
        };
        let bounds = include_bounds.then(|| {
            if mode == "invert" {
                None
            } else {
                layer.bounds()
            }
        });
        if let Some(last) = planes
            .last_mut()
            .filter(|last| mode == "normal" && last.mode == mode)
        {
            last.ids.push(layer.id);
            if include_bounds {
                last.bounds = Some(
                    last.bounds
                        .flatten()
                        .zip(bounds.flatten())
                        .map(|(a, b)| bounds_union(a, b)),
                );
            }
        } else {
            if planes.len() == 8 {
                return None;
            }
            planes.push(Plane {
                mode,
                ids: vec![layer.id],
                opacity,
                bounds,
            });
        }
    }
    Some(())
}

pub(super) fn plan(input: &[u8]) -> Option<Plan<'_>> {
    let image: Image<'_> = serde_json::from_slice(input).ok()?;
    if image.color_space != "srgb"
        || image.width != GRID
        || image.height != GRID
        || image
            .frame
            .is_some_and(|frame| frame != [0., 0., GRID, GRID])
    {
        return None;
    }
    let mut children = Children::new();
    for layer in &image.layers {
        children.entry(layer.parent_id).or_default().push(layer);
    }
    let base = children
        .get(&None)?
        .iter()
        .find(|layer| layer.visible && !layer.clipped)?;
    if base.id != image.layer_id
        || base.kind != "shape"
        || base.blend != "normal"
        || base.mask_enabled
        || base.blend_if
        || base.warp
        || base.rotation != 0.
        || base.scale != Some(1.)
        || base.x.is_some_and(|x| (x - 0.5).abs() > 1e-12)
        || base.y.is_some_and(|y| (y - 0.5).abs() > 1e-12)
        || base.stretch.is_some_and(|stretch| stretch != [1.; 2])
        || base.has_effects()
    {
        return None;
    }
    let shape = base.shape.as_ref()?;
    if shape.kind != "rectangle"
        || shape.width != shape.height
        || shape.width? < 5.
        || shape.corner_radius.is_some_and(|radius| radius != 0.)
        || shape.stroke.is_some_and(|stroke| !stroke.is_empty())
    {
        return None;
    }
    let fill = shape.fill.filter(|fill| !fill.is_empty())?;
    let mut planes = Vec::new();
    collect(&children, None, base.id, &mut planes, image.include_bounds)?;
    Some(Plan { fill, planes })
}
