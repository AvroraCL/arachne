pub(crate) fn brush_offset(seed: u32, ordinal: u32, scatter: f64, radius: f64) -> [f64; 2] {
    let hash = seed.wrapping_add(0x9e37_79b9u32.wrapping_mul(ordinal));
    let hash = (hash ^ (hash >> 16)).wrapping_mul(0x7feb_352d);
    let hash = (hash ^ (hash >> 15)).wrapping_mul(0x846c_a68b);
    let hash = hash ^ (hash >> 16);
    let angle = f64::from(hash & 0xffff) * (std::f64::consts::TAU / 65536.0);
    let distance = scatter * radius * (f64::from(hash >> 16) / 65535.0).sqrt();
    [angle.cos() * distance, angle.sin() * distance]
}
