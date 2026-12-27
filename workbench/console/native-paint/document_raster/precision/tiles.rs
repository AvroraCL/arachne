// Choose a square core independently of the halo. A full-width PNG strip,
// the premultiplied scratch planes and the effect intermediates must coexist.
// Keep placed images within the packed-row cache for unscaled 8K sources.
pub(super) fn core_size(
    memory_mib: usize,
    [width, height]: [usize; 2],
    row_bytes: usize,
    pad: usize,
    has_images: bool,
    effects: bool,
) -> usize {
    let budget = (memory_mib / 48).clamp(64, 512) << 20;
    let bytes_per_pixel = if effects { 64 } else { 40 };
    // One unscaled 16-bit RGBA source fits 1536 8K rows in 96 MiB.
    // Leave four rows for rounding and interpolation around the band.
    let max_side = if has_images { 1536 - 4 } else { super::super::MAX_TILE_SIDE };
    for tile in [2048usize, 1024] {
        let side = tile + pad * 2;
        if tile <= width.min(height)
            && side <= max_side
            && side * side * bytes_per_pixel + tile * row_bytes <= budget
        {
            return tile;
        }
    }
    512
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn account_for_strip_halo_and_packed_sources() {
        let size = |ram, pad, placed| core_size(ram, [8192, 2048], 8192 * 8, pad, placed, true);
        assert_eq!(size(4096, 64, false), 512);
        assert_eq!(size(8192, 64, false), 1024);
        assert_eq!(size(24576, 64, false), 2048);
        assert_eq!(size(24576, 64, true), 1024);
        assert_eq!(size(24576, 256, true), 512);
        assert_eq!(size(24576, 700, false), 1024);
        assert_eq!(
            core_size(24576, [8192, 384], 8192 * 8, 0, false, false),
            512
        );
    }
}
