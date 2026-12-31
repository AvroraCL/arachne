//! Independent raw DEFLATE spans for large registered models.
//! A sync flush ends on a byte boundary. Each new span starts with an empty
//! dictionary, so concatenating these spans produces one ordinary ZIP member.
use super::{digest_hex, Result, MIB};
use flate2::{Compress, Compression, FlushCompress, Status};
use sha2::{Digest, Sha256};
use std::io::{Read, Seek, Write};
use zip::ZipWriter;

pub(super) const MODEL: &str = "registration/model.glb";
const BLOCK: usize = 512 * 1024;
const OVERHEAD: usize = 2048;
const CHANGED: &str = "打包时交付文件大小变化";

struct Slot {
    input: Vec<u8>,
    encoded: Vec<u8>,
    encoder: Compress,
}

pub(super) struct Pool(Vec<Slot>);

impl Pool {
    pub(super) fn reserve(length: u64, budget: u64, available: usize) -> Option<Self> {
        // Prefer the regular streaming writer on small inputs and low-memory hosts.
        if !(16 * MIB..=128 * MIB).contains(&length) {
            return None;
        }
        let room = budget.saturating_sub(length) / (2 * BLOCK + OVERHEAD) as u64;
        let count = available.min(room as usize).min(4);
        if count < 2 {
            return None;
        }
        let mut slots = Vec::new();
        for _ in 0..count {
            let mut input = Vec::new();
            input.try_reserve_exact(BLOCK).ok()?;
            input.resize(BLOCK, 0);
            let mut encoded = Vec::new();
            encoded.try_reserve_exact(BLOCK + OVERHEAD).ok()?;
            slots.push(Slot {
                input,
                encoded,
                encoder: Compress::new(Compression::new(3), false),
            });
        }
        Some(Self(slots))
    }

    pub(super) fn compress(
        mut self,
        mut file: impl Read,
        length: u64,
        mut bytes: Vec<u8>,
    ) -> Result<(Model, String)> {
        let mut remaining = length as usize;
        let mut sha = Sha256::new();
        let mut crc = crc32fast::Hasher::new();
        while remaining > 0 {
            let count = remaining.div_ceil(BLOCK).min(self.0.len());
            let slots = &mut self.0[..count];
            for slot in slots.iter_mut() {
                slot.input.truncate(remaining.min(BLOCK));
                file.read_exact(&mut slot.input)?;
                sha.update(&slot.input);
                crc.update(&slot.input);
                remaining -= slot.input.len();
            }
            crate::pixel_bands::for_each_task(slots, count, |i, slot| {
                slot.encoded.clear();
                slot.encoder.reset();
                let (flush, expected) = if i + 1 == count && remaining == 0 {
                    (FlushCompress::Finish, Status::StreamEnd)
                } else {
                    (FlushCompress::Sync, Status::Ok)
                };
                let result = slot
                    .encoder
                    .compress_vec(&slot.input, &mut slot.encoded, flush);
                if result.ok() != Some(expected)
                    || slot.encoder.total_in() != slot.input.len() as u64
                    || slot.encoded.len() == slot.encoded.capacity()
                {
                    slot.encoded.clear();
                }
            });
            for slot in slots {
                if slot.encoded.is_empty() {
                    return Err("模型分段压缩未完成".into());
                }
                bytes.extend_from_slice(&slot.encoded);
            }
        }
        if file.read(&mut [0])? != 0 {
            return Err(CHANGED.into());
        }
        Ok((
            Model {
                bytes,
                size: length as u32,
                crc: crc.finalize(),
            },
            digest_hex(sha.finalize()),
        ))
    }
}

pub(super) struct Model {
    bytes: Vec<u8>,
    size: u32,
    crc: u32,
}
impl Model {
    pub(super) fn append(self, archive: &mut ZipWriter<impl Write + Seek>) -> Result<()> {
        // zip's raw-copy API accepts a ZipFile. Feed its streaming reader a
        // single local record, leaving offsets, ZIP64 and the directory to zip.
        // Fixed ASCII filename, DEFLATE, no extra fields, date 1980-01-01.
        let mut header = b"PK\x03\x04\x14\0\0\0\x08\0\0\0\x21\0".to_vec();
        header.extend(self.crc.to_le_bytes());
        header.extend(u32::try_from(self.bytes.len())?.to_le_bytes());
        header.extend(self.size.to_le_bytes());
        header.extend((MODEL.len() as u16).to_le_bytes());
        header.extend([0; 2]);
        header.extend(MODEL.as_bytes());
        let mut input = header.as_slice().chain(self.bytes.as_slice());
        let entry = zip::read::read_zipfile_from_stream(&mut input)?.ok_or("模型压缩记录无效")?;
        archive.raw_copy_file(entry)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;
    use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive};

    fn pool(workers: usize) -> Pool {
        Pool::reserve(16 * MIB, 32 * MIB, workers).unwrap()
    }

    #[test]
    fn bounded_model_blocks_do_not_hide_changes_or_empty_inputs() {
        assert!(Pool::reserve(MIB, 64 * MIB, 4).is_none());
        assert!(Pool::reserve(64 * MIB, 64 * MIB, 4).is_none());
        assert!(Pool::reserve(64 * MIB, 128 * MIB, 1).is_none());
        assert!(Pool::reserve(129 * MIB, 256 * MIB, 8).is_none());
        assert!(pool(2).compress(&b"abcd"[..], 3, Vec::new()).is_err());
        assert!(pool(2).compress(&b"abc"[..], 4, Vec::new()).is_err());
    }

    #[test]
    fn spans_form_one_interoperable_member_with_stable_crc_and_tail() {
        let mut data = vec![0; 4 * BLOCK + 3];
        let mut state = 57u32;
        for v in &mut data[..3 * BLOCK] {
            state = state.wrapping_mul(1664525).wrapping_add(1013904223);
            *v = (state >> 24) as u8;
        }
        for bytes in [&data[..2 * BLOCK], &data[..]] {
            let encode = |n| {
                let (model, hash) = pool(n)
                    .compress(bytes, bytes.len() as u64, Vec::new())
                    .unwrap();
                assert_eq!(hash, digest_hex(Sha256::digest(bytes)));
                let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
                model.append(&mut zip).unwrap();
                zip.start_file("after", SimpleFileOptions::default())
                    .unwrap();
                zip.write_all(b"tail").unwrap();
                zip.finish().unwrap().into_inner()
            };
            let raw = encode(2);
            assert!(raw == encode(3));
            let mut reader = ZipArchive::new(Cursor::new(raw)).unwrap();
            assert_eq!(reader.len(), 2);
            let mut decoded = Vec::new();
            {
                let mut member = reader.by_name(MODEL).unwrap();
                assert_eq!(member.size(), bytes.len() as u64);
                assert_eq!(member.compression(), CompressionMethod::Deflated);
                assert_eq!(member.crc32(), crc32fast::hash(bytes));
                member.read_to_end(&mut decoded).unwrap();
            }
            assert!(decoded == bytes);
            decoded.clear();
            reader
                .by_name("after")
                .unwrap()
                .read_to_end(&mut decoded)
                .unwrap();
            assert_eq!(decoded, b"tail");
        }
    }
}
