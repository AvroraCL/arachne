//! Expose chunks from additional codecs to the TIFF decoder as uncompressed strips
//! or tiles. The TIFF decoder still handles layout and horizontal prediction.

use crate::tiff_legacy_gray::{read_next, read_thunder};
use crate::tiff_word_fax::read_word_fax;
use image_webp::WebPDecoder;
use lzma_rust2::XzReader;
use rusty_tiff::{
    tags::{photometric, predictor},
    ByteOrder, Decoder, DecodingResult, ImageInfo, Limits, SampleKind, Tag, TiffEncoder, TiffError,
    TiffResult, Value,
};
use ruzstd::decoding::StreamingDecoder;
use std::{
    fs::File,
    io::{self, BufReader, Cursor, Read, Seek, SeekFrom},
    path::Path,
};

#[derive(Clone, Copy)]
pub(crate) enum Codec {
    Next,
    WordFax,
    ThunderScan,
    Lzma,
    Zstd,
    Webp,
}

impl Codec {
    pub(crate) fn for_tag(tag: u16) -> Option<Self> {
        match tag {
            32766 => Some(Self::Next),
            32771 => Some(Self::WordFax),
            32809 => Some(Self::ThunderScan),
            34925 => Some(Self::Lzma),
            50000 => Some(Self::Zstd),
            50001 => Some(Self::Webp),
            _ => None,
        }
    }
}

pub(crate) fn uncompressed_view(
    path: &Path,
    decoder: &mut Decoder<impl Read + Seek>,
    info: &ImageInfo,
    limits: &Limits,
    codec: Codec,
) -> TiffResult<impl Read + Seek> {
    let source = File::open(path)?;
    let file_size = source.metadata()?.len();
    uncompressed_source(source, file_size, decoder, info, limits, codec)
}

pub(crate) fn uncompressed_source<R: Read + Seek>(
    source: R,
    file_size: u64,
    decoder: &mut Decoder<impl Read + Seek>,
    info: &ImageInfo,
    limits: &Limits,
    codec: Codec,
) -> TiffResult<impl Read + Seek> {
    if let Some(bits) = match codec {
        Codec::Next => Some(2),
        Codec::WordFax => Some(1),
        Codec::ThunderScan => Some(4),
        _ => None,
    } {
        if info.bits_per_sample != bits
            || info.sample_kind != SampleKind::Uint
            || info.samples_per_pixel != 1
            || info.predictor != predictor::NONE
        {
            return Err(TiffError::Unsupported(
                "legacy grayscale TIFF sample layout".into(),
            ));
        }
    }
    if matches!(codec, Codec::Webp)
        && (info.planar
            || info.bits_per_sample != 8
            || info.sample_kind != SampleKind::Uint
            || info.photometric != photometric::RGB
            || !matches!(info.samples_per_pixel, 3 | 4)
            || info.predictor != predictor::NONE)
    {
        return Err(TiffError::Unsupported("WebP TIFF sample layout".into()));
    }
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
            .ok_or_else(|| TiffError::Limits("TIFF chunk exceeds the decode budget".into()))?;
        if offset > file_size || size == 0 || size > file_size - offset {
            return Err(TiffError::Format("incomplete TIFF chunk".into()));
        }
        if size > limits.intermediate_buffer_size as u64 {
            return Err(TiffError::Limits(
                "TIFF chunk exceeds the decode budget".into(),
            ));
        }
        chunks.push(Chunk {
            offset,
            size,
            start: decoded_size,
            decoded,
            rows: chunk_rows,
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
        compressed: Vec::new(),
        limit: limits.intermediate_buffer_size,
        codec,
        width,
        samples,
        reverse_bits,
        swap_words,
    })
}

pub(crate) fn directory(tags: &[(Tag, Value)]) -> TiffResult<Vec<u8>> {
    let mut encoder = TiffEncoder::new_big(Cursor::new(Vec::new()))?;
    let ifd = encoder.write_directory(tags)?;
    let mut bytes = encoder.into_inner().into_inner();
    // write_directory emits a detached IFD. Make it the synthetic first IFD.
    bytes[8..16].copy_from_slice(&ifd.to_le_bytes());
    Ok(bytes)
}

