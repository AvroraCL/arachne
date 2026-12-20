// Stream the final DDS bytes, not the preview used to build them. Only the
// colour plane is sRGB. Never assign a perceptual distance to packed normals.
use super::{delivery_seams, edge_uv, filter::Filtered, Frame, Line, ProofViews, Result};
use dds::{ColorFormat, Decoder, Format, ImageViewMut, Size};
use serde_json::{json, Value};
use std::io::Read;

struct Seam {
    edges: [Line; 2],
    faces: [usize; 2],
}
fn seams(doc: &Value, slot: &str) -> Result<Vec<Seam>> {
    let view = ProofViews::open(doc)?;
    let id = *view.slots.get(slot).ok_or("找不到 DDS 材质")?;
    let m = &view.mesh;
    let mut out = Vec::new();
    delivery_seams(
        &m.positions,
        &m.objects,
        &m.uv,
        &m.materials,
        &m.valid,
        |pair| {
            if pair.iter().all(|e| m.materials[e.face] == id) {
                let edges = pair.map(|e| edge_uv(m.uv[e.face], e.corners, 2048).0);
                if edges.iter().flatten().all(|v| (0.0..=1.).contains(v)) {
                    out.push(Seam {
                        edges,
                        faces: pair.map(|e| e.face),
                    });
                }
            }
        },
    );
    Ok(out)
}

fn check_mip(prev: &Frame, cur: &Frame) -> Result<()> {
    let col = if prev.n > 1 { 4 } else { 0 };
    let stride = if prev.bytes.len() > 4 * prev.n {
        4 * prev.n
    } else {
        0
    };
    for (i, &actual) in cur.bytes.iter().enumerate() {
        let p = (i / 4 / cur.n * prev.n + i / 4 % cur.n) * 8 + i % 4;
        let sum: u16 = [0, col, stride, stride + col]
            .map(|j| prev.bytes[p + j] as u16)
            .iter()
            .sum();
        if (sum + 2) / 4 != actual as u16 {
            return Err("无损 DDS 缩小层与上一级不一致".into());
        }
    }
    Ok(())
}

pub fn verify(mut input: impl Read) -> Result<Value> {
    let mut len = [0u8; 4];
    input.read_exact(&mut len)?;
    let len = u32::from_le_bytes(len) as u64;
    if len > 256 * 1024 * 1024 {
        return Err("模型描述过大".into());
    }
    let meta: Value = serde_json::from_reader((&mut input).take(len))?;
    let slot = meta["slot"].as_str().ok_or("缺少材质槽")?;
    let side = meta["size"].as_u64().ok_or("缺少 DDS 尺寸")? as usize;
    let w = meta["width"].as_u64().unwrap_or(side as u64) as usize;
    let h = meta["height"].as_u64().unwrap_or(side as u64) as usize;
    if side != w.max(h) || ![w, h].iter().all(|n| n.is_power_of_two() && *n <= 4096) {
        return Err("无效的 DDS 尺寸".into());
    }
    let bc3 = meta["bc3"] == true;
    let color = meta["color"] == true;
    let mapped = color && meta["source"]["format"] == "glb";
    let edges = if mapped { seams(&meta, slot)? } else { vec![] };
    let mut previous = vec![false; edges.len()];
    let reference = meta["reference"] == true && bc3 && color;
    if reference {
        let mut src = Frame {
            bytes: vec![0; w * h * 3],
            n: w,
            stride: 3,
        };
        input.read_exact(&mut src.bytes)?;
        for (prev, seam) in previous.iter_mut().zip(&edges) {
            *prev = Filtered::inspect(&src, seam.edges).stable();
        }
    }
    let mut decoder = Decoder::new(input)?;
    let expect = if bc3 {
        Format::BC3_UNORM
    } else {
        Format::B8G8R8A8_UNORM
    };
    if decoder.main_size() != Size::new(w as u32, h as u32) || decoder.format() != expect {
        return Err("DDS 格式或尺寸与导出设置不符".into());
    }
    let mut last = None;
    let mut levels = Vec::new();
    for level in 0..=side.ilog2() {
        let n = (w >> level).max(1);
        let rows = (h >> level).max(1);
        let mut f = Frame {
            n,
            stride: 4,
            bytes: vec![0; n * rows * 4],
        };
        let size = Size::new(n as u32, rows as u32);
        decoder.read_surface(
            ImageViewMut::new(&mut f.bytes, size, ColorFormat::RGBA_U8).ok_or("DDS 像素数不符")?,
        )?;
        if let Some(prev) = &last {
            check_mip(prev, &f)?;
        }
        let mut flagged = 0;
        let mut added = 0;
        let mut examples = Vec::new();
        let compare = level != 0 || reference;
        for (seam, old) in edges.iter().zip(&mut previous) {
            let diff = Filtered::inspect(&f, seam.edges);
            let risk = diff.stable();
            flagged += usize::from(risk);
            if risk && !*old {
                added += usize::from(compare);
                if examples.len() < 4 {
                    examples.push(json!({"faces":seam.faces,"difference":diff.summary()}));
                }
            }
            *old = risk;
        }
        levels.push(
            json!({"size":n.max(rows),"width":n,"height":rows,"risk":flagged,"new":compare.then_some(added),"examples":examples}),
        );
        if !bc3 {
            last = Some(f);
        }
    }
    if !decoder.is_done() || decoder.into_reader().read(&mut [0u8])? != 0 {
        return Err("DDS 存在多余数据".into());
    }
    Ok(
        json!({"slot":slot,"color":color,"mapped":mapped,"seams":edges.len(),"bc3Reference":reference,"levels":levels}),
    )
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reduced_pixels_include_all_rows_and_alpha() {
        let prev = Frame {
            bytes: (0..64).collect(),
            stride: 4,
            n: 4,
        };
        let mut next = Frame {
            bytes: vec![
                10, 11, 12, 13, 18, 19, 20, 21, 42, 43, 44, 45, 50, 51, 52, 53,
            ],
            stride: 4,
            n: 2,
        };
        check_mip(&prev, &next).unwrap();
        next.bytes[15] = 0;
        assert!(check_mip(&prev, &next).is_err());
    }
}
