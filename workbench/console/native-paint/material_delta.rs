//! Compare the compositor's ordinary bottom-up output with the last verified
//! gzip frame. AX01 is its own inverse: undo needs no second bake. Skip only bands proven empty on both sides of a verified UV mask edit.
use flate2::{read::GzDecoder, write::GzEncoder, Compression};
use std::io::{self, BufRead, Read, Write};

const STRIDE: usize = 15;
const FRAME: usize = 4096 * 4096 * STRIDE;
const LIMIT: usize = 2_097_152;

struct Difference<R, W> {
    output: W,
    count: usize,
    base: R,
    offset: usize,
    records: Vec<u8>,
    scratch: Vec<u8>,
}

impl<R: Read, W: Write> Difference<R, W> {
    fn new(base: R, mut output: W, side: u32) -> io::Result<Self> {
        // Include the dimension, not the record count: the gzip trailer
        // carries the exact uncompressed length once the last row arrives.
        output.write_all(b"AX01")?;
        output.write_all(&side.to_le_bytes())?;
        Ok(Self {
            output,
            count: 0,
            base,
            offset: 0,
            records: Vec::new(),
            scratch: vec![0; 4096 * STRIDE],
        })
    }

    // Consume the gzip reference even for clean bands: a bad checksum or
    // truncated base must still fail the complete transaction.
    fn advance(&mut self, count: usize) -> io::Result<()> {
        if count > FRAME - self.offset || !count.is_multiple_of(STRIDE) {
            return Err(io::Error::other("Invalid material band"));
        }
        for pos in (0..count).step_by(self.scratch.len()) {
            let n = (count - pos).min(self.scratch.len());
            self.base.read_exact(&mut self.scratch[..n])?;
        }
        self.offset += count;
        Ok(())
    }

    fn finish(mut self, expected: usize) -> io::Result<W> {
        // Read through the trailer so an incomplete frame or bad CRC cannot
        // produce an apparently valid delta.
        if self.offset != expected || self.base.read(&mut [0])? != 0 {
            return Err(io::Error::other("Unexpected material frame length"));
        }
        Ok(self.output)
    }
}

impl<R: Read, W: Write> Write for Difference<R, W> {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if !bytes.len().is_multiple_of(STRIDE) || bytes.len() > FRAME - self.offset {
            return Err(io::Error::other("Expected packed material rows"));
        }
        for row in bytes.chunks(self.scratch.len()) {
            let old = &mut self.scratch[..row.len()];
            self.base.read_exact(old)?;
            for (k, (a, b)) in old
                .chunks(128 * STRIDE)
                .zip(row.chunks(128 * STRIDE))
                .enumerate()
            {
                if a == b {
                    continue;
                }
                for (i, (x, y)) in a
                    .chunks_exact(STRIDE)
                    .zip(b.chunks_exact(STRIDE))
                    .enumerate()
                {
                    if x == y {
                        continue;
                    }
                    if self.count == LIMIT {
                        return Err(io::Error::other(
                            "Dense material edit requires full preview",
                        ));
                    }
                    self.count += 1;
                    let id = self.offset / STRIDE + k * 128 + i;
                    self.records.extend_from_slice(&(id as u32).to_le_bytes());
                    self.records.extend(x.iter().zip(y).map(|(p, q)| p ^ q));
                }
            }
            if !self.records.is_empty() {
                self.output.write_all(&self.records)?;
                self.records.clear();
            }
            self.offset += row.len();
        }
        Ok(bytes.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

pub fn run(mut input: impl BufRead, output: impl Write) -> Result<(), Box<dyn std::error::Error>> {
    let mut config = Vec::new();
    input.read_until(b'\n', &mut config)?;
    let gzip = GzEncoder::new(output, Compression::new(3));
    let mut delta = Difference::new(GzDecoder::new(input), gzip, 4096)?;
    arachne_paint::write_material_delta(&config[..], &mut delta, Difference::advance)?;
    delta.finish(FRAME)?.finish()?.flush()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reversible_across_chunks_and_channels() {
        let mut a = vec![24; 4100 * STRIDE];
        let mut b = a.clone();
        for i in [0, 128, 4096, 4099] {
            b[i * STRIDE + i % STRIDE] = 199;
        }
        let mut d = Difference::new(&a[..], Vec::new(), 4096).unwrap();
        d.write_all(&b[..STRIDE]).unwrap();
        d.write_all(&b[STRIDE..]).unwrap();
        let out = d.finish(a.len()).unwrap();
        assert_eq!(&out[..8], b"AX01\0\x10\0\0");
        for record in out[8..].chunks_exact(19) {
            let at = u32::from_le_bytes(record[..4].try_into().unwrap()) as usize * STRIDE;
            for (v, x) in a[at..].iter_mut().zip(&record[4..]) {
                *v ^= x;
            }
        }
        assert_eq!(a, b);
    }

    #[test]
    fn skipped_rows_preserve_offsets_and_validate_the_base() {
        let mut d = Difference::new(&[0; STRIDE * 3][..], Vec::new(), 4096).unwrap();
        d.advance(STRIDE * 2).unwrap();
        d.write_all(&[1; STRIDE]).unwrap();
        let bytes = d.finish(STRIDE * 3).unwrap();
        assert_eq!(&bytes[8..12], &2u32.to_le_bytes());
        let mut short = Difference::new(io::empty(), io::sink(), 4096).unwrap();
        assert!(short.advance(STRIDE).is_err());
    }

    #[test]
    fn rejects_short_or_long_base_and_misaligned_output() {
        let mut d = Difference::new(&[0; 16][..], io::sink(), 4096).unwrap();
        assert!(d.write(&[0]).is_err());
        d.write_all(&[0; 15]).unwrap();
        assert!(d.finish(15).is_err());
        assert!(Difference::new(io::empty(), io::sink(), 4096)
            .unwrap()
            .write_all(&[0; 15])
            .is_err());
    }
}
