//! Decode subsampled chunky YCbCr. Each data unit stores all its luma
//! samples in row order, followed by one pair of shared chroma samples.

use crate::tiff_chunks;
use rusty_tiff::{
    tags::{photometric, predictor},
    Decoder, DecodingResult, ImageInfo, Limits, Tag, TiffError, TiffResult, Value,
};
use std::{
    fs::File,
    io::{self, BufReader, Read, Seek, SeekFrom},
    path::Path,
};

pub(crate) fn read(
    path: &Path,
    decoder: &mut Decoder<impl Read + Seek>,
    info: &ImageInfo,
    limits: &Limits,
    [horizontal, vertical]: [u16; 2],
) -> TiffResult<Vec<u8>> {
    if info.planar || info.predictor != predictor::NONE {
        return Err(TiffError::Unsupported(
            "planar or predicted subsampled TIFF YCbCr".into(),
        ));
    }
    let (width, height) = (info.width as usize, info.height as usize);
    let (chunk_width, chunk_height) = info.chunk_dimensions;
    let (chunk_width, chunk_height) = (chunk_width as usize, chunk_height as usize);
    let chunk_height = if info.tiled {
        chunk_height
    } else {
        chunk_height.min(height)
    };
    let (horizontal, vertical) = (usize::from(horizontal), usize::from(vertical));
    let lumas = horizontal * vertical;
    let unit = lumas + 2;
    let (across, down) = (width.div_ceil(chunk_width), height.div_ceil(chunk_height));
    let across_units = chunk_width.div_ceil(horizontal);
    let stride = across_units * unit;
    let rows = chunk_height.div_ceil(vertical);
    let last_rows = if info.tiled {
        rows
    } else {
        (height - (down - 1) * chunk_height).div_ceil(vertical)
    };
    let count = across * down;
    let packed_rows = (count - 1) * rows + last_rows;
    let packed_size = stride
        .checked_mul(packed_rows)
        .filter(|&size| size <= limits.decoding_buffer_size)
        .ok_or_else(|| TiffError::Limits("subsampled TIFF exceeds the decode budget".into()))?;
    let (offset_tag, count_tag) = if info.tiled {
        (Tag::TileOffsets, Tag::TileByteCounts)
    } else {
        (Tag::StripOffsets, Tag::StripByteCounts)
    };
    let offsets = decoder.get_tag_u64_vec(offset_tag)?;
    let counts = decoder.get_tag_u64_vec(count_tag)?;
    if offsets.len() != count || counts.len() != count {
        return Err(TiffError::Format(
            "incorrect subsampled TIFF chunk count".into(),
        ));
    }

    // Present packed bytes as ordinary grayscale strips. The TIFF decoder
    // handles the original compression, byte counts and bit order.
    let mut tags = [
        (Tag::ImageWidth, Value::Long(vec![stride as u32])),
        (Tag::ImageLength, Value::Long(vec![packed_rows as u32])),
        (Tag::RowsPerStrip, Value::Long(vec![rows as u32])),
        (Tag::BitsPerSample, Value::Short(vec![8])),
        (Tag::Compression, Value::Short(vec![info.compression])),
        (
            Tag::PhotometricInterpretation,
            Value::Short(vec![photometric::BLACK_IS_ZERO]),
        ),
        (Tag::FillOrder, Value::Short(vec![info.fill_order])),
        (Tag::SamplesPerPixel, Value::Short(vec![1])),
        (Tag::StripByteCounts, Value::Long8(counts)),
        (Tag::StripOffsets, Value::Long8(offsets)),
    ];
    let header_size = tiff_chunks::directory(&tags)?.len() as u64;
    let (_, Value::Long8(offsets)) = tags.last_mut().unwrap() else {
        unreachable!()
    };
    for offset in offsets {
        *offset = offset
            .checked_add(header_size)
            .ok_or_else(|| TiffError::Format("invalid subsampled TIFF offset".into()))?;
    }
    let header = tiff_chunks::directory(&tags)?;
    let open = || PackedView::open(path, &header);
    let mut packed = Decoder::new(open()?)?.with_limits(limits.clone());
    let decoded = if let Some(codec) = tiff_chunks::Codec::for_tag(info.compression) {
        let layout = packed.info()?;
        let source = open()?;
        let length = source.length;
        let plain =
            tiff_chunks::uncompressed_source(source, length, &mut packed, &layout, limits, codec)?;
        Decoder::new(plain)?
            .with_limits(limits.clone())
            .read_image_raw()?
    } else {
        packed.read_image_raw()?
    };
    let DecodingResult::U8(packed) = decoded else {
        return Err(TiffError::Format(
            "incorrect subsampled TIFF samples".into(),
        ));
    };
    if packed.len() != packed_size {
        return Err(TiffError::Format(
            "incomplete subsampled TIFF samples".into(),
        ));
    }
    let mut full = vec![0; width * height * 3];
    for (index, chunk) in packed.chunks(stride * rows).enumerate() {
        let x0 = (index % across) * chunk_width;
        let y0 = (index / across) * chunk_height;
        let visible_width = chunk_width.min(width - x0);
        let visible_height = chunk_height.min(height - y0);
        for y in 0..visible_height {
            let row = (y0 + y) * width + x0;
            let units = &chunk[(y / vertical) * stride..];
            for (x, rgb) in full[row * 3..(row + visible_width) * 3]
                .chunks_exact_mut(3)
                .enumerate()
            {
                let block = &units[(x / horizontal) * unit..];
                let luma = (y % vertical) * horizontal + x % horizontal;
                rgb.copy_from_slice(&[block[luma], block[lumas], block[lumas + 1]]);
            }
        }
    }
    Ok(full)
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
