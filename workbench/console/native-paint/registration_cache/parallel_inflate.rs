//! Read independently flushed NPZ members produced by parallel_deflate.
//! A sync marker can also occur in arbitrary compressed data. Treat it as
//! a hint only, verify each stream boundary, length and the combined CRC,
//! and retry with the standard decoder on any mismatch.
use super::{CacheReader, CacheResult, CompressionMethod, Numeric};
use crate::{parallel_deflate::BLOCK, pixel_bands};
use crc32fast::Hasher;
use flate2::{Decompress, FlushDecompress, Status};
use std::io::Read;

fn decode(input: &[u8], bytes: &mut [u8], last: bool) -> Option<Hasher> {
    let mut decoder = Decompress::new(false);
    let status = decoder
        .decompress(input, bytes, FlushDecompress::None)
        .ok()?;
    if decoder.total_in() != input.len() as u64 || decoder.total_out() != bytes.len() as u64 {
        return None;
    }
    if last {
        if status != Status::StreamEnd {
            return None;
        }
    } else {
        // A sync flush leaves an open, byte-aligned raw DEFLATE stream.
        // End it with an empty final block; no additional output is valid.
        let end = decoder
            .decompress(&[3, 0], &mut [0], FlushDecompress::Finish)
            .ok()?;
        if status == Status::StreamEnd
            || end != Status::StreamEnd
            || decoder.total_out() != bytes.len() as u64
            || decoder.total_in() != input.len() as u64 + 2
        {
            return None;
        }
    }
    let mut crc = Hasher::new();
    crc.update(bytes);
    Some(crc)
}

fn inflate(part: &[u8], out: &mut [u8], header: usize, last: bool) -> Option<Hasher> {
    if header == 0 {
        return decode(part, out, last);
    }
    let mut prefix = vec![0; header + out.len()];
    let hash = decode(part, &mut prefix, last)?;
    out.copy_from_slice(&prefix[header..]);
    Some(hash)
}

/// Full surface users already have storage. Projection-only users retain
/// one scratch batch and immediately consume each slice.
pub(super) enum Output<'a, T> {
    Full(&'a mut [T]),
    Streaming(usize),
}

