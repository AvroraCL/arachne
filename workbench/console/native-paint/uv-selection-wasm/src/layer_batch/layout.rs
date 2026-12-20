//! Resolve a drawing transform against the layer tree before applying it.

use super::{ids, locked, Batch, Error, Request, Tree, INVALID_SELECTION};
use crate::layout::{LayoutScale, Transform};
use crate::placement::{transform_image_space, IDENTITY_IMAGE_SPACE};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Serialize)]
pub(super) struct Selection {
    targets: Vec<usize>,
    roots: Vec<usize>,
    masks: Vec<usize>,
}

pub(super) fn targets(tree: &Tree<'_>, batch: Batch) -> Result<Selection, Error> {
    for &index in &batch.affected {
        let ancestors = std::iter::successors(Some(index), |&i| tree.parents[i]);
        if ancestors
            .into_iter()
            .any(|i| tree.layers[i].position_locked)
        {
            return Err(locked("图层位置已锁定"));
        }
    }
    if batch.affected.iter().any(|&index| tree.locked(index)) {
        return Err(locked("所选图层或组内图层已锁定"));
    }
    if batch
        .roots
        .iter()
        .any(|&index| tree.layers[index].kind == "adjustment")
    {
        return Err("请将调整层和素材成组后一起变换，或解除链接后单独移动调整层蒙版".into());
    }
    let targets: Vec<_> = batch
        .affected
        .iter()
        .copied()
        .filter(|&index| {
            matches!(
                tree.layers[index].kind.as_str(),
                "shape" | "image" | "pixel" | "gradient"
            )
        })
        .collect();
    if targets.is_empty() {
        return Err("请选择包含素材或渐变的图层。单独移动调整范围时，请解除链接并选中蒙版".into());
    }
    let masks = batch
        .affected
        .into_iter()
        .filter(|&index| {
            let layer = &tree.layers[index];
            !layer.mask_unlinked
                && (layer.mask_enabled || layer.mask_strokes || layer.mask_gradient)
        })
        .collect();
    Ok(Selection {
        targets,
        roots: batch.roots,
        masks,
    })
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Geometry {
    position: Option<[f64; 4]>,
    stretch: Option<[f64; 2]>,
    dimensions: Option<[f64; 2]>,
    warp: Option<Value>,
    mask_transform: Option<[f64; 6]>,
    gradient_transform: Option<[f64; 6]>,
}

impl Geometry {
    // Canvas-axis scaling in a rotated layer's local frame is R^-1 S R.
    // Keep its diagonal in the editable stretch. When the axes are oblique
    // the remaining shear belongs in the existing warp, without rasterizing.
    fn stretch_patch(&self, patch: &mut Value, angle: f64, sx: f64, sy: f64) -> Result<(), Error> {
        let [u, v] = self.stretch.unwrap_or([1.; 2]);
        let (s, c) = angle.to_radians().sin_cos();
        let a = sx * c * c + sy * s * s;
        let b = sx * s * s + sy * c * c;
        let cross = (sy - sx) * s * c;
        let stretch = [u * a, v * b];
        if !stretch.iter().all(|n| (0.05..=8.).contains(&n.abs())) {
            return Err("图层拉伸超出范围，请减小变换幅度".into());
        }
        patch["stretch"] = json!(stretch);
        if cross.abs() < 1e-12 {
            return Ok(());
        }
        let [w, h] = self
            .dimensions
            .filter(|[w, h]| *w > 0. && *h > 0.)
            .ok_or("缺少图层尺寸")?;
        let ratio = (h * v) / (w * u);
        let mut warp = self
            .warp
            .clone()
            .unwrap_or_else(|| json!({"mode":"distort","points":[[0,0],[1,0],[1,1],[0,1]]}));
        for point in warp["points"].as_array_mut().ok_or("图层变形参数无效")? {
            let [x, y] = crate::drawing_validation::vector::<2>(point).ok_or("图层变形参数无效")?;
            *point = json!([
                x + (y - 0.5) * cross * ratio / a,
                y + (x - 0.5) * cross / (ratio * b)
            ]);
        }
        if !crate::warp::valid_saved_warp(&warp) {
            return Err("图层变形超出范围，请减小变换幅度".into());
        }
        patch["warp"] = warp;
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LayoutEdit {
    #[serde(default)]
    layer_ids: Value,
    pivot: [f64; 2],
    offset: [f64; 2],
    scale: LayoutScale,
    angle: f64,
}

impl LayoutEdit {
    fn valid(&self) -> bool {
        self.pivot
            .iter()
            .chain(&self.offset)
            .all(|n| n.abs() <= 8.0)
            && !matches!(self.scale, LayoutScale::Uniform(n) if n < 0.)
            && self
                .scale
                .axes()
                .iter()
                .all(|n| (0.05..=8.0).contains(&n.abs()))
            && self.angle.abs() <= 360.0
    }

    fn transform_space(&self, space: Option<[f64; 6]>) -> [f64; 6] {
        let mut space = space.unwrap_or(IDENTITY_IMAGE_SPACE);
        let [x, y] = self.pivot;
        let [dx, dy] = self.offset;
        transform_image_space(
            &mut space,
            x,
            y,
            dx,
            dy,
            self.scale.axes()[0],
            self.scale.axes()[1],
            self.angle,
        );
        space
    }

    fn layer_edits(
        &self,
        tree: &Tree<'_>,
        selection: Selection,
        edits: &mut Vec<Value>,
    ) -> Result<(), Error> {
        let transform = Transform::new(self.pivot, self.offset, self.scale.axes(), self.angle);
        for index in selection.masks {
            let geometry = tree.layers[index].layout.as_ref();
            let space = self.transform_space(geometry.and_then(|value| value.mask_transform));
            edits.push(json!({"index":index,"patch":{"maskTransform":space}}));
        }
        for index in selection.targets {
            let layer = &tree.layers[index];
            let geometry = layer.layout.as_ref();
            let edit = match layer.kind.as_str() {
                "pixel" => json!({"index":index,"stroke":{"transformUV":{
                    "rect":[0,0,1,1],"pivot":self.pivot,"offset":self.offset,"scale":self.scale.axes(),
                    "angle":self.angle,"interpolation":"linear"
                }}}),
                "gradient" => {
                    let space =
                        self.transform_space(geometry.and_then(|value| value.gradient_transform));
                    json!({"index":index,"patch":{"gradientTransform":space}})
                }
                _ => {
                    let geometry = geometry.ok_or("图层变换参数无效")?;
                    let mut position = geometry.position.ok_or("图层变换参数无效")?;
                    let [sx, sy] = self.scale.axes();
                    // A single reflection reverses the layer's rotation.
                    if sx * sy < 0. {
                        position[3] = -position[3];
                    }
                    let [x, y, scale, rotation] = transform.layer_pose(position, self.angle);
                    let mut patch = json!({"x":x,"y":y,"scale":scale,"rotation":rotation});
                    if sx.abs() != sy.abs() || sx < 0. || sy < 0. {
                        let mut mirrored = geometry.clone();
                        let [u, v] = geometry.stretch.unwrap_or([1.; 2]);
                        mirrored.stretch = Some([u * sx.signum(), v * sy.signum()]);
                        let [a, b] = if sx.abs() == sy.abs() {
                            [1.; 2]
                        } else {
                            [sx.abs(), sy.abs()]
                        };
                        mirrored.stretch_patch(&mut patch, position[3], a, b)?;
                    }
                    json!({"index":index,"patch":patch})
                }
            };
            edits.push(edit);
        }
        Ok(())
    }
}

pub(super) fn transforms(request: &Request) -> Result<Value, Error> {
    let transforms = request
        .transforms
        .as_array()
        .filter(|transforms| (1..=request.layers.len()).contains(&transforms.len()))
        .ok_or("请选择要变换的图层")?;
    let tree = Tree::new(&request.layers)?;
    let mut moved = vec![false; request.layers.len()];
    let mut edits = Vec::new();
    for transform in transforms {
        let transform = serde_json::from_value::<LayoutEdit>(transform.clone())
            .map_err(|_| "图层变换参数无效")?;
        if !transform.valid() {
            return Err("图层变换参数无效".into());
        }
        let members = ids(
            &transform.layer_ids,
            request.layers.len(),
            INVALID_SELECTION,
        )?;
        let plan = targets(&tree, tree.batch(&members)?)?;
        let changed = plan.targets.iter().chain(&plan.masks);
        if changed.clone().any(|&index| moved[index]) {
            return Err("同一图层只能变换一次".into());
        }
        for &index in changed {
            moved[index] = true;
        }
        transform.layer_edits(&tree, plan, &mut edits)?;
    }
    Ok(json!(edits))
}
