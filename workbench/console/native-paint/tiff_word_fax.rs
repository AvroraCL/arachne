use fax::maps::{black, white};
use fax::BitReader;
use std::io;

struct Bits<'a> {
    bytes: &'a [u8],
    position: usize,
}

impl BitReader for Bits<'_> {
    type Error = ();

    fn peek(&self, count: u8) -> Option<u16> {
        let rest = self.bytes.get(self.position / 8..)?;
        let [hi, mid, lo] = std::array::from_fn(|i| rest.get(i).copied().unwrap_or(0));
        let word = u32::from_be_bytes([0, hi, mid, lo]);
        let shift = 24 - self.position % 8 - usize::from(count);
        let mask = (1 << count) - 1;
        Some(((word >> shift) & mask) as u16)
    }

    fn consume(&mut self, count: u8) -> Result<(), ()> {
        let end = self.position + usize::from(count);
        if end > self.bytes.len() * 8 {
            return Err(());
        }
        self.position = end;
        Ok(())
    }

    fn bits_to_byte_boundary(&self) -> u8 {
        ((8 - self.position % 8) % 8) as u8
    }
}

pub(crate) fn read_word_fax(input: &[u8], output: &mut [u8], width: usize) -> io::Result<()> {
    let bad_row = || {
        io::Error::new(
            io::ErrorKind::InvalidData,
            "incomplete word-aligned TIFF fax row",
        )
    };
    let mut bits = Bits {
        bytes: input,
        position: 0,
    };
    for row in output.chunks_exact_mut(width.div_ceil(8)) {
        row.fill(0);
        bits.position = bits.position.next_multiple_of(16);
        let mut x = 0;
        let mut is_black = false;
        while x < width {
            let start = x;
            loop {
                let code = if is_black {
                    black::decode(&mut bits)
                } else {
                    white::decode(&mut bits)
                };
                let run = usize::from(code.ok_or_else(bad_row)?);
                x += run;
                if x > width {
                    return Err(bad_row());
                }
                if run < 64 {
                    break;
                }
            }
            if is_black {
                for column in start..x {
                    row[column / 8] |= 0x80 >> (column % 8);
                }
            }
            is_black = !is_black;
        }
    }
    Ok(())
}
