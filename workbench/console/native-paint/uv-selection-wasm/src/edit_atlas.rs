//! Conservative UV occupancy of the original chart, in bounded batches.
//! Preserve inclusive strip boundaries and the clipping order of chartFaces.
/// # Safety
/// Input contains count triangles of six doubles. The disjoint destination
/// is a zero-initialized or partially accumulated 128² or 512² byte mask.
#[no_mangle]
pub unsafe extern "C" fn edit_atlas_cells(
    src: *const f64,
    count: usize,
    dst: *mut u8,
    width: usize,
) -> bool {
    if !matches!(width, 128 | 512) || count > 2048 {
        return false;
    }
    let cell = |t: f64| ((t * width as f64) as usize).min(width - 1);
    let triangles = unsafe { std::slice::from_raw_parts(src.cast::<[[f64; 2]; 3]>(), count) };
    let used = unsafe { std::slice::from_raw_parts_mut(dst, width * width) };
    for tri in triangles {
        if !tri.iter().flatten().all(|v| v.is_finite()) {
            return false;
        }
        let ys = tri.map(|p| cell(p[1]));
        for y in *ys.iter().min().unwrap()..=*ys.iter().max().unwrap() {
            let low = y as f64 / width as f64;
            let high = (y + 1) as f64 / width as f64;
            let mut left = width;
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
                used[y * width + left..=y * width + right].fill(1);
            }
        }
    }
    true
}

/// Reproduce the historical first-fit order exactly for existing recipes.
/// Split only newly assigned cells, never shrink the original islands.
/// Returns false for a provisional layout when the whole tile is occupied.
fn allocate(used: &mut [u8], out: &mut [[f64; 3]], width: usize) -> bool {
    let mut n = 0;
    for w in [8, 4, 2, 1] {
        for y in (0..width).step_by(w) {
            for x in (0..width).step_by(w) {
                let start = y * width + x;
                if (0..w).any(|j| used[start + j * width..][..w].iter().any(|&v| v != 0)) {
                    continue;
                }
                for j in 0..w {
                    used[start + j * width..][..w].fill(1);
                }
                out[n] = [x as f64, y as f64, w as f64];
                n += 1;
                if n == out.len() {
                    return true;
                }
            }
        }
    }
    if n == 0 {
        // Keep a valid, non-degenerate chart for later unpacking, even in a
        // saturated atlas. Reserve no new UDIMs or texture files implicitly.
        let cols = (out.len() as f64).sqrt().ceil() as usize;
        let size = width as f64 / cols as f64;
        for (i, p) in out.iter_mut().enumerate() {
            *p = [(i % cols) as f64 * size, (i / cols) as f64 * size, size];
        }
        return false;
    }
    let mut side = 4.0;
    while n < out.len() {
        for i in 0..n {
            let [x, y, w] = out[i];
            if w != side * 2.0 {
                continue;
            }
            out[i][2] = side;
            for (dx, dy) in [(side, 0.0), (0.0, side), (side, side)] {
                out[n] = [x + dx, y + dy, side];
                n += 1;
                if n == out.len() {
                    return true;
                }
            }
        }
        side *= 0.5;
    }
    true
}

/// # Safety
/// Caller provides disjoint writable buffers for the occupancy mask and
/// count aligned triples in the shared coordinate arena.
#[no_mangle]
pub unsafe extern "C" fn edit_atlas_allocate(
    mask: *mut u8,
    dst: *mut f64,
    count: usize,
    width: usize,
) -> bool {
    if !matches!(width, 128 | 512) {
        return false;
    }
    if count == 0 {
        return true;
    }
    let used = unsafe { std::slice::from_raw_parts_mut(mask, width * width) };
    let out = unsafe { std::slice::from_raw_parts_mut(dst.cast::<[f64; 3]>(), count) };
    allocate(used, out, width)
}
