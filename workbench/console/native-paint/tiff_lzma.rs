//! Expose the decoded XZ chunks to the TIFF decoder as uncompressed strips
//! or tiles. The TIFF decoder still handles layout and horizontal prediction.

use lzma_rust2::XzReader;
use rusty_tiff::{
    ByteOrder, Decoder, ImageInfo, Limits, Tag, TiffEncoder, TiffError, TiffResult, Value,
};
use std::{
    fs::File,
    io::{self, BufReader, Cursor, Read, Seek, SeekFrom},
    path::Path,
};

pub(crate) const COMPRESSION: u16 = 34925;

pub(crate) fn uncompressed_view(
    path: &Path,
    decoder: &mut Decoder<BufReader<File>>,
    info: &ImageInfo,
    limits: &Limits,
) -> TiffResult<impl Read + Seek> {
    let source = File::open(path)?;
    let file_size = source.metadata()?.len();
    let reverse_bits = info.fill_order == 2;
    let swap_words = info.bits_per_sample == 16 && decoder.byte_order() == ByteOrder::BigEndian;
    let (offset_tag, count_tag) = if info.tiled {
        (Tag::TileOffsets, Tag::TileByteCounts)
    } else {
        (Tag::StripOffsets, Tag::StripByteCounts)
    };
    let offsets = decoder.get_tag_u64_vec(offset_tag)?;
    let sizes = decoder.get_tag_u64_vec(count_tag)?;
    let (width, rows) = info.chunk_dimensions;
    let samples = usize::from(info.samples_per_pixel);
    let samples_per_chunk = if info.planar { 1 } else { samples };
    let row_size = |width| {
        (width as u64 * samples_per_chunk as u64 * u64::from(info.bits_per_sample)).div_ceil(8)
    };
    let across = u64::from(info.width.div_ceil(width));
    let down = u64::from(info.height.div_ceil(rows));
    let per_plane = across * down;
    let count = (per_plane * if info.planar { samples as u64 } else { 1 }) as usize;

    let mut decoded_size = 0;
    let mut chunks = Vec::with_capacity(count);
    for (index, (offset, size)) in offsets.into_iter().zip(sizes).take(count).enumerate() {
        let chunk_rows = if info.tiled {
            rows
        } else {
            let row = (index as u64 % per_plane) as u32 * rows;
            rows.min(info.height - row)
        };
        let decoded = row_size(width)
            .checked_mul(u64::from(chunk_rows))
            .filter(|&n| n <= limits.intermediate_buffer_size as u64)
            .ok_or_else(|| TiffError::Limits("LZMA TIFF chunk exceeds the decode budget".into()))?;
        if offset > file_size || size == 0 || size > file_size - offset {
            return Err(TiffError::Format("incomplete LZMA TIFF chunk".into()));
        }
        if size > limits.intermediate_buffer_size as u64 {
            return Err(TiffError::Limits(
                "LZMA TIFF chunk exceeds the decode budget".into(),
            ));
        }
        chunks.push(Chunk {
            offset,
            size,
            start: decoded_size,
            decoded,
        });
        decoded_size += decoded;
    }

    // Width and layout have already been parsed. The photo importer reads
    // orientation, ICC and other color metadata from the original directory.
    let mut tags = Vec::new();
    for tag in [
        Tag::ImageWidth,
        Tag::ImageLength,
        Tag::BitsPerSample,
        Tag::SamplesPerPixel,
        Tag::PhotometricInterpretation,
        Tag::PlanarConfiguration,
        Tag::Predictor,
        Tag::SampleFormat,
        Tag::TileWidth,
        Tag::TileLength,
        Tag::RowsPerStrip,
        Tag::ColorMap,
        Tag::ExtraSamples,
        Tag::YCbCrSubSampling,
    ] {
        if let Some(value) = decoder.find_tag(tag)? {
            tags.push((tag, value));
        }
    }
    tags.push((
        count_tag,
        Value::Long8(chunks.iter().map(|chunk| chunk.decoded).collect()),
    ));
    tags.push((
        offset_tag,
        Value::Long8(chunks.iter().map(|chunk| chunk.start).collect()),
    ));
    let directory_size = directory(&tags)?.len() as u64;
    // BigTIFF stores the same number of Long8 values on either pass, so the
    // directory size stays fixed when the offsets become absolute.
    let (_, Value::Long8(offsets)) = tags.last_mut().unwrap() else {
        unreachable!()
    };
    for offset in offsets {
        *offset += directory_size;
    }
    let header = directory(&tags)?;
    Ok(UncompressedView {
        source: BufReader::new(source),
        header,
        chunks,
        len: directory_size + decoded_size,
        position: 0,
        current: None,
        decoded: Vec::new(),
        memory_kib: (limits.intermediate_buffer_size / 1024) as u32,
        reverse_bits,
        swap_words,
    })
}

