//! Combine subdivision and corner shading in one arena. Shading sees the
//! same rounded f32 positions as the display, including coincident UV splits.
use super::*;
use crate::mesh_shading::{compact_positions, shade};

fn triangles(
    input: &[f64],
    stride: usize,
    output: &mut [f32],
    normals: &mut [[f32; 3]],
    degrees: f64,
) {
    let width = stride + 1;
    let source: Vec<P> = input
        .chunks_exact(width)
        .map(|r| r[1..4].try_into().unwrap())
        .collect();
    let mut ids = vec![0; source.len()];
    compact_positions(&source, &mut ids);
    let mut p = Vec::with_capacity(source.len());
    for (i, &v) in source.iter().enumerate() {
        let k = ids[i] as usize;
        if k == i {
            ids[i] = p.len() as u32;
            p.push(v);
        } else {
            ids[i] = ids[k];
        }
    }
    let faces: Vec<[usize; 3]> = ids
        .chunks_exact(3)
        .map(|t| [t[0] as usize, t[1] as usize, t[2] as usize])
        .collect();
    let base = p.len();
    let edge_base = base + faces.len();
    let plan = connectivity(&faces);
    refine_points(&mut p, &faces, &plan, &mut HashMap::new());
    for v in &mut p {
        *v = v.map(|x| x as f32 as f64);
    }
    let mut welded = vec![0; p.len()];
    compact_positions(&p, &mut welded);
    // Convert the refined vertex representatives to first-corner IDs.
    let mut first = vec![u32::MAX; p.len()];
    let mut aliases = Vec::with_capacity(normals.len());
    let mut positions = Vec::with_capacity(normals.len());
    for (f, t) in faces.iter().enumerate() {
        let attr = |j: usize| &input[(3 * f + j) * width + 4..(3 * f + j + 1) * width];
        let edge = |j: usize| edge_base + plan.sides[3 * f + j];
        let mut center = [0f32; 29];
        for (k, c) in center[..stride - 3].iter_mut().enumerate() {
            *c = ((attr(0)[k] + attr(1)[k] + attr(2)[k]) / 3.) as f32;
        }
        for j in 0..3 {
            let prev = (j + 2) % 3;
            let quad = [t[j], edge(j), base + f, edge(prev)];
            for k in [0, 1, 2, 0, 2, 3] {
                let v = quad[k];
                let i = positions.len();
                let rep = &mut first[welded[v] as usize];
                if *rep == u32::MAX {
                    *rep = i as u32;
                }
                aliases.push(*rep);
                positions.push(p[v]);
                let row = &mut output[i * stride..(i + 1) * stride];
                row[..3].copy_from_slice(&p[v].map(|x| x as f32));
                if k == 2 {
                    row[3..].copy_from_slice(&center[..stride - 3]);
                    continue;
                }
                let other = attr(if k == 1 { (j + 1) % 3 } else { prev });
                for (n, x) in row[3..].iter_mut().enumerate() {
                    *x = if k == 0 {
                        attr(j)[n]
                    } else {
                        (attr(j)[n] + other[n]) * 0.5
                    } as f32;
                }
            }
        }
    }
    shade(&positions, normals, degrees, Some(aliases));
}

/// # Safety
/// The aligned arena holds count * stride doubles; input is at its start.
/// Packed display attributes are followed by count three-float normals.
#[no_mangle]
pub unsafe extern "C" fn subdivide_shaded(
    ptr: *mut f64,
    corners: usize,
    stride: usize,
    levels: usize,
    degrees: f64,
) -> usize {
    if !(1..=3).contains(&levels) || !(3..=32).contains(&stride) || corners == 0 {
        return 0;
    }
    let Some(count) = corners.checked_mul(6 * 4usize.pow(levels as u32 - 1)) else {
        return 0;
    };
    if count > crate::capacity::FACES * 6 || count > 48_000_000 / stride {
        return 0;
    }
    let input = std::slice::from_raw_parts(ptr, corners * (stride + 1));
    let output = ptr.cast::<f32>();
    if levels == 1 && corners % 3 == 0 && input.chunks_exact(stride + 1).all(|r| r[0] == 3.) {
        let src = input.to_vec();
        triangles(
            &src,
            stride,
            std::slice::from_raw_parts_mut(output, count * stride),
            std::slice::from_raw_parts_mut(output.add(count * stride).cast(), count),
            degrees,
        );
    } else {
        if subdivide_cage(ptr, corners, stride, levels) != count {
            return 0;
        }
        // Convert forwards in place before borrowing any output slices.
        for i in 0..count * stride {
            let value = ptr.add(i).read();
            output.add(i).write(value as f32);
        }
        let rows = std::slice::from_raw_parts(output, count * stride);
        let positions: Vec<P> = rows
            .chunks_exact(stride)
            .map(|r| [r[0] as f64, r[1] as f64, r[2] as f64])
            .collect();
        shade(
            &positions,
            std::slice::from_raw_parts_mut(output.add(count * stride).cast(), count),
            degrees,
            None,
        );
    }
    count
}
