//! Shared plane identifiers for the local brush compositor's binary response.

pub(crate) const BELOW: u8 = 1;
pub(crate) const ABOVE: u8 = 2;
pub(crate) const MASK: u8 = 4;
pub(crate) const FEATHER: u8 = 8;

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
