//! Geometry and SVG data for the editable image curve panel.

use super::curve_geometry::curve_handles;
use super::drawing_adjustment::{valid_curve, CHANNELS, MAX_CURVE_POINTS};
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fmt::Write;
use std::mem::size_of;

#[derive(Serialize)]
struct Graph {
    path: String,
    limits: Option<[f64; 2]>,
}

fn limits(points: &[[f64; 2]], index: usize) -> [f64; 2] {
    let previous = if index == 0 {
        0.0
    } else {
        points[index - 1][0] + 1.0
    };
    let next = points.get(index + 1).map_or(255.0, |point| point[0] - 1.0);
    [previous, next]
}

fn graph(points: &[[f64; 2]], selected: Option<usize>) -> Graph {
    let mut handles = [[0.0; 4]; MAX_CURVE_POINTS - 1];
    curve_handles(points, &mut handles);
    let [first_x, first_y] = points[0];
    let mut path = format!("M{first_x} {}", 255.0 - first_y);
    for ([x, y], [a, b, c, d]) in points[1..].iter().zip(handles) {
        let _ = write!(path, " C{a} {b} {c} {d} {x} {}", 255.0 - y);
    }
    Graph {
        path,
        limits: selected.map(|index| limits(points, index)),
    }
}

// Point coordinates stay in byte space. At its nonnegative bounds Rust and
// the editor both round half values up before applying neighboring limits.
fn byte(value: f64, low: f64, high: f64) -> f64 {
    let bounded = value.round().max(low).min(high);
    if bounded == 0.0 {
        0.0
    } else {
        bounded
    }
}

type Point = [f64; 2];
pub(super) type Curves = IndexMap<String, Vec<Point>>;

#[derive(Deserialize)]
struct Open {
    points: Value,
    channel: String,
    selected: Option<i32>,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
enum Edit {
    Press { hit: Option<usize>, point: Point },
    Move { point: Point },
    Coordinate { axis: usize, value: f64 },
    Nudge { delta: Point, coarse: bool },
    Remove { hit: Option<usize> },
    Channel { channel: String },
}

#[derive(Serialize)]
pub(super) struct View<'a> {
    channel: &'a str,
    points: &'a [Point],
    selected: i32,
    #[serde(flatten)]
    graph: Graph,
}

pub(super) struct Session {
    curves: Curves,
    channel: String,
    selected: Option<usize>,
    before: Option<(Vec<Point>, Option<usize>)>,
}

impl Session {
    pub(super) fn open(bytes: &[u8]) -> Option<Self> {
        let Open {
            points,
            channel,
            selected,
        } = serde_json::from_slice(bytes).ok()?;
        if points.as_object()?.len() != CHANNELS.len()
            || !CHANNELS.iter().all(|(key, _)| valid_curve(&points[key]))
        {
            return None;
        }
        let curves: Curves = serde_json::from_value(points).ok()?;
        let channel = if curves.contains_key(&channel) {
            channel
        } else {
            "rgb".into()
        };
        let selected = selected
            .and_then(|index| usize::try_from(index).ok())
            .filter(|&index| index < curves[&channel].len());
        Some(Self {
            curves,
            channel,
            selected,
            before: None,
        })
    }

