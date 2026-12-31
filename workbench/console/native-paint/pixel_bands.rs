//! Schedule bounded work on disjoint pixel bands or independent output files.

pub(crate) fn worker_count(limit: usize) -> usize {
    if limit <= 1 || cfg!(target_arch = "wasm32") {
        1
    } else {
        std::thread::available_parallelism().map_or(1, |n| n.get().min(limit).min(8))
    }
}

pub(crate) fn bake_limit() -> usize {
    std::env::var("ARACHNE_BAKE_THREADS")
        .ok()
        .and_then(|value| value.parse::<usize>().ok())
        .filter(|n| *n > 0)
        .unwrap_or(8)
        .min(8)
}

/// Give each task its own output slot. Work may complete in any order,
/// but the caller reads results in the original, deterministic order.
pub(crate) fn for_each_task<T: Send>(
    tasks: &mut [T],
    max_workers: usize,
    operation: impl Fn(usize, &mut T) + Sync,
) {
    let workers = worker_count(tasks.len().min(max_workers));
    if workers == 1 {
        for (i, task) in tasks.iter_mut().enumerate() {
            operation(i, task);
        }
    } else {
        for_each_chunk(tasks, workers, 1, |i, item| operation(i, &mut item[0]));
    }
}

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
    let workers = worker_count(pixels.len() / min_pixels.max(1));
    if workers <= 1 {
        operation(0, pixels);
        return;
    }
    for_each_chunk(pixels, workers, pixels.len().div_ceil(workers), operation);
}

fn for_each_chunk<T: Send>(
    pixels: &mut [T],
    workers: usize,
    size: usize,
    operation: impl Fn(usize, &mut [T]) + Sync,
) {
    // Borrow one whole band per lock. If the OS cannot create a helper the
    // caller still drains the remaining work without missing any pixels.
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

#[test]
fn independent_tasks_keep_their_slots_for_any_budget() {
    for count in [0, 1, 7, 9, 25, 33] {
        for limit in [0, 1, 2, 8, usize::MAX] {
            let mut slots = vec![0; count];
            for_each_task(&mut slots, limit, |i, slot| *slot += i + 1);
            assert!(slots.into_iter().eq(1..=count));
        }
    }
}
