//! One-dimensional layout shared by world-space objects and UV selections.
//! Every move is relative to the unmodified input, including interactive edits.
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    bounds: Vec<[f64; 2]>,
    action: String,
    reference: Option<[f64; 2]>,
    gap: Option<f64>,
    anchor: Option<usize>,
    step: Option<f64>,
}
type Result<T> = std::result::Result<T, &'static str>;
fn midpoint([a, b]: [f64; 2]) -> f64 {
    (a + b) * 0.5
}
fn size([a, b]: [f64; 2]) -> f64 {
    b - a
}
/// Distribute already ordered intervals. Callers keep their own tie ordering,
/// units and snapping. For a fixed gap, pin the indicated item instead of
/// locking the span between the first and last centers.
pub(super) fn distribute(
    order: &[usize],
    interval: impl Fn(usize) -> [f64; 2],
    centers: bool,
    fixed: Option<(f64, usize)>,
    moves: &mut [f64],
) -> f64 {
    let n = order.len();
    let first = interval(order[0]);
    let last = interval(order[n - 1]);
    let distance = if let Some((gap, _)) = fixed {
        gap
    } else if centers {
        (midpoint(last) - midpoint(first)) / (n - 1) as f64
    } else {
        let total = (0..n).map(|i| size(interval(i))).sum::<f64>();
        (last[1] - first[0] - total) / (n - 1) as f64
    };
    let mut next = first[0];
    for (k, &i) in order.iter().enumerate() {
        let current = interval(i);
        moves[i] = if centers {
            midpoint(first) + distance * k as f64 - midpoint(current)
        } else {
            next - current[0]
        };
        next += size(current) + distance;
    }
    if let Some((_, pin)) = fixed {
        let shift = moves[pin];
        for value in moves {
            *value -= shift;
        }
    } else {
        moves[order[0]] = 0.;
        moves[order[n - 1]] = 0.;
    }
    distance
}

fn plan(r: Request) -> Result<Value> {
    let Request {
        bounds,
        action,
        reference,
        gap,
        anchor,
        step,
    } = r;
    let n = bounds.len();
    if n == 0
        || n > 500000
        || bounds
            .iter()
            .chain(reference.iter())
            .any(|[a, b]| a > b || a.abs().max(b.abs()) > 1e12)
        || anchor.is_some_and(|i| i >= n)
        || step.is_some_and(|v| !(1e-12..=1e8).contains(&v))
    {
        return Err("请检查选择范围和吸附精度");
    }
    let envelope = bounds
        .iter()
        .fold(bounds[0], |[l, r], &[a, b]| [l.min(a), r.max(b)]);
    let mut moves = vec![0.; n];
    let mut spacing = None;
    let round = |v: f64| step.map_or(v, |s| (v / s).round() * s);
    match action.as_str() {
        "start" | "center" | "end" => {
            let at = |p: [f64; 2]| match action.as_str() {
                "start" => p[0],
                "end" => p[1],
                _ => midpoint(p),
            };
            let target = at(reference.unwrap_or(envelope));
            for (i, b) in bounds.iter().enumerate() {
                moves[i] = round(target - at(*b));
            }
        }
        "space" | "centers" | "fixed" => {
            if n < 2 || action != "fixed" && n < 3 {
                return Err("等距分布至少需要三个目标，指定间距需要两个");
            }
            let mut order: Vec<_> = (0..n).collect();
            order.sort_by(|&i, &j| {
                midpoint(bounds[i])
                    .total_cmp(&midpoint(bounds[j]))
                    .then_with(|| bounds[i][0].total_cmp(&bounds[j][0]))
            });
            let fixed = if action == "fixed" {
                let gap = gap.filter(|v| v.abs() <= 1e8).ok_or("请输入有效间隔")?;
                Some((gap, anchor.unwrap_or(order[0])))
            } else {
                None
            };
            spacing = Some(distribute(
                &order,
                |i| bounds[i],
                action == "centers",
                fixed,
                &mut moves,
            ));
            for value in &mut moves {
                *value = round(*value);
            }
        }
        _ => return Err("请选择对齐或分布方式"),
    }
    for v in &mut moves {
        if v.abs() < 1e-10 {
            *v = 0.;
        }
    }
    let changed = moves.iter().filter(|v| **v != 0.).count();
    Ok(json!({"moves":moves,"count":changed,"spacing":spacing}))
}
pub(super) fn process(bytes: &[u8]) -> Value {
    serde_json::from_slice(bytes)
        .map_err(|_| "对齐参数格式不正确")
        .and_then(plan)
        .unwrap_or_else(|err| json!({"error":err}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn spacing_keeps_the_endpoints_and_respects_different_widths() {
        let run = |action: &str| {
            plan(
                serde_json::from_value(json!({
                    "bounds":[[8,12],[0,2],[4,5]],"action":action,"gap":2,"anchor":2
                }))
                .unwrap(),
            )
            .unwrap()
        };
        assert_eq!(run("space")["moves"], json!([0., 0., 0.5]));
        assert_eq!(run("centers")["moves"], json!([0., 0., 1.]));
        assert_eq!(run("fixed")["moves"], json!([-1., 0., 0.]));
        assert_eq!(run("start")["moves"], json!([-8., 0., -4.]));
    }
    #[test]
    fn cursor_does_not_change_under_alignment() {
        let plan = process(br#"{"action":"center","bounds":[[0,4],[3,5]],"reference":[2,2]}"#);
        assert_eq!(plan["moves"], json!([0., -2.]));
    }
}
