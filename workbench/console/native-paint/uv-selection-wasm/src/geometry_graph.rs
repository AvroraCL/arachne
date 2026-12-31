// Scalar fields are compiled once, then sampled in the consuming node's domain.
// Columns: XYZ (editor mm), normal XYZ, UV, element index.
use super::geometry_nodes::random;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;

type Sample = [f64; 9];
type Triangle = [[f64; 5]; 3]; // world metres relative to pivot + UV
type Result<T> = std::result::Result<T, &'static str>;

#[path = "geometry_fields.rs"]
mod fields;
#[cfg(test)]
use fields::Math;
use fields::{Field, Instruction};
#[path = "geometry_paths.rs"]
mod paths;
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
        // Pair adjacent cells on each axis. A three-cell query now visits
        // at most eight buckets, starting with the candidate's own bucket.
        // Signed shifts give floor division even across the origin.
        let bucket = cell.map(|v| v >> 1);
        let [xs, ys, zs] = cell.map(|v| {
            let here = v >> 1;
            [here, if v & 1 == 0 { here - 1 } else { here + 1 }]
        });
        for x in xs {
            for y in ys {
                for z in zs {
                    if let Some(others) = self.0.get(&[x, y, z]) {
                        for q in others {
                            let squared = (0..3).map(|n| (p[n] - q[n]).powi(2)).sum::<f64>();
                            // Retain the exact prior cell test at extreme
                            // coordinates where division can round by a cell.
                            if squared < d * d
                                && (0..3).all(|n| cell[n].abs_diff((q[n] / d).floor() as i64) <= 1)
                            {
                                return false;
                            }
                        }
                    }
                }
            }
        }
        self.0.entry(bucket).or_default().push(p);
        true
    }
}
// Serialize rows straight into the kernel reply. A JSON value tree would
// allocate each row separately and hold both representations at once.
#[derive(Serialize)]
#[serde(untagged)]
enum Reply {
    Scatter {
        rows: Vec<[f64; 6]>,
        samples: Vec<(Sample, f64)>,
    },
    Fields(Vec<f64>),
    Json(Value),
}

fn scatter(
    Scatter {
        triangles,
        count,
        mut seed,
        spacing,
        field,
    }: Scatter,
) -> Result<Reply> {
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
    let mut values = [[0.; 3]; 128];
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
        let density = field.sample(row, &mut values, id)?.clamp(0., 1.);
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
    Ok(Reply::Scatter { rows, samples })
}
// INST0001: u32 row count, u16 columns, u16 sample count, then little-endian
// f64 transforms or surface points and up to eight [sample..., density] rows.
fn instance_rows<const N: usize>(rows: Vec<[f64; N]>, samples: Vec<(Sample, f64)>) -> Vec<u8> {
    let mut out = Vec::with_capacity(16 + 8 * (N * rows.len() + 10 * samples.len()));
    out.extend_from_slice(b"INST0001");
    out.extend_from_slice(&(rows.len() as u32).to_le_bytes());
    out.extend_from_slice(&(N as u16).to_le_bytes());
    out.extend_from_slice(&(samples.len() as u16).to_le_bytes());
    for value in rows.as_flattened() {
        out.extend_from_slice(&value.to_le_bytes());
    }
    for (row, density) in samples {
        for value in row {
            out.extend_from_slice(&value.to_le_bytes());
        }
        out.extend_from_slice(&density.to_le_bytes());
    }
    out
}

// The optional surface stream follows a variable-length JSON header.
// Read unaligned f64s without trusting the triangle count or imported values.
fn surface_rows<const N: usize>(rows: &mut Vec<[[f64; N]; 3]>, bytes: &[u8]) -> Result<()> {
    if bytes.is_empty() {
        return Ok(());
    }
    if !rows.is_empty() || bytes.len() % (24 * N) != 0 {
        return Err("散布三角面长度无效");
    }
    rows.reserve_exact(bytes.len() / (24 * N));
    for triangle in bytes.chunks_exact(24 * N) {
        let mut row = [[0.; N]; 3];
        for (value, bytes) in row.as_flattened_mut().iter_mut().zip(triangle.chunks_exact(8)) {
            *value = f64::from_le_bytes(bytes.try_into().unwrap());
            if !value.is_finite() {
                return Err("散布三角面数据无效");
            }
        }
        rows.push(row);
    }
    Ok(())
}

// The last input byte requests the placement (5) or surface (6) layout.
pub(super) fn instances(bytes: &[u8], header: usize) -> Result<Vec<u8>> {
    let (input, body) = bytes.split_at_checked(header).ok_or("几何节点输入长度无效")?;
    match body.split_last() {
        Some((&5, data)) => {
            let mut request: super::geometry_nodes::Request =
                serde_json::from_slice(input).map_err(|_| "几何节点参数无效")?;
            surface_rows(&mut request.triangles, data)?;
            let rows = super::geometry_nodes::evaluate(request)?;
            Ok(instance_rows(rows, Vec::new()))
        }
        Some((&6, data)) => {
            let mut request: Scatter =
                serde_json::from_slice(input).map_err(|_| "属性场或散布参数无效")?;
            surface_rows(&mut request.triangles, data)?;
            let Reply::Scatter { rows, samples } = scatter(request)? else {
                return Err("散布输出无效");
            };
            Ok(instance_rows(rows, samples))
        }
        _ => Err("几何节点输出格式无效"),
    }
}

