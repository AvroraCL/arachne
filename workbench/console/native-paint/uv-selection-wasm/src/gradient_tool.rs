//! Plan edits made with the drawing workspace's gradient handles and presets.

use super::{drawing_validation::gradient_has_extent, placement::Affine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

type Point = [f64; 2];
type Fields = Map<String, Value>;
const IDENTITY: [f64; 6] = [1., 0., 0., 1., 0., 0.];

#[derive(Deserialize, Serialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Linear,
    Radial,
}

#[derive(Deserialize, Serialize, Clone, Copy)]
struct Settings {
    kind: Kind,
    fade: bool,
    flip: bool,
}

#[derive(Deserialize)]
struct Palette {
    foreground: String,
    background: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Target {
    document_id: String,
    layer_id: String,
    mask: bool,
    mask_space: Option<[f64; 6]>,
    mask_warps: usize,
}

impl Target {
    fn prepare_existing_mask(&self, gradient: &mut Fields) {
        if self.mask {
            if self.mask_space.is_some() {
                gradient.entry("maskSpace").or_insert(json!(IDENTITY));
            }
            if self.mask_warps != 0 {
                gradient.entry("maskWarpIndex").or_insert(json!(0));
            }
        }
    }

    fn operation(&self, gradient: Fields, insertion: Option<Fields>) -> Value {
        let mut result = json!({
            "op": "image",
            "action": if insertion.is_some() { "addLayer" } else { "updateLayer" },
            "documentId": self.document_id,
            "layerId": self.layer_id,
        });
        if let Some(insertion) = insertion {
            result["kind"] = json!("gradient");
            result.as_object_mut().unwrap().extend(insertion);
        }
        result["patch"] = if self.mask {
            json!({"maskGradient": gradient, "maskEnabled": true})
        } else {
            json!({"gradient": gradient})
        };
        result
    }
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Handle {
    Start,
    End,
}

#[derive(Deserialize)]
#[serde(tag = "setting", rename_all = "camelCase")]
enum Setting {
    Shape { kind: Kind },
    Preset { fade: bool },
    Reverse,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
enum Request {
    Style {
        settings: Settings,
        colors: Palette,
    },
    #[serde(rename_all = "camelCase")]
    Begin {
        target: Target,
        settings: Settings,
        colors: Palette,
        selection: Option<Fields>,
        previous: Option<Fields>,
        displayed: Option<[Point; 2]>,
        grabbed: Option<Handle>,
        point: Point,
        width: f64,
        space: Option<[f64; 6]>,
        insertion: Option<Fields>,
    },
    Configure {
        target: Option<Target>,
        settings: Settings,
        colors: Palette,
        change: Setting,
        previous: Option<Fields>,
        editable: bool,
    },
    Finish {
        before: Option<Value>,
        gradient: Value,
    },
}

fn reverse_stops(gradient: &mut Fields) {
    for field in ["colors", "alpha"] {
        if let Some(stops) = gradient.get_mut(field).and_then(Value::as_array_mut) {
            stops.reverse();
        }
    }
}

fn style(settings: &Settings, colors: Palette) -> Fields {
    let background = if settings.fade {
        colors.foreground.clone()
    } else {
        colors.background
    };
    let mut result = Fields::from_iter([
        ("kind".into(), json!(settings.kind)),
        ("colors".into(), json!([colors.foreground, background])),
        (
            "alpha".into(),
            json!([1, if settings.fade { 0 } else { 1 }]),
        ),
    ]);
    if settings.flip {
        reverse_stops(&mut result);
    }
    result
}

fn hit(
    point: Point,
    [start, end]: [Point; 2],
    width: f64,
    handle: Option<Handle>,
) -> Option<Handle> {
    let distance = |[x, y]: Point| (x - point[0]).hypot(y - point[1]) * width;
    let (start, end) = (distance(start), distance(end));
    handle.or_else(|| {
        (start.min(end) <= 11.).then_some(if start <= end {
            Handle::Start
        } else {
            Handle::End
        })
    })
}

pub(super) fn process(bytes: &[u8]) -> Value {
    let Ok(request) = serde_json::from_slice(bytes) else {
        return json!({"error": "渐变编辑参数无效"});
    };
    match request {
        Request::Style { settings, colors } => json!(style(&settings, colors)),
        Request::Begin {
            target,
            settings,
            colors,
            selection,
            previous,
            displayed,
            grabbed,
            point,
            width,
            space,
            insertion,
        } => {
            if width <= 0. || !point.iter().all(|n| (0. ..=1.).contains(n)) {
                return Value::Null;
            }
            let grabbed = displayed.and_then(|displayed| hit(point, displayed, width, grabbed));
            let (gradient, handle, anchor) = match (grabbed.zip(displayed), previous) {
                (Some((handle, displayed)), Some(mut gradient)) => {
                    target.prepare_existing_mask(&mut gradient);
                    let opposite = if matches!(handle, Handle::Start) {
                        1
                    } else {
                        0
                    };
                    (gradient, handle, displayed[opposite])
                }
                (_, previous) => {
                    let start = if !target.mask {
                        space.map_or(point, |matrix| Affine(matrix).undo(point))
                    } else {
                        point
                    };
                    let mut gradient = match previous {
                        Some(old)
                            if !target.mask
                                || target.mask_space.is_none() && target.mask_warps == 0 =>
                        {
                            old
                        }
                        _ => {
                            let mut gradient = style(&settings, colors);
                            gradient.extend(selection.unwrap_or_default());
                            gradient
                        }
                    };
                    gradient.insert("start".into(), json!(start));
                    gradient.insert("end".into(), json!(start));
                    if target.mask {
                        if let Some(space) = target.mask_space {
                            gradient.insert("maskSpace".into(), json!(space));
                        }
                        if target.mask_warps != 0 {
                            gradient.insert("maskWarpIndex".into(), json!(target.mask_warps));
                        }
                    }
                    (gradient, Handle::End, point)
                }
            };
            json!({"operation": target.operation(gradient, insertion), "handle": handle, "anchor": anchor})
        }
        Request::Configure {
            target,
            mut settings,
            colors,
            change,
            previous,
            editable,
        } => {
            let current = previous.is_some();
            match change {
                Setting::Shape { kind } => settings.kind = kind,
                Setting::Preset { fade } => settings.fade = fade,
                Setting::Reverse if !current => settings.flip = !settings.flip,
                Setting::Reverse => {}
            }
            let operation = match (target, previous.filter(|_| editable)) {
                (Some(target), Some(mut gradient)) => {
                    match change {
                        Setting::Shape { kind } => {
                            gradient.insert("kind".into(), json!(kind));
                        }
                        Setting::Preset { .. } => {
                            let mut options = settings;
                            if let Some(kind) = gradient
                                .get("kind")
                                .and_then(|kind| Kind::deserialize(kind).ok())
                            {
                                options.kind = kind;
                            }
                            gradient.extend(style(&options, colors));
                        }
                        Setting::Reverse => reverse_stops(&mut gradient),
                    }
                    target.prepare_existing_mask(&mut gradient);
                    target.operation(gradient, None)
                }
                _ => Value::Null,
            };
            json!({"settings": settings, "operation": operation})
        }
        Request::Finish { before, gradient } => {
            let extent = gradient
                .get("start")
                .and_then(|start| Point::deserialize(start).ok())
                .zip(
                    gradient
                        .get("end")
                        .and_then(|end| Point::deserialize(end).ok()),
                )
                .is_some_and(|([x, y], [u, v])| gradient_has_extent(x, y, u, v));
            json!(extent && before.as_ref() != Some(&gradient))
        }
    }
}
