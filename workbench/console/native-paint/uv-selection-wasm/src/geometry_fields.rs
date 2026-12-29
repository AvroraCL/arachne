// One instruction = one node, including vector sockets. Field evaluation stays
// in the consuming domain and never creates an intermediate mesh.
use super::{Point, Result, Sample};
use serde::Deserialize;

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub(super) enum Math {
    Add,
    Subtract,
    Multiply,
    Divide,
    Greater,
    Less,
    Min,
    Max,
    Power,
    Equal,
    NotEqual,
    GreaterEqual,
    LessEqual,
    And,
    Or,
}
#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub(super) enum Source {
    Constant,
    Position,
    Normal,
    Uv,
}
#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub(super) enum VectorOp {
    Add,
    Subtract,
    Multiply,
    Cross,
    Normalize,
    Dot,
}
#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub(super) enum Component {
    X,
    Y,
    Z,
    Length,
}
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub(super) enum Instruction {
    Value {
        value: f64,
    },
    Attribute {
        column: usize,
    },
    Named {
        values: Vec<f64>,
    },
    Math {
        operation: Math,
        a: usize,
        b: usize,
    },
    Switch {
        condition: usize,
        yes: usize,
        no: usize,
    },
    Remap {
        input: usize,
        low: f64,
        high: f64,
        start: f64,
        end: f64,
        clamp: bool,
    },
    Vector {
        source: Source,
        x: f64,
        y: f64,
        z: f64,
    },
    VectorMath {
        operation: VectorOp,
        a: usize,
        b: usize,
    },
    Component {
        component: Component,
        input: usize,
    },
    Noise {
        input: usize,
        frequency: f64,
        seed: u32,
    },
}
pub(super) struct Field(Vec<Instruction>);
fn noise(p: Point, seed: u32) -> f64 {
    let cell = p.map(|v| v.floor() as i64 as u32);
    let smooth = p.map(|v| {
        let f = v - v.floor();
        f * f * (3. - 2. * f)
    });
    let mut total = 0.;
    for corner in 0..8 {
        let mut h = seed ^ 0xa37f_216d;
        let mut w = 1.;
        for i in 0..3 {
            let bit = (corner >> i) & 1;
            w *= if bit == 1 { smooth[i] } else { 1. - smooth[i] };
            h = (h ^ cell[i].wrapping_add(bit)).wrapping_mul(0x85eb_ca6b);
            h ^= h >> 13;
        }
        h = h.wrapping_mul(0xc2b2_ae35);
        total += w * f64::from(h ^ (h >> 16)) / f64::from(u32::MAX);
    }
    total
}
pub(super) fn dot(a: Point, b: Point) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
pub(super) fn cross(a: Point, b: Point) -> Point {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
impl Field {
    pub(super) fn compile(code: Vec<Instruction>) -> Result<Self> {
        use Instruction::*;
        if code.len() > 128 {
            return Err("属性场过大");
        }
        for (i, op) in code.iter().enumerate() {
            match *op {
                Attribute { column } if column >= 9 => return Err("未知属性"),
                Math { a, b, .. } | VectorMath { a, b, .. } if a >= i || b >= i => {
                    return Err("属性场连线无效")
                }
                Switch { condition, yes, no } if condition.max(yes).max(no) >= i => {
                    return Err("条件连线无效")
                }
                Remap { input, .. } | Component { input, .. } | Noise { input, .. }
                    if input >= i =>
                {
                    return Err("属性场输入无效")
                }
                Remap { low, high, .. } if low == high => return Err("输入范围不能为零"),
                _ => {}
            }
        }
        Ok(Self(code))
    }
    pub(super) fn sample(
        &self,
        row: Sample,
        values: &mut [Point; 128],
        index: usize,
    ) -> Result<f64> {
        use Instruction::*;
        let mut result = 1.;
        for (i, op) in self.0.iter().enumerate() {
            let v = match *op {
                Value { value } => [value; 3],
                Attribute { column } => [row[column]; 3],
                Named { ref values } => [*values.get(index).ok_or("没有可用的命名属性")?; 3],
                Math { operation, a, b } => {
                    let (x, y) = (values[a][0], values[b][0]);
                    [match operation {
                        self::Math::Add => x + y,
                        self::Math::Subtract => x - y,
                        self::Math::Multiply => x * y,
                        self::Math::Divide => {
                            if y == 0. {
                                0.
                            } else {
                                x / y
                            }
                        }
                        self::Math::Min => x.min(y),
                        self::Math::Max => x.max(y),
                        self::Math::Less => f64::from(x < y),
                        self::Math::Greater => f64::from(x > y),
                        self::Math::Power => x.powf(y),
                        self::Math::Equal => f64::from(x == y),
                        self::Math::NotEqual => f64::from(x != y),
                        self::Math::GreaterEqual => f64::from(x >= y),
                        self::Math::LessEqual => f64::from(x <= y),
                        self::Math::And => f64::from(x > 0. && y > 0.),
                        self::Math::Or => f64::from(x > 0. || y > 0.),
                    }; 3]
                }
                Switch { condition, yes, no } => {
                    values[if values[condition][0] > 0. { yes } else { no }]
                }
                Remap {
                    input,
                    low,
                    high,
                    start,
                    end,
                    clamp,
                } => {
                    let f = (values[input][0] - low) / (high - low);
                    [start + (end - start) * if clamp { f.clamp(0., 1.) } else { f }; 3]
                }
                Vector { source, x, y, z } => match source {
                    Source::Constant => [x, y, z],
                    Source::Position => [row[0], row[1], row[2]],
                    Source::Normal => [row[3], row[4], row[5]],
                    Source::Uv => [row[6], row[7], 0.],
                },
                VectorMath { operation, a, b } => {
                    let (x, y) = (values[a], values[b]);
                    match operation {
                        VectorOp::Add => std::array::from_fn(|k| x[k] + y[k]),
                        VectorOp::Subtract => std::array::from_fn(|k| x[k] - y[k]),
                        VectorOp::Multiply => std::array::from_fn(|k| x[k] * y[k]),
                        VectorOp::Cross => cross(x, y),
                        VectorOp::Dot => [dot(x, y); 3],
                        VectorOp::Normalize => {
                            let d = dot(x, x).sqrt();
                            if d > 0. {
                                x.map(|t| t / d)
                            } else {
                                [0.; 3]
                            }
                        }
                    }
                }
                Component { component, input } => {
                    let x = values[input];
                    [match component {
                        self::Component::X => x[0],
                        self::Component::Y => x[1],
                        self::Component::Z => x[2],
                        self::Component::Length => dot(x, x).sqrt(),
                    }; 3]
                }
                Noise {
                    input,
                    frequency,
                    seed,
                } => [noise(values[input].map(|t| t * frequency), seed); 3],
            };
            if !v.iter().all(|x| x.is_finite()) {
                return Err("属性场计算溢出");
            }
            result = v[0];
            values[i] = v;
        }
        Ok(result)
    }
}
