//! Determine the canvas region affected by draft and saved layer moves.

use super::{
    layout::{bounds_union, transform_image_layout_bounds, Bounds, LayoutScale},
    placement::Placement,
    Point,
};
use serde::Deserialize;
use serde_json::{json, Value};

pub(super) const PROPERTIES: &[&str] = &[
    "opacity",
    "blend",
    "visible",
    "maskEnabled",
    "maskDensity",
    "maskFeather",
    "x",
    "y",
    "scale",
    "rotation",
    "stretch",
];

#[derive(Deserialize)]
struct Layer {
    id: String,
    kind: String,
    parented: bool,
    clipped: bool,
    warped: bool,
    styled: bool,
    placement: Option<Placement>,
}

impl Layer {
    fn depends_on_stack(&self) -> bool {
        self.parented || matches!(self.kind.as_str(), "adjustment" | "group")
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Transform {
    layer_ids: Vec<String>,
    pivot: Point,
    offset: Point,
    scale: LayoutScale,
    angle: f64,
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Edit {
    UpdateLayer {
        layer_id: String,
        next: Option<Placement>,
        properties: Vec<String>,
    },
    LayoutLayers {
        transforms: Vec<Transform>,
    },
}

#[derive(Deserialize)]
struct Request {
    layers: Vec<Layer>,
    edit: Edit,
}

impl Request {
    fn damage(&self) -> Option<Bounds> {
        match &self.edit {
            Edit::UpdateLayer {
                layer_id,
                next,
                properties,
            } => {
                if properties
                    .iter()
                    .any(|key| !PROPERTIES.contains(&key.as_str()))
                {
                    return None;
                }
                let index = self.layers.iter().position(|layer| layer.id == *layer_id)?;
                let layer = &self.layers[index];
                if layer.parented
                    || layer.warped
                    || layer.styled
                    || self.layers[index + 1..].iter().any(Layer::depends_on_stack)
                {
                    return None;
                }
                Some(bounds_union(
                    layer.placement.as_ref()?.bounds(),
                    next.as_ref()?.bounds(),
                ))
            }
            Edit::LayoutLayers { transforms } => {
                if self
                    .layers
                    .iter()
                    .any(|layer| layer.depends_on_stack() || layer.clipped || layer.styled)
                {
                    return None;
                }
                let mut damage = None;
                for transform in transforms {
                    for id in &transform.layer_ids {
                        let layer = self.layers.iter().find(|layer| layer.id == *id)?;
                        if layer.warped {
                            return None;
                        }
                        let old = layer.placement.as_ref()?.bounds();
                        let mut new = old;
                        let [px, py] = transform.pivot;
                        let [dx, dy] = transform.offset;
                        transform_image_layout_bounds(
                            &mut new,
                            px,
                            py,
                            dx,
                            dy,
                            transform.scale.axes()[0],
                            transform.scale.axes()[1],
                            transform.angle,
                        );
                        let bounds = bounds_union(old, new);
                        damage = Some(damage.map_or(bounds, |prior| bounds_union(prior, bounds)));
                    }
                }
                damage
            }
        }
    }
}

pub(super) fn plan(bytes: &[u8]) -> Value {
    match serde_json::from_slice::<Request>(bytes) {
        Ok(request) => json!(request.damage()),
        Err(error) => json!({ "error": error.to_string() }),
    }
}

#[derive(Deserialize)]
struct Snapshot {
    id: String,
    embedded: bool,
    layout: Option<serde_json::Map<String, Value>>,
}

#[derive(Deserialize)]
struct Revisions {
    before: Vec<Snapshot>,
    after: Vec<Snapshot>,
}

impl Revisions {
    fn changed(&self) -> Option<(usize, Vec<&'static str>)> {
        if self.before.len() != self.after.len() {
            return None;
        }
        let mut result = None;
        for (index, (before, after)) in self.before.iter().zip(&self.after).enumerate() {
            if before.id != after.id || after.embedded {
                return None;
            }
            let Some(next) = &after.layout else { continue };
            let fields: Vec<_> = PROPERTIES
                .iter()
                .copied()
                .filter(|key| {
                    before.layout.as_ref().and_then(|layout| layout.get(*key)) != next.get(*key)
                })
                .collect();
            if !fields.is_empty() {
                if result.is_some() {
                    return None;
                }
                result = Some((index, fields));
            }
        }
        result
    }
}

pub(super) fn saved_change(bytes: &[u8]) -> Value {
    match serde_json::from_slice::<Revisions>(bytes) {
        Ok(request) => json!(request.changed()),
        Err(error) => json!({"error": error.to_string()}),
    }
}
