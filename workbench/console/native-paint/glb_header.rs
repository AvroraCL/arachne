//! Shared validation of the GLB 2.0 JSON chunk header.

pub(crate) fn json_chunk_size(header: &[u8; 20], file_size: Option<u64>) -> Option<u32> {
    if &header[..4] != b"glTF" || header[4..8] != [2, 0, 0, 0] || &header[16..] != b"JSON" {
        return None;
    }
    let length = u32::from_le_bytes(header[12..16].try_into().unwrap());
    if let Some(size) = file_size {
        let total = u32::from_le_bytes(header[8..12].try_into().unwrap());
        if u64::from(total) != size || length % 4 != 0 || size < u64::from(length) + 28 {
            return None;
        }
    }
    Some(length)
}
