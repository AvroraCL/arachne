//! Work in elapsed wall time. An animation callback is not proof of presentation.
use std::slice;

/// # Safety
/// `samples` contains n finite nonnegative intervals in milliseconds followed
/// by room for eight results. The caller owns this disposable scratch space.
#[no_mangle]
pub unsafe extern "C" fn viewport_cadence(samples: *mut f64, n: usize, hz: f64) -> u32 {
    if n == 0 || n > 1000000 || !hz.is_finite() || hz < 0.0 {
        return 0;
    }
    let (data, result) = unsafe { slice::from_raw_parts_mut(samples, n + 8) }.split_at_mut(n);
    if data.iter().any(|d| !d.is_finite() || *d < 0.0) {
        return 0;
    }
    let duration = data.iter().sum::<f64>();
    if !duration.is_finite() || duration <= 0.0 {
        return 0;
    }
    data.sort_unstable_by(f64::total_cmp);
    let percentile = |p: usize| data[(n * p).div_ceil(100) - 1];
    // A long interval can span several refresh periods. Don't call this
    // "dropped frames": browser input and compositor cadence can differ.
    let late = if hz > 0.0 {
        data.iter().filter(|&&ms| ms * hz > 1500.0).count() as f64
    } else {
        -1.0
    };
    result.copy_from_slice(&[
        n as f64 * 1000.0 / duration,
        duration / n as f64,
        percentile(50),
        percentile(95),
        percentile(99),
        data[n - 1],
        late,
        data.iter().filter(|&&v| v == 0.0).count() as f64,
    ]);
    1
}

#[cfg(test)]
mod tests {
    use super::*;
    fn calc(d: &[f64], hz: f64) -> Option<Vec<f64>> {
        let mut a = d.to_vec();
        a.resize(d.len() + 8, 0.0);
        (unsafe { viewport_cadence(a.as_mut_ptr(), d.len(), hz) } == 1)
            .then(|| a[d.len()..].to_vec())
    }
    #[test]
    fn distinguishes_callback_halving_from_render_time() {
        let d = [1000.0 / 72.; 36];
        let r = calc(&d, 144.).unwrap();
        assert!((r[0] - 72.).abs() < 1e-8);
        assert_eq!(r[6], 36.);
        assert_eq!(calc(&d, 72.).unwrap()[6], 0.);
        assert_eq!(calc(&d, 0.).unwrap()[6], -1.);
    }
    #[test]
    fn reports_bursts_and_slow_intervals_without_discarding_samples() {
        let mut d = [10.; 20];
        d[0] = 0.;
        d[2] = 30.;
        assert_eq!(
            calc(&d, 100.).unwrap(),
            [20000. / 210., 10.5, 10., 10., 30., 30., 1., 1.]
        );
        for d in [
            &[][..],
            &[0., 0.],
            &[-1., 5.],
            &[f64::NAN],
            &[f64::INFINITY],
        ] {
            assert!(calc(d, 60.).is_none());
        }
    }
}
