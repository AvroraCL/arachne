//! Geometry and pending edits for the canvas text tool.

use super::{
    document_command::is_editor_space,
    document_dimensions::GRID,
    placement::{placed_image_point, unplace_image_point, Affine},
    warp::{optional_warp, quad_css_transform, SavedGeometry},
    Point,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Clone, Copy, PartialEq, Deserialize, Serialize)]
struct Paragraph {
    width: f64,
    height: f64,
}

#[derive(Deserialize)]
struct Raster {
    dimensions: Point,
    placement: [f64; 6],
    offset: Point,
    #[serde(default, deserialize_with = "optional_warp")]
    warp: Option<SavedGeometry>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Open {
    point: Point,
    font_size: f64,
    paragraph: Option<Paragraph>,
    original: Option<String>,
    raster: Option<Raster>,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
enum Command {
    Draw {
        point: Point,
        distance: f64,
    },
    Placement,
    Layout {
        canvas: [f64; 6],
        stage: Point,
        scroll: f64,
    },
    ResizeStart {
        point: Point,
        client: Point,
        scale: Option<f64>,
    },
    Resize {
        point: Point,
        client: Point,
    },
    ResizeEnd {
        keep: bool,
    },
    Commit {
        content: String,
    },
}

#[derive(Serialize)]
struct Layout {
    width: f64,
    height: f64,
    transform: String,
    scale: Option<f64>,
    paragraph: Option<Paragraph>,
}

struct Resize {
    start: Point,
    original: Paragraph,
    scale: Option<f64>,
}

pub(super) struct Draft {
    origin: Point,
    point: Point,
    font_size: f64,
    paragraph: Option<Paragraph>,
    original_paragraph: Option<Paragraph>,
    original_text: Option<String>,
    raster: Option<Raster>,
    resize: Option<Resize>,
}

fn matrix(values: &[f64]) -> String {
    values
        .iter()
        .map(f64::to_string)
        .collect::<Vec<_>>()
        .join(",")
}

impl Draft {
    pub(super) fn open(bytes: &[u8]) -> Option<Self> {
        let Open {
            point,
            font_size,
            paragraph,
            original,
            raster,
        } = serde_json::from_slice(bytes).ok()?;
        Some(Self {
            origin: point,
            point,
            font_size,
            paragraph,
            original_paragraph: paragraph,
            original_text: original,
            raster,
            resize: None,
        })
    }

    fn layout(&self, canvas: Affine, [wide, tall]: Point, scroll: f64) -> Layout {
        let raster = self.raster.as_ref();
        let warp = raster.and_then(|raster| raster.warp.as_ref());
        let intrinsic = raster.map_or(0., |raster| raster.dimensions[0]);
        let width = self.paragraph.map_or_else(
            || {
                if warp.is_some_and(|warp| !warp.is_mesh()) {
                    intrinsic
                } else {
                    intrinsic.clamp(440., 1600.)
                }
            },
            |paragraph| paragraph.width,
        );
        let height = self
            .paragraph
            .map_or((self.font_size * 1.4).max(scroll), |paragraph| {
                paragraph.height
            });
        let mut scale = None;
        let transform = if let Some((raster, warp)) = raster.zip(warp) {
            let project = |point| canvas.apply(placed_image_point(raster.placement, point));
            if warp.is_mesh() {
                let [mut left, mut top, mut bottom] =
                    [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY];
                for &point in warp.points() {
                    let [x, y] = project(point);
                    left = left.min(x);
                    top = top.min(y);
                    bottom = bottom.max(y);
                }
                let factor = (24. / self.font_size)
                    .min((wide - 28.) / width)
                    .min((tall - 28.) / height);
                let x = left.min(wide - width * factor - 14.).max(14.);
                let box_height = height * factor;
                let y = if top > box_height + 28. {
                    top - box_height - 14.
                } else {
                    (bottom + 14.).min(tall - box_height - 14.)
                };
                scale = Some(factor);
                format!("translate({x}px,{}px) scale({factor})", y.max(14.))
            } else {
                let corners: [[f64; 2]; 4] = warp.points().try_into().expect("projective quad");
                let [w, h] = raster.dimensions;
                let [dx, dy] = raster.offset;
                let css = quad_css_transform(corners.map(project), w, h);
                format!("matrix3d({}) translate({dx}px,{dy}px)", matrix(&css))
            }
        } else {
            let project = |[x, y]: Point| {
                canvas.apply(if let Some(raster) = raster {
                    let [dx, dy] = raster.offset;
                    let [w, h] = raster.dimensions;
                    placed_image_point(raster.placement, [(x + dx) / w, (y + dy) / h])
                } else {
                    [self.point[0] + x / GRID, self.point[1] + y / GRID]
                })
            };
            let [x, y] = project([0., 0.]);
            let [u, v] = project([1., 0.]);
            let [s, t] = project([0., 1.]);
            format!("matrix({})", matrix(&[u - x, v - y, s - x, t - y, x, y]))
        };
        Layout {
            width,
            height,
            transform,
            scale,
            paragraph: self.paragraph,
        }
    }

    fn pixels(&self, point: Point, client: Point, scale: Option<f64>) -> Option<Point> {
        if let Some(scale) = scale.filter(|&scale| scale != 0.) {
            return Some(client.map(|value| value / scale));
        }
        let Some(raster) = &self.raster else {
            return Some(point.map(|value| value * GRID));
        };
        let local = unplace_image_point(raster.placement, point);
        let [x, y] = if let Some(warp) = &raster.warp {
            warp.map(local, true)?
        } else {
            local
        };
        Some([
            x * raster.dimensions[0] - raster.offset[0],
            y * raster.dimensions[1] - raster.offset[1],
        ])
    }

    pub(super) fn command(&mut self, bytes: &[u8]) -> Value {
        let Ok(command) = serde_json::from_slice(bytes) else {
            return json!({"error":"画布文字参数无效"});
        };
        match command {
            Command::Draw { point, distance } => {
                let [x, y] = point.map(|value| value.clamp(0., 1.));
                let [u, v] = self.origin;
                let width = ((x - u).abs() * GRID).round();
                let height = ((y - v).abs() * GRID).round();
                self.paragraph = (distance > 5. && width >= 16. && height >= 16.)
                    .then_some(Paragraph { width, height });
                self.point = if self.paragraph.is_some() {
                    [x.min(u), y.min(v)]
                } else {
                    self.origin
                };
                json!(self.paragraph.is_some())
            }
            Command::Placement => json!({"point": self.point, "box": self.paragraph}),
            Command::Layout {
                canvas,
                stage,
                scroll,
            } => json!(self.layout(Affine(canvas), stage, scroll)),
            Command::ResizeStart {
                point,
                client,
                scale,
            } => {
                self.resize = self.paragraph.zip(self.pixels(point, client, scale)).map(
                    |(original, start)| Resize {
                        start,
                        original,
                        scale,
                    },
                );
                json!(self.resize.is_some())
            }
            Command::Resize { point, client } => {
                if let Some(resize) = &self.resize {
                    if let Some([x, y]) = self.pixels(point, client, resize.scale) {
                        let size = |value: f64| value.round().clamp(16., GRID);
                        self.paragraph = Some(Paragraph {
                            width: size(resize.original.width + (x - resize.start[0])),
                            height: size(resize.original.height + (y - resize.start[1])),
                        });
                    }
                }
                Value::Null
            }
            Command::ResizeEnd { keep } => {
                if let Some(resize) = self.resize.take().filter(|_| !keep) {
                    self.paragraph = Some(resize.original);
                }
                Value::Null
            }
            Command::Commit { content } => {
                let empty = content.trim_matches(is_editor_space).is_empty();
                if self.original_text.is_some() && empty {
                    return json!({"action":"empty"});
                }
                if empty
                    || self.original_text.as_ref() == Some(&content)
                        && self.original_paragraph == self.paragraph
                {
                    return json!({"action":"close"});
                }
                json!({"action":"save", "content":content, "box":self.paragraph, "point":self.point})
            }
        }
    }
}