/// Treat a packed layout as one-channel byte rows, retaining the original
/// source ranges, compression and fill order in the synthetic strips.
pub(crate) struct PackedRows {
    pub stride: u32,
    pub rows: u32,
    pub rows_per_chunk: u32,
    pub tiled: bool,
    pub compression: u16,
    pub fill_order: u16,
}

impl PackedRows {
    pub(crate) fn read(
        &self,
        path: &Path,
        decoder: &mut Decoder<impl Read + Seek>,
        limits: &Limits,
    ) -> TiffResult<Vec<u8>> {
        let bytes = (self.stride as usize)
            .checked_mul(self.rows as usize)
            .filter(|&bytes| bytes <= limits.decoding_buffer_size)
            .ok_or_else(|| TiffError::Limits("packed TIFF exceeds the decode budget".into()))?;
        let (offset_tag, count_tag) = if self.tiled {
            (Tag::TileOffsets, Tag::TileByteCounts)
        } else {
            (Tag::StripOffsets, Tag::StripByteCounts)
        };
        let offsets = decoder.get_tag_u64_vec(offset_tag)?;
        let counts = decoder.get_tag_u64_vec(count_tag)?;
        let chunks = self.rows.div_ceil(self.rows_per_chunk) as usize;
        if offsets.len() != chunks || counts.len() != chunks {
            return Err(TiffError::Format(
                "incorrect packed TIFF chunk count".into(),
            ));
        }
        let mut tags = [
            (Tag::ImageWidth, Value::Long(vec![self.stride])),
            (Tag::ImageLength, Value::Long(vec![self.rows])),
            (Tag::RowsPerStrip, Value::Long(vec![self.rows_per_chunk])),
            (Tag::BitsPerSample, Value::Short(vec![8])),
            (Tag::Compression, Value::Short(vec![self.compression])),
            (
                Tag::PhotometricInterpretation,
                Value::Short(vec![photometric::BLACK_IS_ZERO]),
            ),
            (Tag::FillOrder, Value::Short(vec![self.fill_order])),
            (Tag::SamplesPerPixel, Value::Short(vec![1])),
            (Tag::StripByteCounts, Value::Long8(counts)),
            (Tag::StripOffsets, Value::Long8(offsets)),
        ];
        let header_size = directory(&tags)?.len() as u64;
        let Some((_, Value::Long8(offsets))) = tags.last_mut() else {
            unreachable!()
        };
        for offset in offsets {
            *offset = offset
                .checked_add(header_size)
                .ok_or_else(|| TiffError::Format("invalid packed TIFF offset".into()))?;
        }
        let header = directory(&tags)?;
        let open = || PackedView::open(path, &header);
        let mut packed = Decoder::new(open()?)?.with_limits(limits.clone());
        let data = if let Some(codec) = Codec::for_tag(self.compression) {
            let layout = packed.info()?;
            let source = open()?;
            let length = source.length;
            let plain = uncompressed_source(source, length, &mut packed, &layout, limits, codec)?;
            Decoder::new(plain)?
                .with_limits(limits.clone())
                .read_image_raw()?
        } else {
            packed.read_image_raw()?
        };
        match data {
            DecodingResult::U8(packed) if packed.len() == bytes => Ok(packed),
            _ => Err(TiffError::Format("incomplete packed TIFF samples".into())),
        }
    }
}

struct PackedView<'a> {
    file: BufReader<File>,
    header: &'a [u8],
    length: u64,
    position: u64,
}

impl<'a> PackedView<'a> {
    fn open(path: &Path, header: &'a [u8]) -> io::Result<Self> {
        let file = File::open(path)?;
        Ok(Self {
            length: file.metadata()?.len() + header.len() as u64,
            file: BufReader::new(file),
            header,
            position: 0,
        })
    }
}

impl Read for PackedView<'_> {
    fn read(&mut self, output: &mut [u8]) -> io::Result<usize> {
        let header = self.header.len() as u64;
        let bytes = if self.position < header {
            (&self.header[self.position as usize..]).read(output)?
        } else {
            self.file.read(output)?
        };
        self.position += bytes as u64;
        Ok(bytes)
    }
}

