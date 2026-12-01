// Remove only whitespace between JSON tokens. Keep escapes and number spellings.
pub(crate) fn compact_json(bytes: &mut Vec<u8>) {
    let mut quoted = false;
    let mut escaped = false;
    bytes.retain(|&byte| {
        if quoted {
            if escaped {
                escaped = false;
            } else if byte == b'\\' {
                escaped = true;
            } else if byte == b'"' {
                quoted = false;
            }
            true
        } else {
            quoted = byte == b'"';
            !matches!(byte, b' ' | b'\t' | b'\r' | b'\n')
        }
    });
}
