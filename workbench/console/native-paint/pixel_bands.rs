//! Split a contiguous pixel buffer for independent pointwise work.

/// The callback receives the band's first index and its disjoint pixels.
/// Keep small images serial. Use only for independent pixels, outside other
/// parallel loops. The calling thread also works on the image.
pub(crate) fn for_each_band<T: Send>(
    pixels: &mut [T],
    min_pixels: usize,
    operation: impl Fn(usize, &mut [T]) + Sync,
) {
    if pixels.is_empty() {
        return;
    }
    let bands = (pixels.len() / min_pixels.max(1)).min(8);
    let workers = if bands > 1 && !cfg!(target_arch = "wasm32") {
        std::thread::available_parallelism().map_or(1, |n| n.get().min(bands))
    } else {
        1
    };
    if workers <= 1 {
        operation(0, pixels);
        return;
    }
    // Borrow one whole band per lock. If the OS cannot create a helper the
    // caller still drains the remaining work without missing any pixels.
    let size = pixels.len().div_ceil(workers);
    let bands = std::sync::Mutex::new(pixels.chunks_mut(size).enumerate());
    let drain = || loop {
        let next = bands.lock().unwrap().next();
        let Some((i, band)) = next else { break };
        operation(i * size, band);
    };
    std::thread::scope(|scope| {
        for _ in 1..workers {
            if std::thread::Builder::new()
                .spawn_scoped(scope, &drain)
                .is_err()
            {
                break;
            }
        }
        drain();
    });
}

#[test]
fn independent_bands_preserve_global_offsets_and_tail_pixels() {
    for count in [0, 1, 31, 32, 33, 257, 131_073] {
        let mut pixels = vec![0; count];
        for_each_band(&mut pixels, 16, |first, band| {
            for (i, pixel) in band.iter_mut().enumerate() {
                *pixel += first + i + 1;
            }
        });
        assert!(pixels.into_iter().eq(1..=count));
    }
}
