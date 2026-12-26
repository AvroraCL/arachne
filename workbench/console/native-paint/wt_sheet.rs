//! Orthographic design sheets. No UV allocation, texture bake or project edits.
//! All materials participate in visibility, including protected occluders.
use super::{clearance, panel, projection, raster, Scene, STATE, V};

const PANEL: u8 = 1;
const HARDWARE: u8 = 5;
const PICKS: usize = 8;

fn candidates(bits: &[u8], stride: usize, aspect: f32, out: &mut Vec<u32>) {
    let mut free = bits.to_vec();
    for _ in 0..PICKS {
        let rect = clearance::clear_rect(&free, Some(aspect), stride);
        let [x, y, w, h] = rect.map(|v| v as usize);
        if w.min(h) < 4 {
            break;
        }
        out.extend(rect);
        for row in free.chunks_exact_mut(stride).skip(y).take(h) {
            row[x..x + w].fill(1);
        }
    }
}

impl Scene {
    fn sheet(
        &mut self,
        view: usize,
        w: usize,
        h: usize,
        scale: f32,
        x0: f32,
        y0: f32,
        aspect: f32,
    ) -> Option<()> {
        if !matches!(view, 0 | 1 | 4)
            || !(16..=2048).contains(&w)
            || !(16..=2048).contains(&h)
            || !(1.0..=5000.0).contains(&scale)
            || !(0.01..=100.0).contains(&aspect)
            || ![x0, y0].iter().all(|x| x.abs() <= 1e6)
            || self.hardware.is_empty()
        {
            return None;
        }
        let n = w * h;
        let mut depth = vec![f32::NEG_INFINITY; n];
        let mut normal = vec![[0.; 3]; n];
        let mut owner = vec![0; n];
        let mut pixels = vec![0u32; n];
        let mut budget = 240_000_000;
        for mesh in &self.meshes {
            let role = *self.scratch.get(mesh.index)?;
            if !(1..=6).contains(&role) || mesh.components.len() != mesh.triangles.len() {
                return None;
            }
            let project = |v: V| {
                let [a, b, d, _, _] = projection(v, view);
                // Landscape top sheet, nose to the right, same scale as sides.
                let (x, y) = if view == 4 { (-b, a) } else { (a, b) };
                [x, y, d, 0., 0.]
            };
            for (tri, &component) in mesh.triangles.iter().zip(&mesh.components) {
                let p = tri.map(|v| project(mesh.vertices[v as usize]));
                let [a, b, c] = panel::normal(p);
                let light = (80. + 154. * (a * 0.26 + b * 0.52 + c * 0.8).abs()) as u8;
                let cls = if mesh.flags & 4 != 0 {
                    2 // protected material on a multi-material object
                } else if role == 1 && self.hardware[component as usize][5] != 0 {
                    HARDWARE
                } else {
                    role as u8
                };
                let screen = p.map(|[x, y, z, _, _]| [x * scale + x0, y * scale + y0, z, 0., 0.]);
                raster(screen, [w, h], false, &mut budget, |i, f, g, _| {
                    let z = p[0][2] + f * (p[1][2] - p[0][2]) + g * (p[2][2] - p[0][2]);
                    if z > depth[i] {
                        depth[i] = z;
                        owner[i] = component + 1;
                        normal[i] = [a, b, c];
                        pixels[i] = u32::from_le_bytes([cls, light, 0, 0]);
                    }
                })?;
            }
        }
        let mut risk = vec![0; n];
        for i in 0..n {
            if pixels[i] as u8 != PANEL || normal[i][2].abs() < 0.68 {
                risk[i] = 1;
            }
            for (axis, step) in [(0, 1), (1, w)] {
                if i < step || step == 1 && i % w == 0 {
                    continue;
                }
                let j = i - step;
                if owner[i] != owner[j]
                    || owner[i] != 0
                        && clearance::discontinuity(
                            normal[j],
                            normal[i],
                            axis,
                            scale.recip(),
                            depth[i] - depth[j],
                        ) != 0
                {
                    risk[i] = 1;
                    risk[j] = 1;
                    pixels[if depth[i] >= depth[j] { i } else { j }] |= 1 << 24;
                }
            }
        }
        clearance::expand(
            &mut risk,
            (clearance::CLEARANCE_M * scale).ceil() as usize,
            w,
        );
        for (pixel, &flag) in pixels.iter_mut().zip(&risk) {
            *pixel |= u32::from(flag != 0) << 16;
        }
        // Two fixed-size lists of [x,y,width,height] follow the packed pixels.
        for ratio in [aspect, 5.5] {
            let end = pixels.len() + 4 * PICKS;
            candidates(&risk, w, ratio, &mut pixels);
            pixels.resize(end, 0);
        }
        self.scratch = pixels;
        Some(())
    }
}

#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn assist_sheet(
    view: usize,
    w: usize,
    h: usize,
    scale: f32,
    x0: f32,
    y0: f32,
    aspect: f32,
) -> *const u32 {
    STATE.with_borrow_mut(|s| {
        if s.sheet(view, w, h, scale, x0, y0, aspect).is_none() {
            return std::ptr::null();
        }
        s.scratch.as_ptr()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn disjoint_landings_on_non_square_sheet() {
        let mut b = vec![0; 48 * 20];
        for row in b.chunks_exact_mut(48) {
            row[17] = 1;
        }
        clearance::expand(&mut b, 2, 48);
        let mut result = Vec::new();
        candidates(&b, 48, 1., &mut result);
        assert_eq!(result, [20, 0, 28, 20, 0, 0, 15, 20]);
    }
}
