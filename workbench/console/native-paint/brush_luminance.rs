pub(super) fn luminance([r, g, b, _]: [u8; 4]) -> f64 {
    0.299 * f64::from(r) + 0.587 * f64::from(g) + 0.114 * f64::from(b)
}

pub(super) fn round_half_up(value: f64) -> f64 {
    let whole = value.floor();
    whole + f64::from(value - whole >= 0.5)
}
