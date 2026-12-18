// Large RGBE strings and dense animation tracks are usually already compact.
// For a block with no whitespace or escape, only the parity of its quotes
// affects the next block. Independent byte lanes let LLVM vectorize the scan.
const BLOCK: usize = 128;

fn quote_parity(block: &[u8; BLOCK]) -> Option<bool> {
    let mut quotes = [0u8; 16];
    let mut special = [0u8; 16];
    for lane in block.as_chunks::<16>().0 {
        for (j, &b) in lane.iter().enumerate() {
            special[j] |= u8::from(b <= b' ') | u8::from(b == b'\\');
            quotes[j] ^= u8::from(b == b'"');
        }
    }
    (special == [0; 16]).then(|| quotes.iter().sum::<u8>() % 2 != 0)
}

#[derive(Default)]
struct StringState {
    quoted: bool,
    escaped: bool,
}

impl StringState {
    fn keep(&mut self, byte: u8) -> bool {
        if self.quoted {
            if self.escaped {
                self.escaped = false;
            } else if byte == b'\\' {
                self.escaped = true;
            } else if byte == b'"' {
                self.quoted = false;
            }
            true
        } else {
            self.quoted = byte == b'"';
            !matches!(byte, b' ' | b'\t' | b'\r' | b'\n')
        }
    }
}

// Strip whitespace between tokens without changing strings or number spellings.
pub(crate) fn compact_json(bytes: &mut Vec<u8>) {
    let mut state = StringState::default();
    // Plain text and indented JSON rarely have a whole block to skip.
    // Probe at most sixteen evenly spaced blocks before using the fast path.
    let blocks = bytes.as_chunks::<BLOCK>().0;
    if !blocks
        .iter()
        .step_by(blocks.len().div_ceil(16).max(1))
        .any(|b| quote_parity(b).is_some())
    {
        bytes.retain(|&b| state.keep(b));
        return;
    }
    let mut written = 0;
    for offset in (0..bytes.len()).step_by(BLOCK) {
        if !state.escaped {
            if let Some(odd) = bytes[offset..].first_chunk().and_then(quote_parity) {
                state.quoted ^= odd;
                if written != offset {
                    bytes.copy_within(offset..offset + BLOCK, written);
                }
                written += BLOCK;
                continue;
            }
        }
        for i in offset..(offset + BLOCK).min(bytes.len()) {
            let byte = bytes[i];
            if state.keep(byte) {
                bytes[written] = byte;
                written += 1;
            }
        }
    }
    bytes.truncate(written);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_exact_string_and_number_bytes_at_every_boundary() {
        for n in 0..=2 * BLOCK {
            let text = format!(
                r#""{}\" 空 格 \\ \" \n \u0031 🚢{}""#,
                "a".repeat(n),
                "b".repeat(3 * BLOCK)
            );
            let dense = r#"{"x":-0.00120e+003,"k":[1,2,3]},"#.repeat(10);
            let mut bytes = format!(" \r\n[ {text},\t{dense} \"尾  流\" \r]\n").into_bytes();
            let expected = format!("[{text},{dense}\"尾  流\"]");
            compact_json(&mut bytes);
            assert_eq!(bytes, expected.as_bytes(), "prefix length {n}");
            compact_json(&mut bytes);
            assert_eq!(bytes, expected.as_bytes());
        }
    }

    #[test]
    fn handles_empty_input_and_whitespace_only_blocks() {
        for n in [0, 1, BLOCK - 1, BLOCK, BLOCK + 1, BLOCK * 3] {
            let mut spaces = vec![b' '; n];
            compact_json(&mut spaces);
            assert!(spaces.is_empty());
        }
    }
}
