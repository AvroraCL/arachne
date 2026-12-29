// Scalar fields are compiled once, then sampled in the consuming node's domain.
// Columns: XYZ (editor mm), normal XYZ, UV, element index.
use super::geometry_nodes::random;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;

type Sample = [f64; 9];
type Triangle = [[f64; 5]; 3]; // world metres relative to pivot + UV
type Result<T> = std::result::Result<T, &'static str>;

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
enum Math {
    Add,
    Subtract,
    Multiply,
    Divide,
    Greater,
    Less,
    Min,
    Max,
    Power,
}
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum Instruction {
    Value { value: f64 },
    Attribute { column: usize },
    Math { operation: Math, a: usize, b: usize },
}
struct Field(Vec<Instruction>);
impl Field {
    fn compile(code: Vec<Instruction>) -> Result<Self> {
        if code.len() > 128 {
            return Err("属性场过大");
        }
        for (i, op) in code.iter().enumerate() {
            match *op {
                Instruction::Attribute { column } if column >= 9 => return Err("未知属性"),
                Instruction::Math { a, b, .. } if a >= i || b >= i => return Err("属性场连线无效"),
                _ => {}
            }
        }
        Ok(Self(code))
    }
    fn sample(&self, row: Sample, values: &mut [f64; 128]) -> Result<f64> {
        for (i, op) in self.0.iter().enumerate() {
            values[i] = match *op {
                Instruction::Value { value } => value,
                Instruction::Attribute { column } => row[column],
                Instruction::Math { operation, a, b } => {
                    let (x, y) = (values[a], values[b]);
                    match operation {
                        Math::Add => x + y,
                        Math::Subtract => x - y,
                        Math::Multiply => x * y,
                        Math::Divide => {
                            if y == 0. {
                                0.
                            } else {
                                x / y
                            }
                        }
                        Math::Less => f64::from(x < y),
                        Math::Greater => f64::from(x > y),
                        Math::Min => x.min(y),
                        Math::Max => x.max(y),
                        Math::Power => x.powf(y),
                    }
                }
            };
            if !values[i].is_finite() {
                return Err("属性场计算溢出");
            }
        }
        Ok(self.0.len().checked_sub(1).map_or(1., |i| values[i]))
    }
}
#[derive(Deserialize)]
struct Scatter {
    triangles: Vec<Triangle>,
    count: usize,
    seed: u32,
    #[serde(rename = "minDistance")]
    spacing: f64,
    #[serde(default)]
    field: Vec<Instruction>,
}

