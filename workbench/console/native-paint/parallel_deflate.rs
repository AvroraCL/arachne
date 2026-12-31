//! Fixed-size independent DEFLATE blocks for disposable ZIP and gzip payloads.
//! Every non-final block ends on a byte boundary with a sync flush. A
//! standard decoder continues through the next independent dictionary.

use crc32fast::Hasher;
use flate2::{
    write::{DeflateEncoder, GzEncoder},
    Compression,
};
use std::{
    io::{self, Write},
    thread,
};

pub(crate) const BLOCK: usize = 512 * 1024;

pub(crate) struct Block<'a> {
    pub(crate) body: &'a [u8],
    pub(crate) extra: Vec<u8>,
    pub(crate) crc: Hasher,
}

fn compress<'a>(header: &[u8], input: &'a mut [u8], last: bool) -> io::Result<Block<'a>> {
    let mut crc = Hasher::new();
    crc.update(header);
    crc.update(input);
    let mut encoder =
        DeflateEncoder::new(Vec::with_capacity(input.len() + 1024), Compression::new(3));
    encoder.write_all(header)?;
    encoder.write_all(input)?;
    let bytes = if last {
        encoder.finish()?
    } else {
        encoder.flush()?;
        // Discard the final marker generated when this encoder is dropped.
        std::mem::take(encoder.get_mut())
    };
    // Return the compressed bytes in the space just vacated by the input.
    // Random data can grow slightly, especially the block carrying the NPY header.
    let used = bytes.len().min(input.len());
    input[..used].copy_from_slice(&bytes[..used]);
    Ok(Block {
        body: &input[..used],
        extra: bytes[used..].to_vec(),
        crc,
    })
}

/// Return blocks in source order regardless of which worker handles them.
/// ZIP embeds its NPY header in the first block. Streaming gzip terminates
/// only its last batch. Scratch space is bounded to one block per worker.
pub(crate) fn blocks<'a>(
    header: &[u8],
    planes: Vec<&'a mut [u8]>,
    block: usize,
    last: bool,
    workers: usize,
) -> io::Result<Vec<Block<'a>>> {
    let mut chunks: Vec<_> = planes
        .into_iter()
        .flat_map(|plane| plane.chunks_mut(block))
        .map(|bytes| (bytes, None))
        .collect();
    let count = chunks.len();
    crate::pixel_bands::for_each_task(&mut chunks, workers, |number, (bytes, output)| {
        *output = Some(compress(
            if number == 0 { header } else { &[] },
            std::mem::take(bytes),
            last && number + 1 == count,
        ));
    });
    chunks
        .into_iter()
        .map(|(_, result)| result.expect("all blocks processed"))
        .collect()
}

/// Produce one gzip member. The input planes are disposable and stay in
/// wire order regardless of how the scheduler distributes the blocks.
pub(crate) fn gzip(planes: Vec<&mut [u8]>, output: &mut Vec<u8>) -> io::Result<()> {
    let size: usize = planes.iter().map(|data| data.len()).sum();
    if size <= 2 * BLOCK || thread::available_parallelism().map_or(true, |n| n.get() == 1) {
        let mut stream = GzEncoder::new(output, Compression::new(3));
        for plane in planes {
            stream.write_all(plane)?;
        }
        return stream.finish().map(|_| ());
    }
    let parts = blocks(&[], planes, BLOCK, true, 8)?;
    let compressed: usize = parts.iter().map(|p| p.body.len() + p.extra.len()).sum();
    output.reserve_exact(compressed + 18);
    output.extend_from_slice(HEADER);
    let mut crc = Hasher::new();
    append(parts, output, &mut crc);
    trailer(output, crc, size as u32);
    Ok(())
}

// RFC 1952, DEFLATE, no optional fields, no timestamp, OS unknown.
const HEADER: &[u8] = &[0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 255];

fn append(parts: Vec<Block<'_>>, output: &mut Vec<u8>, crc: &mut Hasher) {
    for part in parts {
        crc.combine(&part.crc);
        output.extend_from_slice(part.body);
        output.extend_from_slice(&part.extra);
    }
}

