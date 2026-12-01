//! Plan edits made with the drawing workspace's gradient handles and presets.

use super::{
    draft::gradient_drag_point,
    drawing_validation::gradient_has_extent,
    placement::{Affine, IDENTITY_IMAGE_SPACE as IDENTITY},
    warp::MaskWarpStep,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

type Point = [f64; 2];
type Fields = Map<String, Value>;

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

    fn operation(&self, gradient: &Fields, insertion: Option<&Fields>) -> Value {
        let mut result = json!({
            "op": "image",
            "action": if insertion.is_some() { "addLayer" } else { "updateLayer" },
            "documentId": self.document_id,
            "layerId": self.layer_id,
        });
        if let Some(insertion) = insertion {
            result["kind"] = json!("gradient");
            result.as_object_mut().unwrap().extend(insertion.clone());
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
    Configure {
        target: Option<Target>,
        settings: Settings,
        colors: Palette,
        change: Setting,
        previous: Option<Fields>,
        editable: bool,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Begin {
    target: Target,
    settings: Settings,
    colors: Palette,
    selection: Option<Fields>,
    previous: Option<Fields>,
    grabbed: Option<Handle>,
    point: Point,
    width: f64,
    space: Option<[f64; 6]>,
    insertion: Option<Fields>,
    #[serde(default)]
    history: Vec<MaskWarpStep>,
}

enum Mapping {
    Identity,
    Layer(Affine),
    Mask {
        current: Affine,
        authored: Affine,
        first_step: usize,
    },
}

impl Mapping {
    fn new(target: &Target, space: Option<[f64; 6]>, gradient: &Fields) -> Self {
        if !target.mask {
            return space.map_or(Self::Identity, |space| Self::Layer(Affine(space)));
        }
        Self::Mask {
            current: Affine(target.mask_space.unwrap_or(IDENTITY)),
            authored: Affine(
                gradient
                    .get("maskSpace")
                    .and_then(|value| <[f64; 6]>::deserialize(value).ok())
                    .unwrap_or(IDENTITY),
            ),
            first_step: gradient
                .get("maskWarpIndex")
                .and_then(Value::as_u64)
                .unwrap_or(0) as usize,
        }
    }

    fn map(&self, point: Point, history: &[MaskWarpStep], inverse: bool) -> Point {
        match self {
            Self::Identity => point,
            Self::Layer(space) if inverse => space.undo(point),
            Self::Layer(space) => space.apply(point),
            Self::Mask {
                current,
                authored,
                first_step,
            } => {
                let steps = history.get(*first_step..).unwrap_or(&[]);
                if inverse {
                    authored.apply(
                        steps
                            .iter()
                            .rev()
                            .fold(current.undo(point), |uv, step| step.map(uv, true)),
                    )
                } else {
                    current.apply(
                        steps
                            .iter()
                            .fold(authored.undo(point), |uv, step| step.map(uv, false)),
                    )
                }
            }
        }
    }
}

pub(super) struct Draft {
    target: Target,
    insertion: Option<Fields>,
    before: Option<Fields>,
    gradient: Fields,
    mapping: Mapping,
    history: Vec<MaskWarpStep>,
    points: [Point; 2],
    anchor: Point,
    handle: usize,
}

#[derive(Serialize)]
pub(super) struct View<'a> {
    start: Point,
    end: Point,
    kind: &'a Value,
    colors: &'a Value,
    alpha: &'a Value,
    usable: bool,
}

const ENDPOINTS: [&str; 2] = ["start", "end"];

fn gradient_points(gradient: &Fields) -> Option<[Point; 2]> {
    Some([
        Point::deserialize(gradient.get("start")?).ok()?,
        Point::deserialize(gradient.get("end")?).ok()?,
    ])
}

impl Draft {
    pub(super) fn open(bytes: &[u8]) -> Option<Self> {
        let Begin {
            target,
            settings,
            colors,
            selection,
            previous,
            grabbed,
            point,
            width,
            space,
            insertion,
            history,
        } = serde_json::from_slice(bytes).ok()?;
        if width <= 0. || !point.iter().all(|n| (0. ..=1.).contains(n)) {
            return None;
        }
        let existing = previous.as_ref().and_then(|gradient| {
            let mapping = Mapping::new(&target, space, gradient);
            let displayed =
                gradient_points(gradient)?.map(|point| mapping.map(point, &history, false));
            hit(point, displayed, width, grabbed).map(|handle| (handle, displayed))
        });
        let (gradient, handle, anchor) = if let Some((handle, displayed)) = existing {
            let mut gradient = previous.clone()?;
            target.prepare_existing_mask(&mut gradient);
            let handle = usize::from(matches!(handle, Handle::End));
            (gradient, handle, displayed[1 - handle])
        } else {
            let start = if target.mask {
                point
            } else {
                space.map_or(point, |matrix| Affine(matrix).undo(point))
            };
            let mut gradient = match &previous {
                Some(old)
                    if !target.mask || target.mask_space.is_none() && target.mask_warps == 0 =>
                {
                    old.clone()
                }
                _ => {
                    let mut gradient = style(&settings, colors);
                    gradient.extend(selection.unwrap_or_default());
                    gradient
                }
            };
            for key in ENDPOINTS {
                gradient.insert(key.into(), json!(start));
            }
            if target.mask {
                if let Some(space) = target.mask_space {
                    gradient.insert("maskSpace".into(), json!(space));
                }
                if target.mask_warps != 0 {
                    gradient.insert("maskWarpIndex".into(), json!(target.mask_warps));
                }
            }
            (gradient, 1, point)
        };
        let points = gradient_points(&gradient)?;
        let mapping = Mapping::new(&target, space, &gradient);
        Some(Self {
            target,
            before: previous,
            insertion,
            gradient,
            mapping,
            history,
            points,
            anchor,
            handle,
        })
    }

    pub(super) fn move_handle(&mut self, [x, y]: Point, snap: bool) {
        let mut controls = [x, y, self.anchor[0], self.anchor[1]];
        gradient_drag_point(&mut controls, snap);
        let mapped = self
            .mapping
            .map([controls[0], controls[1]], &self.history, true);
        if mapped != self.points[self.handle] {
            self.points[self.handle] = mapped;
            self.gradient
                .insert(ENDPOINTS[self.handle].into(), json!(mapped));
        }
    }

    fn usable(&self) -> bool {
        let [[x, y], [u, v]] = self.points;
        gradient_has_extent(x, y, u, v)
    }

    pub(super) fn view(&self) -> View<'_> {
        let [start, end] = self
            .points
            .map(|point| self.mapping.map(point, &self.history, false));
        View {
            start,
            end,
            kind: &self.gradient["kind"],
            colors: &self.gradient["colors"],
            alpha: &self.gradient["alpha"],
            usable: self.usable(),
        }
    }

    pub(super) fn operation(&self, commit: bool) -> Option<Value> {
        if !self.usable() {
            return None;
        }
        if commit
            && self.before.as_ref().is_some_and(|before| {
                before.len() == self.gradient.len()
                    && gradient_points(before) == Some(self.points)
                    && before
                        .iter()
                        .filter(|(key, _)| !ENDPOINTS.contains(&key.as_str()))
                        .all(|(key, value)| self.gradient.get(key) == Some(value))
            })
        {
            return None;
        }
        Some(
            self.target
                .operation(&self.gradient, self.insertion.as_ref()),
        )
    }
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
                    target.operation(&gradient, None)
                }
                _ => Value::Null,
            };
            json!({"settings": settings, "operation": operation})
        }
    }
}