type Point = [f64; 3];
type Cell = [i64; 3];
#[derive(Default)]
struct Grid(HashMap<Cell, Vec<Point>>);
impl Grid {
    fn accept(&mut self, p: Point, d: f64) -> bool {
        if d == 0. {
            return true;
        }
        let cell = p.map(|v| (v / d).floor() as i64);
        let [x, y, z] = cell;
        for i in -1..=1 {
            for j in -1..=1 {
                for k in -1..=1 {
                    if let Some(others) = self.0.get(&[
                        x.saturating_add(i),
                        y.saturating_add(j),
                        z.saturating_add(k),
                    ]) {
                        if others
                            .iter()
                            .any(|q| (0..3).map(|n| (p[n] - q[n]).powi(2)).sum::<f64>() < d * d)
                        {
                            return false;
                        }
                    }
                }
            }
        }
        self.0.entry(cell).or_default().push(p);
        true
    }
}
fn scatter(
    Scatter {
        triangles,
        count,
        mut seed,
        spacing,
        field,
    }: Scatter,
) -> Result<Value> {
    let field = Field::compile(field)?;
    if !(1..=1_000_000).contains(&count) || spacing < 0. {
        return Err("散布数量或间距无效");
    }
    let mut area = 0.;
    let mut table = Vec::new();
    for (id, &[a, b, c]) in triangles.iter().enumerate() {
        let cross =
            |i: usize, j: usize| (b[i] - a[i]) * (c[j] - a[j]) - (b[j] - a[j]) * (c[i] - a[i]);
        let n = [cross(1, 2), cross(2, 0), cross(0, 1)];
        let len = n[2].hypot(n[0]).hypot(n[1]);
        if len > 0. {
            area += len;
            table.push((area, id, n.map(|v| v / len)));
        }
    }
    if !area.is_finite() || area <= 0. {
        return Err("散布表面没有有效面积");
    }
    let mut values = [0.; 128];
    let mut grid = Grid::default();
    let mut rows = Vec::new();
    let mut samples = Vec::new();
    // Count is the number of candidates before density/spacing. Do not refill
    // rejected points: a constant mask of 0.5 must reduce overall density.
    for _ in 0..count {
        let r = random(&mut seed) * area;
        let (_, id, [nx, ny, nz]) = table[table.partition_point(|t| t.0 <= r).min(table.len() - 1)];
        let [a, b, c] = triangles[id];
        let u = random(&mut seed).sqrt();
        let v = random(&mut seed);
        let point = |k: usize| a[k] * (1. - u) + u * ((1. - v) * b[k] + v * c[k]);
        let p = [point(0), point(1), point(2)];
        let row = [
            p[0] * 1000.,
            -p[2] * 1000.,
            p[1] * 1000.,
            nx,
            -nz,
            ny,
            point(3),
            point(4),
            id as f64,
        ];
        let density = field.sample(row, &mut values)?.clamp(0., 1.);
        if samples.len() < 8 {
            samples.push((row, density));
        }
        if density == 0.
            || (density < 1. && random(&mut seed) >= density)
            || !grid.accept(p, spacing / 1000.)
        {
            continue;
        }
        rows.push([p[0], p[1], p[2], nx, ny, nz]);
    }
    Ok(json!({"rows":rows,"samples":samples}))
}
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
enum Request {
    Fields {
        field: Vec<Instruction>,
        samples: Vec<Sample>,
    },
    Scatter(Scatter),
}
fn run(req: Request) -> Result<Value> {
    match req {
        Request::Scatter(s) => scatter(s),
        Request::Fields { field, samples } => {
            let field = Field::compile(field)?;
            let mut values = [0.; 128];
            let rows = samples
                .into_iter()
                .map(|row| field.sample(row, &mut values))
                .collect::<Result<Vec<_>>>()?;
            Ok(json!(rows))
        }
    }
}
pub(super) fn process(bytes: &[u8]) -> Value {
    serde_json::from_slice(bytes)
        .map_err(|_| "属性场或散布参数无效")
        .and_then(run)
        .unwrap_or_else(|e| json!({"error":e}))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn field_dependencies_and_mask() {
        let req = json!({"op":"fields","field":[{"type":"attribute","column":8},{"type":"value","value":2},{"type":"math","operation":"greater","a":0,"b":1}],"samples":[[0,0,0,0,0,0,0,0,1],[0,0,0,0,0,0,0,0,3]]});
        assert_eq!(process(req.to_string().as_bytes()), json!([0., 1.]));
        assert!(Field::compile(vec![Instruction::Math {
            operation: Math::Add,
            a: 0,
            b: 0
        }])
        .is_err());
    }
    #[test]
    fn spacing_crosses_cell_boundaries() {
        let mut grid = Grid::default();
        assert!(grid.accept([-0.01, 0., 0.], 1.));
        assert!(!grid.accept([0.01, 0., 0.], 1.));
        assert!(grid.accept([1.1, 0., 0.], 1.));
    }
    #[test]
    fn scatter_normal_density_and_seed() {
        let req = json!({"op":"scatter","triangles":[[[0,0,0,0,0],[0,0,1,0,1],[1,0,0,1,0]]],"count":256,"seed":4,"minDistance":0,"field":[{"type":"attribute","column":6}]});
        let bytes = req.to_string();
        let a = process(bytes.as_bytes());
        assert_eq!(a, process(bytes.as_bytes()));
        let rows = a["rows"].as_array().unwrap();
        assert!((40..130).contains(&rows.len()));
        assert!(rows.iter().all(|r| r[4] == 1.));
    }
}
