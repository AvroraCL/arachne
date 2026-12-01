use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const EPSILON: f64 = 1e-8;

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Axis {
    X,
    Y,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum Node {
    Area {
        id: String,
    },
    Split {
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<String>,
        axis: Axis,
        ratio: f64,
        first: Box<Node>,
        second: Box<Node>,
    },
}

impl Node {
    fn leaf_mut(&mut self, id: &str) -> Option<&mut Node> {
        match self {
            Self::Area { id: leaf } if *leaf == id => Some(self),
            Self::Area { .. } => None,
            Self::Split { first, second, .. } => first.leaf_mut(id).or_else(|| second.leaf_mut(id)),
        }
    }

    fn swap_ids(&mut self, a: &str, b: &str) {
        match self {
            Self::Area { id } if id == a => b.clone_into(id),
            Self::Area { id } if id == b => a.clone_into(id),
            Self::Area { .. } => {}
            Self::Split { first, second, .. } => {
                first.swap_ids(a, b);
                second.swap_ids(a, b);
            }
        }
    }
}

#[derive(Clone, Copy, Deserialize, Serialize)]
struct Rect {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

impl Rect {
    const UNIT: Self = Self {
        x: 0.,
        y: 0.,
        w: 1.,
        h: 1.,
    };

    fn span(self, axis: Axis) -> (f64, f64) {
        match axis {
            Axis::X => (self.x, self.w),
            Axis::Y => (self.y, self.h),
        }
    }

    fn with_span(self, axis: Axis, start: f64, length: f64) -> Self {
        match axis {
            Axis::X => Self {
                x: start,
                w: length,
                ..self
            },
            Axis::Y => Self {
                y: start,
                h: length,
                ..self
            },
        }
    }

    fn union(self, other: Self) -> Self {
        let x = self.x.min(other.x);
        let y = self.y.min(other.y);
        Self {
            x,
            y,
            w: (self.x + self.w).max(other.x + other.w) - x,
            h: (self.y + self.h).max(other.y + other.h) - y,
        }
    }
}

#[derive(Clone, Copy, Serialize)]
struct Leaf<'a> {
    id: &'a str,
    #[serde(flatten)]
    rect: Rect,
}

fn collect<'a>(node: &'a Node, rect: Rect, output: &mut Vec<Leaf<'a>>) {
    match node {
        Node::Area { id } => output.push(Leaf { id, rect }),
        Node::Split {
            axis,
            ratio,
            first,
            second,
            ..
        } => {
            let (start, length) = rect.span(*axis);
            let start_length = length * ratio;
            let before = rect.with_span(*axis, start, start_length);
            let after = rect.with_span(*axis, start + start_length, length - start_length);
            collect(first, before, output);
            collect(second, after, output);
        }
    }
}

fn equal(first: f64, second: f64) -> bool {
    (first - second).abs() < EPSILON
}

fn shares_edge(first: (f64, f64), second: (f64, f64), full: bool) -> bool {
    let (a, length) = first;
    let (b, other) = second;
    if full {
        equal(a, b) && equal(length, other)
    } else {
        (a + length).min(b + other) - a.max(b) > EPSILON
    }
}

fn direction(a: Rect, b: Rect, full: bool) -> Option<&'static str> {
    if shares_edge(a.span(Axis::X), b.span(Axis::X), full) {
        if equal(a.y, b.y + b.h) {
            return Some("top");
        }
        if equal(a.y + a.h, b.y) {
            return Some("bottom");
        }
    }
    if shares_edge(a.span(Axis::Y), b.span(Axis::Y), full) {
        if equal(a.x, b.x + b.w) {
            return Some("left");
        }
        if equal(a.x + a.w, b.x) {
            return Some("right");
        }
    }
    None
}

// Keep pointer updates on the scalar WASM interface; topology is only needed at commit.
#[no_mangle]
pub extern "C" fn workspace_corner_split(values: &mut [f64; 8]) -> u32 {
    let [start_x, start_y, x, y, left, top, width, height] = *values;
    let dx = (x - start_x).abs();
    let dy = (y - start_y).abs();
    if dx.hypot(dy) < 10. {
        return 0;
    }
    let (axis, ratio) = if dx > dy {
        (1, (x - left) / width)
    } else {
        (2, (y - top) / height)
    };
    values[0] = ratio.clamp(0.1, 0.9);
    axis
}

fn limit_divider_ratio(ratio: f64, extent: f64) -> f64 {
    let limit = (110. / extent.max(1.)).clamp(0.05, 0.42);
    ratio.clamp(limit, 1. - limit)
}

#[no_mangle]
pub extern "C" fn workspace_drag_divider(ratio: f64, offset: f64, extent: f64, snap: bool) -> f64 {
    if offset == 0. {
        return ratio;
    }
    let raw = ratio + offset / extent;
    let stepped = if snap { (raw * 20.).round() / 20. } else { raw };
    limit_divider_ratio(stepped, extent)
}

#[no_mangle]
pub extern "C" fn workspace_step_divider(
    ratio: f64,
    extent: f64,
    direction: i32,
    precise: bool,
) -> f64 {
    if direction == 0 {
        return 0.5;
    }
    let step = if precise { 0.005 } else { 0.025 };
    limit_divider_ratio(ratio + step * f64::from(direction), extent)
}

