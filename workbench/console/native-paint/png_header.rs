//! Shared PNG header inspection for verified render outputs.

pub fn png_size_matches(header: &[u8], [width, height]: [u32; 2]) -> bool {
    header.len() >= 24
        && &header[..8] == b"\x89PNG\r\n\x1a\n"
        && &header[12..16] == b"IHDR"
        && header[16..20] == width.to_be_bytes()
        && header[20..24] == height.to_be_bytes()
}
