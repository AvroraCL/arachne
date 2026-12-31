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

pub(crate) fn compress<'a>(
    header: &[u8],
    input: &'a mut [u8],
    last: bool,
) -> io::Result<Block<'a>> {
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

// Keep only borrowed slices for the part list. Each worker allocates
// scratch for a single block, even for an incompressible 4K plane.
fn gzip_blocks<'a>(planes: Vec<&'a mut [u8]>) -> io::Result<Vec<Block<'a>>> {
    let mut chunks: Vec<_> = planes
        .into_iter()
        .flat_map(|plane| plane.chunks_mut(BLOCK))
        .map(|bytes| (bytes, None))
        .collect();
    let count = chunks.len();
    crate::pixel_bands::for_each_band(&mut chunks, 1, |first, band| {
        for (local, (bytes, output)) in band.iter_mut().enumerate() {
            let number = first + local;
            *output = Some(compress(&[], std::mem::take(bytes), number + 1 == count));
        }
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
    let parts = gzip_blocks(planes)?;
    let compressed: usize = parts.iter().map(|p| p.body.len() + p.extra.len()).sum();
    output.reserve_exact(compressed + 18);
    // RFC 1952, DEFLATE, no optional fields, no timestamp, OS unknown.
    output.extend_from_slice(&[0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 255]);
    let mut crc = Hasher::new();
    for part in parts {
        crc.combine(&part.crc);
        output.extend_from_slice(part.body);
        output.extend_from_slice(&part.extra);
    }
    output.extend_from_slice(&crc.finalize().to_le_bytes());
    output.extend_from_slice(&(size as u32).to_le_bytes());
    Ok(())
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
