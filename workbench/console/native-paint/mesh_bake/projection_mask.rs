use super::Result;

// Coordinates are normalized in the displayed PNG (top left origin).
pub(super) fn raster(side: usize, spots: &[[f64; 4]]) -> Result<Vec<u8>> {
    if spots.is_empty() {
        return Ok(Vec::new());
    }
    if spots.len() > 128 {
        return Err("局部投射修正过多".into());
    }
    let mut dst = vec![0u8; side * side];
    let scale = side as f64;
    for &[u, v, r, w] in spots {
        if ![u, v, w].iter().all(|x| (0.0..=1.0).contains(x)) || !(0.001..=0.25).contains(&r) {
            return Err("无效的局部修正参数".into());
        }
        let (cx, cy, rad) = (u * scale, v * scale, r * scale);
        let bounds = |c: f64| (c - rad) as usize..side.min((c + rad).ceil() as usize);
        for y in bounds(cy) {
            for x in bounds(cx) {
                let d =
                    ((x as f64 + 0.5 - cx).powi(2) + (y as f64 + 0.5 - cy).powi(2)) / (rad * rad);
                let value = (255. * w * (1. - d).max(0.)).round() as u8;
                dst[y * side + x] = dst[y * side + x].max(value);
            }
        }
    }
    Ok(dst)
}

#[test]
fn brush_coordinates_match_png_and_are_bounded() {
    let m = raster(10, &[[0.05, 0.05, 0.2, 1.]]).unwrap();
    assert_eq!(m[0], 255);
    assert_eq!(m[90], 0);
    assert!(m[1] > 0 && m[1] < 255);
    assert!(raster(10, &[[0., 0., 1., 1.]]).is_err());
}
