//! Compare the compositor's ordinary bottom-up output with the last verified
//! gzip frame. AX01 is its own inverse: undo needs no second bake. Never infer
//! coverage from a blur radius, UV chart or blend mode.
use flate2::{read::GzDecoder, write::GzEncoder, Compression};
use std::io::{self, BufRead, Read, Write};

const STRIDE: usize = 15;
const FRAME: usize = 4096 * 4096 * STRIDE;
const LIMIT: usize = 2_097_152;

struct Difference<R> {
    base: R,
    offset: usize,
    records: Vec<u8>,
    scratch: Vec<u8>,
}

impl<R: Read> Difference<R> {
    fn new(base: R) -> Self {
        Self {
            base,
            offset: 0,
            records: Vec::new(),
            scratch: vec![0; 4096 * STRIDE],
        }
    }

    fn finish(mut self, expected: usize, mut out: impl Write) -> io::Result<()> {
        // Read through the trailer so an incomplete frame or bad CRC cannot
        // produce an apparently valid delta.
        if self.offset != expected || self.base.read(&mut [0])? != 0 {
            return Err(io::Error::other("Unexpected material frame length"));
        }
        out.write_all(b"AX01")?;
        out.write_all(&((self.records.len() / (STRIDE + 4)) as u32).to_le_bytes())?;
        out.write_all(&self.records)
    }
}

impl<R: Read> Write for Difference<R> {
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
                    if self.records.len() == LIMIT * (STRIDE + 4) {
                        return Err(io::Error::other(
                            "Dense material edit requires full preview",
                        ));
                    }
                    let id = self.offset / STRIDE + k * 128 + i;
                    self.records.extend_from_slice(&(id as u32).to_le_bytes());
                    self.records.extend(x.iter().zip(y).map(|(p, q)| p ^ q));
                }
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
    let mut delta = Difference::new(GzDecoder::new(input));
    arachne_paint::write_material_preview(&config[..], &mut delta)?;
    let mut gzip = GzEncoder::new(output, Compression::new(3));
    delta.finish(FRAME, &mut gzip)?;
    gzip.finish()?.flush()?;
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
        let mut d = Difference::new(&a[..]);
        d.write_all(&b[..STRIDE]).unwrap();
        d.write_all(&b[STRIDE..]).unwrap();
        let mut out = Vec::new();
        d.finish(a.len(), &mut out).unwrap();
        assert_eq!(&out[..8], b"AX01\x04\0\0\0");
        for record in out[8..].chunks_exact(19) {
            let at = u32::from_le_bytes(record[..4].try_into().unwrap()) as usize * STRIDE;
            for (v, x) in a[at..].iter_mut().zip(&record[4..]) {
                *v ^= x;
            }
        }
        assert_eq!(a, b);
    }

    #[test]
    fn rejects_short_or_long_base_and_misaligned_output() {
        let mut d = Difference::new(&[0; 16][..]);
        assert!(d.write(&[0]).is_err());
        d.write_all(&[0; 15]).unwrap();
        assert!(d.finish(15, io::sink()).is_err());
        assert!(Difference::new(io::empty()).write_all(&[0; 15]).is_err());
    }
}
