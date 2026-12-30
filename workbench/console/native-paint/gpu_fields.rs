//! Shared geometry and AEP field evaluator. Only validated graph instructions
//! reach the fixed shader. The WASM implementation is also our f64 fallback.
use crate::gpu::bake;
use std::io::{Read, Write};
type Point = [f64; 3];
type Sample = [f64; 9];
type Result<T> = std::result::Result<T, &'static str>;
#[path = "uv-selection-wasm/src/geometry_fields.rs"]
mod fields;
use fields::{Component, Field, Instruction, Math, Source, VectorOp};

fn pack(ops: &[Instruction]) -> Option<(Vec<[u32; 4]>, Vec<u32>)> {
    if ops.is_empty() || ops.len() > 32 {
        return None;
    }
    let mut code = Vec::new();
    let mut constants = vec![0];
    let bits = |v: f64| (v as f32).is_finite().then_some((v as f32).to_bits());
    for op in ops {
        let row = match *op {
            Instruction::Value { value } => [0, bits(value)?, 0, 0],
            Instruction::Attribute { column } => [1, column as u32, 0, 0],
            Instruction::Math { operation, a, b } => {
                let id = match operation {
                    Math::Add => 2,
                    Math::Subtract => 3,
                    Math::Multiply => 4,
                    Math::Divide => 5,
                    Math::Min => 6,
                    Math::Max => 7,
                    _ => return None,
                };
                [id, a as u32, b as u32, 0]
            }
            Instruction::Remap {
                input,
                low,
                high,
                start,
                end,
                clamp,
            } => {
                if low as f32 == high as f32 {
                    return None;
                }
                let slot = constants.len();
                constants.extend([bits(low)?, bits(high)?, bits(start)?, bits(end)?]);
                [8, input as u32, slot as u32, u32::from(clamp)]
            }
            Instruction::Vector { source, x, y, z } => match source {
                Source::Constant => [9, bits(x)?, bits(y)?, bits(z)?],
                Source::Position => [10, 0, 0, 0],
                Source::Normal => [10, 3, 0, 0],
                Source::Uv => [11, 0, 0, 0],
            },
            Instruction::VectorMath { operation, a, b } => {
                let id = match operation {
                    VectorOp::Add => 12,
                    VectorOp::Subtract => 13,
                    VectorOp::Multiply => 14,
                    VectorOp::Cross => 15,
                    VectorOp::Dot => 16,
                    VectorOp::Normalize => 17,
                };
                [id, a as u32, b as u32, 0]
            }
            Instruction::Component { component, input } => [
                18,
                input as u32,
                match component {
                    Component::X => 0,
                    Component::Y => 1,
                    Component::Z => 2,
                    Component::Length => 3,
                },
                0,
            ],
            Instruction::Noise {
                input,
                frequency,
                seed,
            } => [19, input as u32, bits(frequency)?, seed],
            _ => return None,
        };
        code.push(row);
    }
    Some((code, constants))
}
fn dispatch(kernel: Option<(Vec<[u32; 4]>, Vec<u32>)>, rows: &[Sample]) -> Option<Vec<f64>> {
    if !bake::enabled(rows.len(), true) {
        return None;
    }
    let (code, constants) = kernel?;
    let data: Vec<_> = rows.iter().flatten().map(|&v| v as f32).collect();
    if !data.iter().all(|x| x.is_finite()) {
        return None;
    }
    let values = bake::compute(
        bake::Kind::Fields(rows.len()),
        &code,
        std::iter::once((data, constants)),
    )?;
    values
        .into_iter()
        .map(|x| {
            let v = f32::from_bits(x);
            v.is_finite().then_some(f64::from(v))
        })
        .collect()
}

// A length-prefixed JSON graph followed by tightly packed little-endian rows.
// Both CLI and desktop targets are little-endian; avoid JSON for vertex data.
pub fn gpu_fields(
    mut input: impl Read,
    mut output: impl Write,
) -> std::result::Result<(), Box<dyn std::error::Error>> {
    let mut head = [0; 8];
    input.read_exact(&mut head)?;
    let len = u32::from_le_bytes(head[..4].try_into()?) as usize;
    let n = u32::from_le_bytes(head[4..].try_into()?) as usize;
    if len > 65536 || !(1..=1_800_000).contains(&n) {
        return Err("invalid field payload size".into());
    }
    let mut bytes = vec![0; len];
    input.read_exact(&mut bytes)?;
    let ops: Vec<Instruction> = serde_json::from_slice(&bytes)?;
    let kernel = pack(&ops);
    let field = Field::compile(ops)?;
    let mut rows = vec![[0.; 9]; n];
    input.read_exact(bytemuck::cast_slice_mut(&mut rows))?;
    if !cfg!(target_endian = "little") || !rows.iter().flatten().all(|x: &f64| x.is_finite()) {
        return Err("invalid field row".into());
    }
    let (gpu, values) = if let Some(values) = dispatch(kernel, &rows) {
        (true, values)
    } else {
        let mut temp = [[0.; 3]; 128];
        let values = rows
            .into_iter()
            .enumerate()
            .map(|(i, row)| field.sample(row, &mut temp, i))
            .collect::<Result<Vec<_>>>()?;
        (false, values)
    };
    output.write_all(&[gpu as u8])?;
    output.write_all(bytemuck::cast_slice(&values))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn field_shader_validates() {
        use wgpu::naga::{front::wgsl, valid::*};
        let module = wgsl::parse_str(include_str!("gpu/fields.wgsl")).unwrap();
        Validator::new(ValidationFlags::all(), Capabilities::all())
            .validate(&module)
            .unwrap();
    }
    #[test]
    fn validates_links_before_dispatch() {
        let run = |s: &str| {
            let mut input = (s.len() as u32).to_le_bytes().to_vec();
            input.extend(1u32.to_le_bytes());
            input.extend(s.as_bytes());
            input.extend([0; 72]);
            let mut result = Vec::new();
            gpu_fields(&input[..], &mut result).map(|_| result)
        };
        assert!(run(r#"[{"type":"attribute","column":9}]"#).is_err());
        assert!(run(r#"[{"type":"noise","input":0,"seed":4,"frequency":2}]"#).is_err());
        let data = run(r#"[{"type":"value","value":0.75}]"#).unwrap();
        assert_eq!(data[0], 0);
        assert_eq!(&data[1..], &0.75f64.to_le_bytes());
    }
}
