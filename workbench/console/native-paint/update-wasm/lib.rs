//! One small Wasm instance per transfer. All offsets are within the signed
//! package limit (1536 MiB). The host supplies monotonic time and owns I/O.
use std::cell::Cell;

const BLOCK: u32 = 2 * 1024 * 1024;
const BACKOFF: [i32; 4] = [1_000, 2_000, 4_000, 8_000];

/// Keep the original gzip member offsets and cache filenames intact.
#[no_mangle]
pub extern "C" fn range_end(start: u32, end: u32) -> u32 {
    start.saturating_add(BLOCK).min(end)
}

/// A new mirror is worth trying immediately. Only transient failures may
/// revisit a source. Each successful block starts a fresh retry budget.
#[no_mangle]
pub extern "C" fn retry_delay(failures: u32, fresh: bool) -> i32 {
    if failures == 0 || failures as usize > BACKOFF.len() {
        return -1;
    }
    if fresh {
        0
    } else {
        BACKOFF[failures as usize - 1]
    }
}

#[no_mangle]
pub extern "C" fn retryable(status: u32) -> bool {
    matches!(status, 0 | 408 | 425 | 429 | 500..=599)
}

#[derive(Default, Clone, Copy)]
struct Meter {
    baseline: f64,
    pending: u32,
    rate: f64,
}

impl Meter {
    fn sample(&mut self, now: f64, bytes: u32) {
        self.pending += bytes;
        let elapsed = now - self.baseline;
        if elapsed >= 500.0 {
            let measured = self.pending as f64 * 1000.0 / elapsed;
            // Smooth short network bursts over roughly three seconds.
            let weight = if self.rate == 0.0 {
                1.0
            } else {
                elapsed / (3000.0 + elapsed)
            };
            self.rate += (measured - self.rate) * weight;
            self.pending = 0;
            self.baseline = now;
        }
    }
    fn speed(self, now: f64) -> f64 {
        if now - self.baseline > 3000.0 {
            0.0
        } else {
            self.rate
        }
    }
}

thread_local! {
    static METER: Cell<Meter> = Cell::new(Meter::default());
}

#[no_mangle]
pub extern "C" fn reset_meter(now: f64) {
    METER.set(Meter {
        baseline: now,
        ..Meter::default()
    });
}

/// Count only new bytes. Cached prefixes never enter the speed estimate.
#[no_mangle]
pub extern "C" fn record_bytes(now: f64, bytes: u32) {
    let mut meter = METER.get();
    meter.sample(now, bytes);
    METER.set(meter);
}

#[no_mangle]
pub extern "C" fn speed(now: f64) -> f64 {
    METER.get().speed(now)
}

#[no_mangle]
pub extern "C" fn remaining_seconds(now: f64, remaining: u32) -> i32 {
    let rate = speed(now);
    if rate <= 0.0 {
        -1
    } else {
        (remaining as f64 / rate).ceil() as i32
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn split_and_retry() {
        assert_eq!(range_end(700, 800), 800);
        assert_eq!(range_end(700, 12_000_000), 700 + BLOCK);
        assert_eq!(retry_delay(1, true), 0);
        assert_eq!(retry_delay(4, false), 8000);
        assert_eq!(retry_delay(5, false), -1);
        assert!(retryable(503) && retryable(0) && !retryable(404));
    }
    #[test]
    fn slow_stream_and_stale_samples() {
        reset_meter(100.);
        record_bytes(400., 3000);
        record_bytes(1100., 7000);
        assert_eq!(speed(1100.), 10000.);
        assert_eq!(remaining_seconds(1100., 21000), 3);
        assert_eq!(remaining_seconds(4200., 21000), -1);
        reset_meter(5000.);
        assert_eq!(speed(5000.), 0.);
    }
}