/// Called only after the NPY header, shape and payload size have been checked.
pub(super) fn visit<T: Numeric>(
    archive: &mut CacheReader,
    index: usize,
    mut target: Output<'_, T>,
    mut visit: impl FnMut(usize, &[T]) -> CacheResult<()>,
) -> CacheResult<bool> {
    let count = match &target {
        Output::Full(values) => values.len(),
        Output::Streaming(n) => *n,
    };
    let unit = size_of::<T>();
    let Some(payload) = count.checked_mul(unit) else {
        return Ok(false);
    };
    // A batch contains whole XYZ triples, including for f64. Bound both
    // buffers independently of the image size, even on an 8K atlas.
    const PIECES: usize = 24;
    const BATCH: usize = PIECES * BLOCK;
    let workers = pixel_bands::worker_count(pixel_bands::bake_limit());
    if workers < 2 || payload < super::parallel_deflate::MIN_SIZE || unit == 0 || BATCH % unit != 0
    {
        return Ok(false);
    }
    let mut file = archive.0.by_index_raw(index)?;
    if file.encrypted() || file.compression() != CompressionMethod::Deflated {
        return Ok(false);
    }
    let Some(header) = usize::try_from(file.size())?.checked_sub(payload) else {
        return Ok(false);
    };
    if header > 1 << 20 {
        return Ok(false);
    }
    let mut unread = usize::try_from(file.compressed_size())?;
    // The normal decoder also handles streams with unusually large blocks.
    let mut compressed = vec![0; unread.min(BATCH + 128 * 1024 + header)];
    let mut retained = 0;
    let blocks = payload.div_ceil(BLOCK);
    let marker = memchr::memmem::Finder::new(&[0, 0, 255, 255]);
    let mut crc = Hasher::new();
    let stride = BATCH / unit;
    let mut buffer = if matches!(&target, Output::Full(_)) {
        Vec::new()
    } else {
        vec![T::default(); stride.min(count)]
    };
    for first in (0..count).step_by(stride) {
        let n = (count - first).min(stride);
        let values = match &mut target {
            Output::Full(full) => &mut full[first..first + n],
            Output::Streaming(_) => &mut buffer[..n],
        };
        let out = super::numeric_bytes_mut(values);
        let base = first * unit / BLOCK;
        let mut jobs: Vec<_> = out.chunks_mut(BLOCK).map(|s| (s, None)).collect();
        let end = retained + unread.min(compressed.len() - retained);
        file.read_exact(&mut compressed[retained..end])?;
        unread -= end - retained;
        let mut cuts = [0usize; PIECES + 1];
        let mut markers = marker.find_iter(&compressed[..end]);
        for (i, cut) in cuts.iter_mut().enumerate().take(jobs.len() + 1).skip(1) {
            if base + i == blocks {
                if unread != 0 {
                    return Ok(false);
                }
                *cut = end;
            } else {
                let Some(mark) = markers.next() else {
                    return Ok(false);
                };
                *cut = mark + 4;
            }
        }
        let used = cuts[jobs.len()];
        pixel_bands::for_each_task(&mut jobs, workers, |i, (dst, hash)| {
            *hash = inflate(
                &compressed[cuts[i]..cuts[i + 1]],
                dst,
                if base + i == 0 { header } else { 0 },
                base + i + 1 == blocks,
            );
        });
        compressed.copy_within(used..end, 0);
        retained = end - used;
        for (_, hash) in jobs {
            let Some(hash) = hash else { return Ok(false) };
            crc.combine(&hash);
        }
        visit(first, values)?;
    }
    Ok(crc.finalize() == file.crc32())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::registration_cache::{write_npz, write_npz_with_options, NumericArray};
    use std::{env, fs};

    #[test]
    fn partial_final_block_and_xyz_straddling_boundaries_round_trip() {
        let file =
            env::temp_dir().join(format!("arachne-parallel-grid-{}.npz", std::process::id()));
        const ROWS: usize = 1027;
        const WIDTH: usize = 1024;
        let expected = (0..ROWS * WIDTH * 3)
            .map(|n| (n % 997) as f32)
            .collect::<Vec<_>>();
        let mut scratch = expected.clone();
        let shape = [ROWS, WIDTH, 3];
        write_npz(
            &file,
            [Ok(("xyz", NumericArray::scratch(&mut scratch, &shape)))],
        )
        .unwrap();
        let mut source = CacheReader::open(&file).unwrap();
        if pixel_bands::worker_count(pixel_bands::bake_limit()) > 1 {
            let mut next = 0;
            let used = visit::<[f32; 3]>(
                &mut source,
                0,
                Output::Streaming(ROWS * WIDTH),
                |first, points| {
                    assert_eq!(first, next);
                    next += points.len();
                    assert_eq!(points.as_flattened(), &expected[first * 3..next * 3]);
                    Ok(())
                },
            )
            .unwrap();
            assert!(used);
            let mut direct = vec![[0f32; 3]; ROWS * WIDTH];
            assert!(visit(&mut source, 0, Output::Full(&mut direct), |_, _| Ok(())).unwrap());
            assert_eq!(direct.as_flattened(), expected);
            assert_eq!(next, ROWS * WIDTH);
        }
        let dims = shape.map(Some);
        let full = source.array::<[f32; 3]>("xyz", &dims, 1).unwrap();
        assert_eq!(full.as_flattened(), expected);
        let mask = source
            .map_grid::<[f32; 3]>("xyz", &dims, 1, |first, points, out| {
                for (i, (&point, flag)) in points.iter().zip(out).enumerate() {
                    let n = 3 * (first + i);
                    assert_eq!(point, expected[n..n + 3]);
                    *flag = (point[1] as usize % 7) as u8;
                }
                Ok(())
            })
            .unwrap();
        assert_eq!(mask.len(), ROWS * WIDTH);
        assert!(mask
            .iter()
            .enumerate()
            .all(|(i, &value)| value == ((3 * i + 1) % 997 % 7) as u8));
        assert!(source
            .map_grid::<[f32; 3]>("xyz", &dims, 0, |_, _, _| Ok(()))
            .is_err());
        assert!(source
            .map_grid::<[f64; 3]>("xyz", &dims, 1, |_, _, _| Ok(()))
            .is_err());
        assert!(source
            .map_grid::<[f32; 3]>(
                "xyz",
                &[Some(ROWS), Some(WIDTH + 1), Some(3)],
                1,
                |_, _, _| Ok(())
            )
            .is_err());
        drop(source);
        // A wrong central checksum must never return an apparently valid mask.
        let mut buf = fs::read(&file).unwrap();
        let central = buf.windows(4).rposition(|s| s == b"PK\x01\x02").unwrap();
        buf[central + 16] ^= 1;
        fs::write(&file, buf).unwrap();
        let mut source = CacheReader::open(&file).unwrap();
        assert!(source.array::<[f32; 3]>("xyz", &dims, 1).is_err());
        assert!(source
            .map_grid::<[f32; 3]>("xyz", &dims, 1, |_, _, _| Ok(()))
            .is_err());
        drop(source);
        fs::remove_file(file).unwrap();
    }

    #[test]
    fn legacy_and_sampled_f64_grids_match_the_regular_reader() {
        let file = env::temp_dir().join(format!("arachne-project-grid-{}.npz", std::process::id()));
        let shape = [9, 8, 3];
        let grid = (0..216).map(|x| x as f64).collect::<Vec<_>>();
        for zipped in [true, false] {
            write_npz_with_options(
                &file,
                [
                    Ok(("xyz", NumericArray::new(&grid, &shape))),
                    Ok((
                        "column",
                        NumericArray {
                            fortran_order: true,
                            ..NumericArray::new(&grid, &shape)
                        },
                    )),
                ],
                zipped,
            )
            .unwrap();
            let mut source = CacheReader::open(&file).unwrap();
            for member in ["xyz", "column"] {
                for step in [1, 2, 4] {
                    let expected = source
                        .array::<[f64; 3]>(member, &shape.map(Some), step)
                        .unwrap();
                    let mask = source
                        .map_grid::<[f64; 3]>(
                            member,
                            &shape.map(Some),
                            step,
                            |first, points, out| {
                                assert_eq!(points, &expected[first..first + points.len()]);
                                for (p, value) in points.iter().zip(out) {
                                    *value = p[2] as u8;
                                }
                                Ok(())
                            },
                        )
                        .unwrap();
                    assert_eq!(
                        mask,
                        expected.iter().map(|p| p[2] as u8).collect::<Vec<_>>()
                    );
                }
            }
        }
        fs::remove_file(file).unwrap();
    }
}