impl Seek for PackedView<'_> {
    fn seek(&mut self, from: SeekFrom) -> io::Result<u64> {
        let position = match from {
            SeekFrom::Start(offset) => Some(offset),
            SeekFrom::Current(delta) => self.position.checked_add_signed(delta),
            SeekFrom::End(delta) => self.length.checked_add_signed(delta),
        }
        .ok_or(io::ErrorKind::InvalidInput)?;
        self.file.seek(SeekFrom::Start(
            position.saturating_sub(self.header.len() as u64),
        ))?;
        self.position = position;
        Ok(position)
    }
}

struct Chunk {
    offset: u64,
    size: u64,
    start: u64,
    decoded: u64,
    rows: u32,
}

struct UncompressedView<R> {
    source: BufReader<R>,
    header: Vec<u8>,
    chunks: Vec<Chunk>,
    len: u64,
    position: u64,
    current: Option<usize>,
    decoded: Vec<u8>,
    compressed: Vec<u8>,
    limit: usize,
    codec: Codec,
    width: u32,
    samples: usize,
    reverse_bits: bool,
    swap_words: bool,
}

impl<R: Read + Seek> UncompressedView<R> {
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
        let mut source = ReadFn(read);
        self.decoded.resize(chunk.decoded as usize, 0);
        match self.codec {
            Codec::Next => read_next(&mut source, &mut self.decoded, self.width as usize)?,
            Codec::WordFax => {
                self.compressed.resize(chunk.size as usize, 0);
                source.read_exact(&mut self.compressed)?;
                read_word_fax(&self.compressed, &mut self.decoded, self.width as usize)?;
            }
            Codec::ThunderScan => {
                read_thunder(&mut source, &mut self.decoded, self.width as usize)?
            }
            Codec::Lzma => {
                let mut input = XzReader::new_mem_limit(source, false, (self.limit / 1024) as u32);
                read_chunk(&mut input, &mut self.decoded)?;
            }
            Codec::Zstd => {
                let mut input =
                    StreamingDecoder::new_with_max_window_size(source, self.limit as u64)
                        .map_err(invalid_data)?;
                read_chunk(&mut input, &mut self.decoded)?;
                let frame = &input.decoder;
                let declared = frame.content_size();
                if declared != 0 && declared != chunk.decoded {
                    return Err(invalid_data("incorrect Zstandard TIFF frame size"));
                }
                if let Some(checksum) = frame.get_checksum_from_data() {
                    if Some(checksum) != frame.get_calculated_checksum() {
                        return Err(invalid_data("incorrect Zstandard TIFF checksum"));
                    }
                }
            }
            Codec::Webp => {
                self.compressed.resize(chunk.size as usize, 0);
                source.read_exact(&mut self.compressed)?;
                read_webp(
                    &self.compressed,
                    &mut self.decoded,
                    (self.width, chunk.rows),
                    self.samples,
                    self.limit,
                )?;
            }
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

fn invalid_data(error: impl Into<Box<dyn std::error::Error + Send + Sync>>) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, error)
}

fn read_chunk(input: &mut impl Read, output: &mut [u8]) -> io::Result<()> {
    input.read_exact(output)?;
    // Consume the footer and reject any decompressed bytes past the TIFF chunk.
    if input.read(&mut [0])? != 0 {
        return Err(invalid_data("oversized TIFF chunk"));
    }
    Ok(())
}

fn read_webp(
    source: &[u8],
    output: &mut [u8],
    size: (u32, u32),
    samples: usize,
    limit: usize,
) -> io::Result<()> {
    let mut decoder = WebPDecoder::new(Cursor::new(source)).map_err(invalid_data)?;
    decoder.set_memory_limit(limit);
    if decoder.dimensions() != size
        || decoder.is_animated()
        || (samples == 3 && decoder.has_alpha())
    {
        return Err(invalid_data(
            "WebP block does not match the TIFF chunk layout",
        ));
    }
    if samples == 4 && !decoder.has_alpha() {
        // An RGBA TIFF can store fully opaque chunks as RGB WebP bitstreams.
        let pixels = output.len() / 4;
        decoder
            .read_image(&mut output[..pixels * 3])
            .map_err(invalid_data)?;
        for i in (0..pixels).rev() {
            output.copy_within(i * 3..i * 3 + 3, i * 4);
            output[i * 4 + 3] = 255;
        }
    } else {
        decoder.read_image(output).map_err(invalid_data)?;
    }
    Ok(())
}

impl<R: Read + Seek> Read for UncompressedView<R> {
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

impl<R> Seek for UncompressedView<R> {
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
