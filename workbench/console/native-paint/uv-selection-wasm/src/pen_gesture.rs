//! Bézier guide geometry and anchor editing in normalized canvas coordinates.

use super::draft::snap_canvas_angle;
use super::pen_path::Anchor;

pub(super) type Point = [f64; 2];

fn snap(point: Point, anchor: Point) -> Point {
    let mut pair = [point[0], point[1], anchor[0], anchor[1]];
    snap_canvas_angle(&mut pair, false);
    [pair[0], pair[1]]
}

pub(super) fn pointer(point: Point, constrain_to: Option<Point>) -> Option<Point> {
    point
        .iter()
        .all(|value| (0.0..=1.0).contains(value))
        .then(|| match constrain_to {
            Some(anchor) => snap(point, anchor).map(|value| value.clamp(0.0, 1.0)),
            None => point,
        })
}

#[derive(Clone, Copy)]
pub(super) enum AnchorDrag {
    Point,
    Incoming,
    Outgoing,
    New,
}

impl AnchorDrag {
    pub(super) fn apply(
        self,
        anchor: &mut Anchor,
        pointer: Point,
        down: Point,
        origin: Point,
        snap_angle: bool,
        independent: bool,
    ) {
        let point_drag = matches!(self, Self::Point);
        let point = if point_drag {
            std::array::from_fn(|axis| pointer[axis] - down[axis] + origin[axis])
        } else {
            pointer
        };
        let point = if snap_angle {
            snap(point, origin)
        } else {
            point
        };
        if point_drag {
            anchor.point = point.map(|value| value.clamp(0.0, 1.0));
            return;
        }
        let direction = std::array::from_fn(|axis| (point[axis] - origin[axis]).clamp(-2.0, 2.0));
        let (edited, opposite) = if matches!(self, Self::Incoming) {
            (&mut anchor.incoming, &mut anchor.outgoing)
        } else {
            (&mut anchor.outgoing, &mut anchor.incoming)
        };
        *edited = Some(direction);
        if matches!(self, Self::New) || !independent {
            *opposite = Some(direction.map(|value| -value));
        }
    }
}

pub(super) fn guide(
    anchors: &mut [[Point; 3]],
    cubics: &mut [[Point; 3]],
    closed: bool,
    cursor: Option<Point>,
) -> usize {
    let count = anchors.len();
    let edges = count - usize::from(!closed);
    for [point, incoming, outgoing] in anchors.iter_mut() {
        for axis in 0..2 {
            incoming[axis] += point[axis];
            outgoing[axis] += point[axis];
        }
    }
    for (index, cubic) in cubics[..edges].iter_mut().enumerate() {
        let [end, incoming, _] = anchors[(index + 1) % count];
        *cubic = [anchors[index][2], incoming, end];
    }
    if let Some(cursor) = cursor {
        cubics[edges] = [anchors[count - 1][2], cursor, cursor];
    }
    edges + usize::from(cursor.is_some())
}
