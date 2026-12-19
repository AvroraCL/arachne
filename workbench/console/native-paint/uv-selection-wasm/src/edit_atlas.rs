//! Conservative UV occupancy of the original chart, in bounded batches.
//! Preserve inclusive strip boundaries and the clipping order of chartFaces.
const SIDE: usize = 128;
fn cell(t: f64) -> usize {
    ((t * SIDE as f64) as usize).min(SIDE - 1)
}

/// # Safety
/// Input contains count triangles of six doubles. The disjoint destination
/// is a zero-initialized or partially accumulated 128 x 128 byte mask.
#[no_mangle]
pub unsafe extern "C" fn edit_atlas_cells(src: *const f64, count: usize, dst: *mut u8) -> bool {
    if count > 2048 {
        return false;
    }
    let triangles = unsafe { std::slice::from_raw_parts(src.cast::<[[f64; 2]; 3]>(), count) };
    let used = unsafe { std::slice::from_raw_parts_mut(dst, SIDE * SIDE) };
    for tri in triangles {
        if !tri.iter().flatten().all(|v| v.is_finite()) {
            return false;
        }
        let ys = tri.map(|p| cell(p[1]));
        for y in *ys.iter().min().unwrap()..=*ys.iter().max().unwrap() {
            let low = y as f64 / SIDE as f64;
            let high = (y + 1) as f64 / SIDE as f64;
            let mut left = SIDE;
            let mut right = 0;
            let mut include = |x| {
                left = left.min(cell(x));
                right = right.max(cell(x));
            };
            for i in 0..3 {
                let [x, v] = tri[i];
                let [u, w] = tri[(i + 1) % 3];
                if (low..=high).contains(&v) {
                    include(x);
                }
                for h in [low, high] {
                    if (v < h && w >= h) || (w < h && v >= h) {
                        include(x + (u - x) * (h - v) / (w - v));
                    }
                }
            }
            if left <= right {
                used[y * SIDE + left..=y * SIDE + right].fill(1);
            }
        }
    }
    true
}
