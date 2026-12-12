//! Compress disposable atlas planes as one ordinary ZIP/DEFLATE member.
//! Fixed block boundaries keep the output independent of worker count. Each
//! non-final block ends with a byte-aligned sync flush, so a standard decoder
//! can continue with the next independent dictionary.
use super::CacheResult;
use crc32fast::Hasher;
use flate2::{write::DeflateEncoder, Compression};
use std::{
    collections::VecDeque,
    io::{self, Read, Seek, Write},
    thread,
};
use zip::{read::read_zipfile_from_stream, ZipWriter};

const BLOCK: usize = 512 * 1024;
pub(super) const MIN_SIZE: usize = 8 * BLOCK;

struct Block<'a> {
    body: &'a [u8],
    extra: Vec<u8>,
    crc: Hasher,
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

fn blocks<'a>(header: &[u8], data: &'a mut [u8], workers: usize) -> io::Result<Vec<Block<'a>>> {
    let count = data.len().div_ceil(BLOCK);
    let group = count.div_ceil(workers);
    thread::scope(|scope| {
        let mut jobs = Vec::new();
        for (index, batch) in data.chunks_mut(group * BLOCK).enumerate() {
            jobs.push(thread::Builder::new().spawn_scoped(scope, move || {
                batch
                    .chunks_mut(BLOCK)
                    .enumerate()
                    .map(|(local, bytes)| {
                        let number = index * group + local;
                        compress(
                            if number == 0 { header } else { &[] },
                            bytes,
                            number + 1 == count,
                        )
                    })
                    .collect::<io::Result<Vec<_>>>()
            })?);
        }
        let mut result = Vec::with_capacity(count);
        for job in jobs {
            result.extend(
                job.join()
                    .map_err(|_| io::Error::other("UV 缓存压缩失败"))??,
            );
        }
        Ok(result)
    })
}

struct Segments<'a>(VecDeque<&'a [u8]>);

impl Read for Segments<'_> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        while let Some(bytes) = self.0.front_mut() {
            if !bytes.is_empty() {
                return bytes.read(buffer);
            }
            self.0.pop_front();
        }
        Ok(0)
    }
}

pub(super) fn write<W: Write + Seek>(
    zip: &mut ZipWriter<W>,
    name: &str,
    header: &[u8],
    data: &mut [u8],
) -> CacheResult<()> {
    let size = u32::try_from(header.len() + data.len())?;
    let workers = thread::available_parallelism().map_or(1, |n| n.get().min(8));
    let parts = blocks(header, data, workers)?;
    let mut pieces = Segments(VecDeque::with_capacity(parts.len() * 2));
    let mut crc = Hasher::new();
    for part in &parts {
        crc.combine(&part.crc);
        pieces.0.push_back(part.body);
        pieces.0.push_back(&part.extra);
    }
    let compressed = u32::try_from(pieces.0.iter().map(|p| p.len()).sum::<usize>())?;
    // Adapt the already compressed data to ZipWriter's raw-copy API with a
    // local ZIP32 file header. The crate owns the archive and central directory.
    let mut prefix = Vec::with_capacity(30 + name.len());
    prefix.extend_from_slice(b"PK\x03\x04");
    for value in [20u16, 0, 8, 0, 33] {
        // v2.0, no flags, deflated, 1980-01-01
        prefix.extend_from_slice(&value.to_le_bytes());
    }
    for value in [crc.finalize(), compressed, size] {
        prefix.extend_from_slice(&value.to_le_bytes());
    }
    prefix.extend_from_slice(&u16::try_from(name.len())?.to_le_bytes());
    prefix.extend_from_slice(&0u16.to_le_bytes());
    prefix.extend_from_slice(name.as_bytes());
    let mut stream = prefix.as_slice().chain(pieces);
    let member = read_zipfile_from_stream(&mut stream)?.ok_or("UV 缓存条目缺失")?;
    zip.raw_copy_file(member)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;
    use zip::ZipArchive;

    #[test]
    fn sync_blocks_are_independent_of_worker_count() {
        let original: Vec<u8> = (0..BLOCK * 3 + 17).map(|i| (i % 113) as u8).collect();
        let mut data = original.clone();
        let encoded = |data: &mut [u8], workers| {
            let mut bytes = Vec::new();
            for part in blocks(b"prefix", data, workers).unwrap() {
                bytes.extend_from_slice(part.body);
                bytes.extend_from_slice(&part.extra);
            }
            bytes
        };
        let single = encoded(&mut data, 1);
        data.copy_from_slice(&original);
        assert_eq!(single, encoded(&mut data, 3));
        let mut decoded = Vec::new();
        flate2::read::DeflateDecoder::new(&single[..])
            .read_to_end(&mut decoded)
            .unwrap();
        assert_eq!(&decoded[..6], b"prefix");
        assert_eq!(&decoded[6..], original);
    }

    #[test]
    fn zero_and_incompressible_blocks_round_trip_in_a_normal_archive() {
        let mut state = 0x8dda_3f48_f9a8_9321u64;
        let random: Vec<u8> = (0..2 * BLOCK + 1)
            .map(|_| {
                state ^= state << 13;
                state ^= state >> 7;
                state ^= state << 17;
                state as u8
            })
            .collect();
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        write(&mut zip, "xyz.npy", b"array", &mut random.clone()).unwrap();
        write(&mut zip, "flags.npy", b"mask", &mut vec![0; BLOCK * 2]).unwrap();
        zip.start_file("small.npy", zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(b"ok").unwrap();
        let mut archive = ZipArchive::new(zip.finish().unwrap()).unwrap();
        assert_eq!(archive.len(), 3);
        let mut read = |key: &str| {
            let mut bytes = Vec::new();
            archive
                .by_name(key)
                .unwrap()
                .read_to_end(&mut bytes)
                .unwrap();
            bytes
        };
        assert_eq!(read("small.npy"), b"ok");
        assert_eq!(
            read("flags.npy"),
            [&b"mask"[..], &vec![0; 2 * BLOCK]].concat()
        );
        assert_eq!(read("xyz.npy"), [&b"array"[..], &random].concat());
    }
}
