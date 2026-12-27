//! Screen-space UDIM brush. A capsule covers the whole pointer segment,
//! even if the OS coalesces events. Repeated samples cannot build up alpha.
pub fn draw(
    pixels: &mut [[u8; 4]],
    width: usize,
    [ax, ay]: [f64; 2],
    [bx, by]: [f64; 2],
    radius: f64,
    hardness: u32,
    ink: u32,
) -> bool {
    if width == 0 || pixels.len() % width != 0 || !(0.5..=256.0).contains(&radius)
        || hardness > 100 || ![ax, ay, bx, by].into_iter().all(f64::is_finite)
    {
        return false;
    }
    let [_, red, green, blue] = ink.to_be_bytes();
    let (dx, dy) = (bx - ax, by - ay);
    let length2 = dx * dx + dy * dy;
    let inverse = if length2 > 0. { 1. / length2 } else { 0. };
    // Use the linear falloff of the drawing brush and at least a pixel of
    // antialiasing at the tip edge, including a one-pixel pen.
    let fade = radius * (1. - f64::from(hardness) / 100.);
    let outer = radius + (1. - fade).max(0.) * 0.5;
    let gain = 255. / fade.max(1.);
    for (y, row) in pixels.chunks_exact_mut(width).enumerate() {
        let v = y as f64 + 0.5 - ay;
        for (x, pixel) in row.iter_mut().enumerate() {
            let u = x as f64 + 0.5 - ax;
            let t = ((u * dx + v * dy) * inverse).clamp(0., 1.);
            let (rx, ry) = (u - t * dx, v - t * dy);
            let d2 = rx * rx + ry * ry;
            if d2 >= outer * outer {
                continue;
            }
            let alpha = ((outer - d2.sqrt()) * gain).round() as u8;
            // On equal coverage let the latest smear direction win.
            if alpha > 0 && alpha >= pixel[3] {
                *pixel = [red, green, blue, alpha];
            }
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn soft_center_does_not_depend_on_event_density() {
        let (start, mid, end) = ([2.5, 4.5], [9.5, 4.5], [15.5, 4.5]);
        let mut once = vec![[0; 4]; 18 * 9];
        let mut split = once.clone();
        let line = |page: &mut [[u8; 4]], a, b| draw(page, 18, a, b, 4., 0, 0x102030);
        assert!(line(&mut once, start, end));
        assert!(line(&mut split, start, mid) && line(&mut split, mid, end));
        assert!(line(&mut split, mid, mid));
        assert_eq!(once, split);
        assert_eq!(once[4 * 18 + 2], [16, 32, 48, 255]);
        assert_eq!(once[2 * 18 + 9][3], 128);
        assert_eq!(once[9][3], 0);
    }
}
