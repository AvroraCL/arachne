//! Shared plane identifiers for the local brush compositor's binary response.

pub(crate) const BELOW: u8 = 1;
pub(crate) const ABOVE: u8 = 2;
pub(crate) const MASK: u8 = 4;
pub(crate) const FEATHER: u8 = 8;
pub(crate) const BRUSH_TILE_SIDES: [u64; 2] = [256, 512];

#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn preferred_brush_tile_side(radius: f64, feather: f64) -> u32 {
    // Reserve a quarter tile on each side for travel and filter neighbours.
    // sqrt(2) for a rotated tip plus one radius of scatter fits within 2.5r.
    let [small, large] = BRUSH_TILE_SIDES;
    let reach = 2.5 * radius + 3.0 * (feather + 1.0);
    if radius > 0.0 && feather >= 0.0 && reach <= small as f64 / 4.0 {
        small as u32
    } else {
        large as u32
    }
}

/// Decode the plane offsets without moving the pixel buffer into Wasm.
#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn describe_brush_tile_reply(
    length: usize,
    flags: u32,
    side: usize,
    output: &mut [u32; 5],
) -> bool {
    let known = u32::from(BELOW | ABOVE | MASK | FEATHER);
    if flags & !known != 0 || flags & u32::from(MASK | FEATHER) == u32::from(FEATHER) {
        return false;
    }
    let row = side * side * size_of::<f32>();
    let mut offset = size_of::<u32>();
    for (index, (plane, lanes)) in [(0, 4), (BELOW, 4), (ABOVE, 4), (MASK, 1), (FEATHER, 1)]
        .into_iter()
        .enumerate()
    {
        if plane == 0 || flags & u32::from(plane) != 0 {
            output[index] = offset as u32;
            offset += row * lanes;
        } else {
            output[index] = 0;
        }
    }
    offset == length
}
