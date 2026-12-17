//! All coordinates are local to one primitive. Bound work before mesh evaluation.
use super::{index, json, BTreeSet, Result, Value};
use arachne_paint::capacity;
fn vector<const N: usize>(v: &Value) -> Result<[f32; N]> {
    let a = v
        .as_array()
        .filter(|a| a.len() == N)
        .ok_or("坐标分量数量错误")?;
    let mut result = [0.; N];
    for (x, v) in result.iter_mut().zip(a) {
        *x = v
            .as_f64()
            .filter(|v| v.abs() <= 1e6)
            .ok_or("网格坐标无效")? as f32;
    }
    Ok(result)
}
pub(super) fn plan(kind: &str, a: &Value) -> Result<Value> {
    let node = index(&a["node"])?;
    let primitive = index(&a["primitive"])?;
    if kind == "mesh.get" {
        return Ok(json!({"node":node,"primitive":primitive}));
    }
    if kind == "mesh.page" {
        let offset = index(&a["offset"])?;
        let limit = index(&a["limit"])?;
        if limit == 0 {
            return Err("每页至少读取一行".into());
        }
        return Ok(json!({"node":node,"primitive":primitive,"offset":offset,"limit":limit}));
    }
    // Keep wire and edit budgets separate. Large edits still use the same
    // replayable vertexPatch operation as legacy sparse moves.
    let faces = capacity::current(2).min(capacity::current(3));
    let vertices = faces.saturating_mul(3);
    if kind == "mesh.patch" {
        let offset = index(&a["offset"])?;
        let positions = a["positions"]
            .as_array()
            .filter(|p| (1..=vertices).contains(&p.len()))
            .ok_or("顶点分块为空或超过本机预算")?;
        let mut moves = Vec::with_capacity(positions.len());
        for (i, point) in positions.iter().enumerate() {
            let row = offset
                .checked_add(u32::try_from(i)?)
                .ok_or("顶点索引超出范围")?;
            vector::<3>(point)?;
            moves.push(json!([row, point]));
        }
        return Ok(
            json!({"operation":{"type":"vertexPatch","node":node,"primitive":primitive,"moves":moves}}),
        );
    }
    if kind == "mesh.move" {
        let moves = a["moves"]
            .as_array()
            .filter(|m| (1..=vertices).contains(&m.len()))
            .ok_or("顶点修改为空或超过本机预算")?;
        let mut vertices = BTreeSet::new();
        for pair in moves {
            let p = pair
                .as_array()
                .filter(|p| p.len() == 2)
                .ok_or("请输入顶点编号和坐标")?;
            if !vertices.insert(index(&p[0])?) {
                return Err("顶点编号重复".into());
            }
            vector::<3>(&p[1])?;
        }
        return Ok(
            json!({"operation":{"type":"vertexPatch","node":node,"primitive":primitive,"moves":moves}}),
        );
    }
    let positions = a["positions"]
        .as_array()
        .filter(|v| (3..=vertices).contains(&v.len()))
        .ok_or("顶点数量无效")?;
    let uv = a["uv"]
        .as_array()
        .filter(|v| v.len() == positions.len())
        .ok_or("每个顶点都需要 UV")?;
    for p in uv {
        vector::<2>(p)?;
    }
    let xyz = positions
        .iter()
        .map(vector::<3>)
        .collect::<Result<Vec<_>>>()?;
    let triangles = a["triangles"]
        .as_array()
        .filter(|v| (1..=faces).contains(&v.len()))
        .ok_or("三角面数量无效")?;
    let mut faces = BTreeSet::new();
    for f in triangles {
        let mut ids: [usize; 3] = serde_json::from_value(f.clone())?;
        if ids.iter().any(|&i| i >= xyz.len()) {
            return Err("三角面引用了不存在的顶点".into());
        }
        let [a, b, c] = ids.map(|i| xyz[i]);
        let u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        let v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        ids.sort_unstable();
        if !faces.insert(ids)
            || (0..3).all(|i| {
                let j = (i + 1) % 3;
                u[i] * v[j] == u[j] * v[i]
            })
        {
            return Err("存在重复或退化三角面".into());
        }
    }
    Ok(
        json!({"operation":{"type":"replaceTriangles","node":node,"primitive":primitive,"positions":positions,"uv":uv,"triangles":triangles}}),
    )
}