fn trailer(output: &mut Vec<u8>, crc: Hasher, size: u32) {
    output.extend_from_slice(&crc.finalize().to_le_bytes());
    output.extend_from_slice(&size.to_le_bytes());
}

/// Staging area for a single gzip member whose source arrives in rows.
/// Preserve the compositor's reusable canvas rather than retaining all planes.
pub(crate) struct StreamingGzip {
    pending: Vec<u8>,
    output: Vec<u8>,
    crc: Hasher,
    size: u32,
}

// One 256px RGBA float plane, split across up to eight workers.
const BATCH: usize = 1024 * 1024;

impl StreamingGzip {
    pub(crate) fn new(raw_bytes: usize) -> Self {
        // Reserve once, including headroom for incompressible blocks. Growing
        // this buffer repeatedly while compressing can retain large allocations
        // in the system allocator between interactive requests.
        let mut output = Vec::with_capacity(raw_bytes + raw_bytes.div_ceil(BATCH / 8) * 1024 + 32);
        output.extend_from_slice(HEADER);
        Self {
            pending: Vec::with_capacity(BATCH),
            output,
            crc: Hasher::new(),
            size: 0,
        }
    }

    fn drain(&mut self, last: bool) -> io::Result<()> {
        if self.pending.is_empty() {
            if last {
                // Empty stream, or flush followed by finish: final empty DEFLATE block.
                self.output.extend_from_slice(&[3, 0]);
            }
            return Ok(());
        }
        self.size = self.size.wrapping_add(self.pending.len() as u32);
        let parts = blocks(&[], vec![&mut self.pending], BATCH / 8, last, 8)?;
        append(parts, &mut self.output, &mut self.crc);
        self.pending.clear();
        Ok(())
    }

    pub(crate) fn finish(mut self) -> io::Result<Vec<u8>> {
        self.drain(true)?;
        trailer(&mut self.output, self.crc, self.size);
        Ok(self.output)
    }
}

impl Write for StreamingGzip {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        if self.pending.len() == BATCH {
            self.drain(false)?;
        }
        let count = data.len().min(BATCH - self.pending.len());
        self.pending.extend_from_slice(&data[..count]);
        Ok(count)
    }
    fn flush(&mut self) -> io::Result<()> {
        self.drain(false)
    }
}

#[test]
fn gzip_preserves_plane_order_crc_and_size() {
    use std::io::Read;
    let mut seed = 81_u32;
    for lengths in [
        [0, 0, 0, 0],
        [1, 8, 13, 0],
        [BLOCK + 9, 0, 33, BLOCK * 2 + 1],
    ] {
        let mut planes = lengths.map(|len| {
            (0..len)
                .map(|_| {
                    seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                    (seed >> 24) as u8
                })
                .collect::<Vec<_>>()
        });
        let expected = planes.concat();
        let mut packed = Vec::new();
        gzip(
            planes.iter_mut().map(Vec::as_mut_slice).collect(),
            &mut packed,
        )
        .unwrap();
        let trailer = &packed[packed.len() - 8..];
        assert_eq!(&trailer[..4], &crc32fast::hash(&expected).to_le_bytes());
        assert_eq!(&trailer[4..], &(expected.len() as u32).to_le_bytes());
        let mut decoded = Vec::new();
        flate2::read::GzDecoder::new(&packed[..])
            .read_to_end(&mut decoded)
            .unwrap();
        assert!(decoded == expected);
    }
}

#[test]
fn streaming_gzip_handles_short_writes_and_explicit_flushes() {
    use std::io::Read;
    for len in [0, 17, BATCH, BATCH * 2 + 31] {
        let mut seed = 75u32;
        let raw: Vec<u8> = (0..len)
            .map(|_| {
                seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                (seed >> 24) as u8
            })
            .collect();
        for flush in [false, true] {
            let mut writer = StreamingGzip::new(len);
            for row in raw.chunks(3863) {
                writer.write_all(row).unwrap();
            }
            if flush {
                writer.flush().unwrap();
            }
            let packed = writer.finish().unwrap();
            let mut decoded = Vec::new();
            flate2::read::GzDecoder::new(&packed[..])
                .read_to_end(&mut decoded)
                .unwrap();
            assert!(decoded == raw);
        }
    }
}