// Only the compact program travels as JSON. Samples and results use little
// endian f64, including unaligned samples immediately after the header.
pub fn packed(bytes: &[u8], header: usize) -> Result<Vec<u8>> {
    const STRIDE: usize = 9 * 8;
    if header > bytes.len() || (bytes.len() - header) % STRIDE != 0 {
        return Err("属性场采样长度无效");
    }
    let (program, rows) = bytes.split_at(header);
    let field = Field::compile(serde_json::from_slice(program).map_err(|_| "属性场无效")?)?;
    let mut out = Vec::with_capacity(8 + rows.len() / 9);
    out.extend_from_slice(b"FIELD001");
    let mut values = [[0.; 3]; 128];
    for (index, bytes) in rows.chunks_exact(STRIDE).enumerate() {
        let row = std::array::from_fn(|i| {
            f64::from_le_bytes(bytes[i * 8..i * 8 + 8].try_into().unwrap())
        });
        if !row.iter().all(|v| v.is_finite()) {
            return Err("属性场采样超出范围");
        }
        out.extend_from_slice(&field.sample(row, &mut values, index)?.to_le_bytes());
    }
    Ok(out)
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
enum Request {
    Fields {
        field: Vec<Instruction>,
        samples: Vec<Sample>,
    },
    Path(paths::Path),
    Scatter(Scatter),
}
fn run(req: Request) -> Result<Reply> {
    match req {
        Request::Path(p) => paths::evaluate(p).map(Reply::Json),
        Request::Scatter(s) => scatter(s),
        Request::Fields { field, samples } => {
            let field = Field::compile(field)?;
            let mut values = [[0.; 3]; 128];
            let rows = samples
                .into_iter()
                .enumerate()
                .map(|(i, row)| field.sample(row, &mut values, i))
                .collect::<Result<Vec<_>>>()?;
            Ok(Reply::Fields(rows))
        }
    }
}
pub(super) fn process(bytes: &[u8]) -> impl Serialize {
    serde_json::from_slice(bytes)
        .map_err(|_| "属性场或散布参数无效")
        .and_then(run)
        .unwrap_or_else(|e| Reply::Json(json!({"error":e})))
}
#[cfg(test)]
mod tests {
    use super::*;
    fn response(bytes: &[u8]) -> Value {
        serde_json::to_value(process(bytes)).unwrap()
    }
    #[test]
    fn instance_layout_checks_input_and_encodes_little_endian_columns() {
        assert!(instances(&[], 0).is_err());
        assert!(instances(&[4], 0).is_err());
        assert!(instances(&[b'{', 5], 1).is_err());
        assert!(instances(&[b'{', 6], 1).is_err());
        let mut bytes = br#"{"nodes":[{"type":"line","count":2,"x":250,"y":0,"z":500}],"budget":2}"#.to_vec();
        bytes.push(5);
        let output = instances(&bytes, bytes.len() - 1).unwrap();
        assert!(instances(&bytes, usize::MAX).is_err());
        let mut rows = Vec::<Triangle>::new();
        assert!(surface_rows(&mut rows, &[0; 119]).is_err());
        assert!(surface_rows(&mut rows, &[255; 120]).is_err());
        assert!(surface_rows(&mut rows, &[0; 120]).is_ok());
        assert!(surface_rows(&mut rows, &[0; 120]).is_err());
        assert_eq!(&output[..8], b"INST0001");
        assert_eq!(&output[8..16], &[2, 0, 0, 0, 5, 0, 0, 0]);
        assert_eq!(output.len(), 16 + 2 * 5 * 8);
        assert_eq!(&output[56..64], &0.25f64.to_le_bytes());
    }

    #[test]
    fn packed_field_checks_stride_and_finite_inputs() {
        let mut data = br#"[{"type":"attribute","column":8}]"#.to_vec();
        let header = data.len();
        data.extend_from_slice(&[0; 64]);
        assert!(packed(&data, header).is_err());
        data.extend_from_slice(&23.5f64.to_le_bytes());
        assert_eq!(&packed(&data, header).unwrap()[8..], &23.5f64.to_le_bytes());
        data.extend_from_slice(&[255; 72]);
        assert!(packed(&data, header).is_err());
        assert!(packed(&data, usize::MAX).is_err());
    }
    #[test]
    fn field_dependencies_and_mask() {
        let req = json!({"op":"fields","field":[{"type":"attribute","column":8},{"type":"value","value":2},{"type":"math","operation":"greater","a":0,"b":1}],"samples":[[0,0,0,0,0,0,0,0,1],[0,0,0,0,0,0,0,0,3]]});
        assert_eq!(response(req.to_string().as_bytes()), json!([0., 1.]));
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
    fn paired_buckets_match_all_neighbor_cells_in_seed_order() {
        let mut seed = 39;
        for d in [0.1, 1., 3.5] {
            let mut grid = Grid::default();
            let mut accepted: Vec<Point> = Vec::new();
            for _ in 0..600 {
                let p = std::array::from_fn(|_| 8. * random(&mut seed) - 4.);
                let expected = accepted.iter().all(|q| {
                    (0..3).map(|n| (p[n] - q[n]).powi(2)).sum::<f64>() >= d * d
                });
                assert_eq!(grid.accept(p, d), expected);
                if expected {
                    accepted.push(p);
                }
            }
        }
    }

    #[test]
    fn scatter_normal_density_and_seed() {
        let req = json!({"op":"scatter","triangles":[[[0,0,0,0,0],[0,0,1,0,1],[1,0,0,1,0]]],"count":256,"seed":4,"minDistance":0,"field":[{"type":"attribute","column":6}]});
        let bytes = req.to_string();
        let a = response(bytes.as_bytes());
        assert_eq!(a, response(bytes.as_bytes()));
        let rows = a["rows"].as_array().unwrap();
        assert!((40..130).contains(&rows.len()));
        assert!(rows.iter().all(|r| r[4] == 1.));
    }
}