    pub(super) fn view(&self) -> View<'_> {
        let points = &self.curves[&self.channel];
        View {
            channel: &self.channel,
            points,
            selected: self.selected.map_or(-1, |index| index as i32),
            graph: graph(points, self.selected),
        }
    }

    pub(super) fn curves(&self) -> &Curves {
        &self.curves
    }

    fn begin(&mut self) {
        if self.before.is_none() {
            self.before = Some((self.curves[&self.channel].clone(), self.selected));
        }
    }

    pub(super) fn finish(&mut self, commit: bool) -> Option<&Curves> {
        let (points, selected) = self.before.take()?;
        if !commit {
            self.curves[&self.channel] = points;
            self.selected = selected;
            return None;
        }
        (self.curves[&self.channel] != points).then_some(&self.curves)
    }

    fn press(&mut self, hit: Option<usize>, [x, y]: Point) -> u32 {
        let points = &self.curves[&self.channel];
        let (index, insert) = if let Some(index) = hit {
            if index >= points.len() {
                return 0;
            }
            (index, None)
        } else {
            if !(0.0..=255.0).contains(&x) || !(0.0..=255.0).contains(&y) {
                return 0;
            }
            let x = byte(x, 0.0, 255.0);
            let index = points.partition_point(|point| point[0] < x);
            if points[index][0] == x {
                (index, None)
            } else if points.len() < MAX_CURVE_POINTS {
                (index, Some([x, byte(y, 0.0, 255.0)]))
            } else {
                return 0;
            }
        };
        self.begin();
        self.selected = Some(index);
        if let Some(point) = insert {
            self.curves[&self.channel].insert(index, point);
            2
        } else {
            1
        }
    }

    fn move_point(&mut self, [x, y]: Point) -> u32 {
        let Some(index) = self.selected else {
            return 0;
        };
        let points = &self.curves[&self.channel];
        let bounded = if index == 0 || index + 1 == points.len() {
            points[index][0]
        } else {
            let [min, max] = limits(points, index);
            byte(x, min, max)
        };
        let point = [bounded, byte(y, 0.0, 255.0)];
        if point == points[index] {
            return 1;
        }
        self.begin();
        self.curves[&self.channel][index] = point;
        2
    }

    pub(super) fn edit(&mut self, bytes: &[u8]) -> u32 {
        let Ok(edit) = serde_json::from_slice(bytes) else {
            return 0;
        };
        match edit {
            Edit::Press { hit, point } => self.press(hit, point),
            Edit::Move { point } => self.move_point(point),
            Edit::Coordinate { axis, value } => {
                let Some(index) = self.selected else {
                    return 0;
                };
                let mut point = self.curves[&self.channel][index];
                let Some(slot) = point.get_mut(axis) else {
                    return 0;
                };
                *slot = value;
                self.move_point(point)
            }
            Edit::Nudge { delta, coarse } => {
                let Some(index) = self.selected else {
                    return 0;
                };
                let [x, y] = self.curves[&self.channel][index];
                let unit = if coarse { 10.0 } else { 1.0 };
                self.move_point([x + delta[0] * unit, y + delta[1] * unit])
            }
            Edit::Remove { hit } => {
                let Some(index) = hit.or(self.selected) else {
                    return 0;
                };
                let count = self.curves[&self.channel].len();
                if index == 0 || index >= count - 1 {
                    return 0;
                }
                self.begin();
                self.curves[&self.channel].remove(index);
                self.selected = None;
                2
            }
            Edit::Channel { channel } if self.curves.contains_key(&channel) => {
                self.finish(false);
                self.channel = channel;
                self.selected = None;
                1
            }
            Edit::Channel { .. } => 0,
        }
    }
}

pub(super) fn histogram(bytes: &[u8]) -> Option<[String; 4]> {
    const BINS: usize = 256;
    const CHANNEL_BYTES: usize = BINS * size_of::<f64>();
    let channels = <&[u8; 4 * CHANNEL_BYTES]>::try_from(bytes).ok()?;
    let mut paths = std::array::from_fn(|_| String::with_capacity(3000));
    for (channel, path) in channels.chunks_exact(CHANNEL_BYTES).zip(&mut paths) {
        path.push_str("M0 255");
        for (x, &bin) in channel.as_chunks::<8>().0.iter().enumerate() {
            let height = f64::from_le_bytes(bin);
            if !(0.0..=255.0).contains(&height) {
                return None;
            }
            // Match toFixed(1) for exact quarter ties. The other finite ties
            // in this range (x.75) already round up with Rust formatting.
            if height.fract() == 0.25 {
                let _ = write!(path, " L{x} {}.3", height.trunc());
            } else {
                let _ = write!(path, " L{x} {height:.1}");
            }
        }
        path.push_str(" L255 255Z");
    }
    Some(paths)
}