#[no_mangle]
pub extern "C" fn workspace_divider_border(
    boundary: f64,
    edge: f64,
    cursor: f64,
    start: f64,
    end: f64,
) -> bool {
    (boundary - edge).abs() < 1. && (start..=end).contains(&cursor)
}

fn rebuild(leaves: &[Leaf<'_>], bounds: Rect) -> Result<Node, &'static str> {
    if let [leaf] = leaves {
        return Ok(Node::Area { id: leaf.id.into() });
    }
    for axis in [Axis::X, Axis::Y] {
        let (start, length) = bounds.span(axis);
        let end = start + length;
        let mut cuts = Vec::new();
        for leaf in leaves {
            let (offset, length) = leaf.rect.span(axis);
            let cut = offset + length;
            if cut > start + EPSILON && cut < end - EPSILON && !cuts.contains(&cut) {
                cuts.push(cut);
            }
        }
        for cut in cuts {
            let mut first = Vec::new();
            let mut second = Vec::new();
            let mut crosses = false;
            for &leaf in leaves {
                let (offset, length) = leaf.rect.span(axis);
                if offset < cut - EPSILON && offset + length > cut + EPSILON {
                    crosses = true;
                    break;
                }
                if offset + length <= cut + EPSILON {
                    first.push(leaf);
                }
                if offset >= cut - EPSILON {
                    second.push(leaf);
                }
            }
            let ratio = (cut - start) / length;
            if crosses
                || first.is_empty()
                || second.is_empty()
                || first.len() + second.len() != leaves.len()
                || !(0.05..=0.95).contains(&ratio)
            {
                continue;
            }
            let before = bounds.with_span(axis, start, cut - start);
            let after = bounds.with_span(axis, cut, end - cut);
            return Ok(Node::Split {
                id: None,
                axis,
                ratio,
                first: Box::new(rebuild(&first, before)?),
                second: Box::new(rebuild(&second, after)?),
            });
        }
    }
    Err("这些区域不能组成矩形布局")
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Action {
    Rects {
        rect: Rect,
    },
    Neighbors {
        id: String,
    },
    Join {
        keep: String,
        remove: String,
    },
    Split {
        id: String,
        axis: String,
        ratio: Option<f64>,
        new_id: String,
    },
    Swap {
        first_id: String,
        second_id: String,
    },
}

#[derive(Deserialize)]
struct Request {
    tree: Node,
    #[serde(flatten)]
    action: Action,
}

pub(super) fn process(input: &[u8]) -> Result<Value, &'static str> {
    let Request { mut tree, action } = serde_json::from_slice(input).map_err(|_| "区域布局无效")?;
    let mut leaves = Vec::new();
    match action {
        Action::Rects { rect } => {
            collect(&tree, rect, &mut leaves);
            Ok(json!(leaves))
        }
        Action::Neighbors { id } => {
            collect(&tree, Rect::UNIT, &mut leaves);
            let mut adjacent = Vec::new();
            let mut full_edge = Vec::new();
            let Some(a) = leaves.iter().find(|leaf| leaf.id == id) else {
                return Ok(json!({"adjacent":adjacent,"fullEdge":full_edge}));
            };
            for leaf in leaves.iter().filter(|leaf| leaf.id != id) {
                if let Some(side) = direction(a.rect, leaf.rect, false) {
                    adjacent.push(json!({"id":leaf.id,"direction":side}));
                }
                if let Some(side) = direction(a.rect, leaf.rect, true) {
                    full_edge.push(json!({"id":leaf.id,"direction":side}));
                }
            }
            Ok(json!({"adjacent":adjacent,"fullEdge":full_edge}))
        }
        Action::Join { keep, remove } => {
            let invalid = "只能合并共享完整边的相邻区域";
            collect(&tree, Rect::UNIT, &mut leaves);
            let a = leaves
                .iter()
                .position(|leaf| leaf.id == keep)
                .ok_or(invalid)?;
            let b = leaves
                .iter()
                .position(|leaf| leaf.id == remove)
                .ok_or(invalid)?;
            if a == b || direction(leaves[a].rect, leaves[b].rect, true).is_none() {
                return Err(invalid);
            }
            leaves[a].rect = leaves[a].rect.union(leaves[b].rect);
            leaves.remove(b);
            Ok(json!(rebuild(&leaves, Rect::UNIT)?))
        }
        Action::Split {
            id,
            axis,
            ratio,
            new_id,
        } => {
            const INVALID: &str = "请选择可分割区域";
            let axis = match axis.as_str() {
                "x" => Axis::X,
                "y" => Axis::Y,
                _ => return Err(INVALID),
            };
            let leaf = tree.leaf_mut(&id).ok_or(INVALID)?;
            let ratio = ratio
                .filter(|r| (0.05..=0.95).contains(r))
                .ok_or("区域分割比例无效")?;
            *leaf = Node::Split {
                id: None,
                axis,
                ratio,
                first: Box::new(Node::Area { id }),
                second: Box::new(Node::Area { id: new_id }),
            };
            Ok(json!(tree))
        }
        Action::Swap {
            first_id,
            second_id,
        } => {
            if tree.leaf_mut(&first_id).is_none() || tree.leaf_mut(&second_id).is_none() {
                return Err("请选择两个编辑器区域");
            }
            if first_id == second_id {
                return Ok(Value::Null);
            }
            tree.swap_ids(&first_id, &second_id);
            Ok(json!(tree))
        }
    }
}