fn directory(tags: &[(Tag, Value)]) -> TiffResult<Vec<u8>> {
    let mut encoder = TiffEncoder::new_big(Cursor::new(Vec::new()))?;
    let ifd = encoder.write_directory(tags)?;
    let mut bytes = encoder.into_inner().into_inner();
    // write_directory emits a detached IFD. Make it the synthetic first IFD.
    bytes[8..16].copy_from_slice(&ifd.to_le_bytes());
    Ok(bytes)
}

struct Chunk {
    offset: u64,
    size: u64,
    start: u64,
    decoded: u64,
}

struct UncompressedView {
    source: BufReader<File>,
    header: Vec<u8>,
    chunks: Vec<Chunk>,
    len: u64,
    position: u64,
    current: Option<usize>,
    decoded: Vec<u8>,
    memory_kib: u32,
    reverse_bits: bool,
    swap_words: bool,
}

impl UncompressedView {
    fn load_chunk(&mut self, index: usize) -> io::Result<()> {
        if self.current == Some(index) {
            return Ok(());
        }
        let chunk = &self.chunks[index];
        self.current = None;
        self.source.seek(SeekFrom::Start(chunk.offset))?;
        let mut source = (&mut self.source).take(chunk.size);
        let read = |buf: &mut [u8]| {
            let count = source.read(buf)?;
            if self.reverse_bits {
                for byte in &mut buf[..count] {
                    *byte = byte.reverse_bits();
                }
            }
            Ok(count)
        };
        let mut input = XzReader::new_mem_limit(ReadFn(read), false, self.memory_kib);
        self.decoded.resize(chunk.decoded as usize, 0);
        input.read_exact(&mut self.decoded)?;
        // Reading up to the end also verifies the block check and stream footer.
        if input.read(&mut [0])? != 0 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "oversized LZMA TIFF chunk",
            ));
        }
        if self.swap_words {
            for word in self.decoded.chunks_exact_mut(2) {
                word.swap(0, 1);
            }
        }
        self.current = Some(index);
        Ok(())
    }
}

impl Read for UncompressedView {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if buf.is_empty() || self.position >= self.len {
            return Ok(0);
        }
        let header_size = self.header.len() as u64;
        let count = if self.position < header_size {
            (&self.header[self.position as usize..]).read(buf)?
        } else {
            let pos = self.position - header_size;
            let index = self.chunks.partition_point(|chunk| chunk.start <= pos) - 1;
            self.load_chunk(index)?;
            (&self.decoded[(pos - self.chunks[index].start) as usize..]).read(buf)?
        };
        self.position += count as u64;
        Ok(count)
    }
}

impl Seek for UncompressedView {
    fn seek(&mut self, from: SeekFrom) -> io::Result<u64> {
        self.position = match from {
            SeekFrom::Start(offset) => Some(offset),
            SeekFrom::Current(delta) => self.position.checked_add_signed(delta),
            SeekFrom::End(delta) => self.len.checked_add_signed(delta),
        }
        .ok_or(io::ErrorKind::InvalidInput)?;
        Ok(self.position)
    }
}

struct ReadFn<F>(F);

impl<F: FnMut(&mut [u8]) -> io::Result<usize>> Read for ReadFn<F> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        (self.0)(buf)
    }
}
