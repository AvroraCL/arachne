//! Binary header shared by the warm preview worker and its reader.

pub(crate) const HEADER_BYTES: usize = 12;
pub(crate) const MAX_BODY: usize = 68 * 1024 * 1024;
pub(crate) const RAW: u32 = 0;
pub(crate) const ERROR: u32 = 1;
pub(crate) const DEFLATED: u32 = 2;
const KIND_SHIFT: u32 = 30;

#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn header(id: u64, kind: u32, size: usize) -> [u8; HEADER_BYTES] {
    let mut result = [0; HEADER_BYTES];
    result[..8].copy_from_slice(&id.to_le_bytes());
    result[8..].copy_from_slice(&(kind << KIND_SHIFT | size as u32).to_le_bytes());
    result
}

#[cfg(target_arch = "wasm32")]
pub(crate) fn parse(header: &[u8; HEADER_BYTES]) -> Option<(u64, u32, usize)> {
    let id = u64::from_le_bytes(header[..8].try_into().unwrap());
    let packed = u32::from_le_bytes(header[8..].try_into().unwrap());
    let kind = packed >> KIND_SHIFT;
    let size = (packed & ((1 << KIND_SHIFT) - 1)) as usize;
    (id <= (1 << 53) - 1 && matches!(kind, RAW | ERROR | DEFLATED) && size <= MAX_BODY)
        .then_some((id, kind, size))
}
