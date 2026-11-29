//! Read indexed color plus coverage as two raw samples. The underlying TIFF
//! decoder can already read the samples but rejects this palette layout.

use rusty_tiff::{tags::photometric, ByteOrder, Decoder, Tag, TiffError, TiffResult, Type};
use std::{
    fs::File,
    io::{self, BufReader, Read, Seek, SeekFrom},
    path::Path,
};

pub(crate) fn indices_view(
    path: &Path,
    decoder: &Decoder<impl Read + Seek>,
) -> TiffResult<impl Read + Seek> {
    let tag = Tag::PhotometricInterpretation;
    let ifd = decoder.current_ifd();
    let entry = ifd.entry(tag).ok_or(TiffError::TagNotFound(tag))?;
    if entry.field_type() != Some(Type::Short) || entry.count() != 1 {
        return Err(TiffError::Unsupported(
            "indexed alpha photometric tag".into(),
        ));
    }

    let endian = decoder.byte_order();
    let number = |bytes| match endian {
        ByteOrder::LittleEndian => u16::from_le_bytes(bytes),
        ByteOrder::BigEndian => u16::from_be_bytes(bytes),
    };
    let mut file = BufReader::new(File::open(path)?);
    file.seek(SeekFrom::Start(ifd.offset()))?;
    let (count, entry_size, value_offset) = if decoder.is_bigtiff() {
        let mut bytes = [0; 8];
        file.read_exact(&mut bytes)?;
        let count = match endian {
            ByteOrder::LittleEndian => u64::from_le_bytes(bytes),
            ByteOrder::BigEndian => u64::from_be_bytes(bytes),
        };
        (count, 20, 12)
    } else {
        let mut bytes = [0; 2];
        file.read_exact(&mut bytes)?;
        (u64::from(number(bytes)), 12, 8)
    };
    let start = file.stream_position()?;
    let mut offset = None;
    let mut row = [0; 20];
    for i in 0..count {
        file.read_exact(&mut row[..entry_size])?;
        if number([row[0], row[1]]) == tag.to_u16() {
            // The TIFF parser uses the last occurrence of a repeated tag.
            offset = Some(start + entry_size as u64 * i + value_offset);
        }
    }

    file.rewind()?;
    let value = photometric::BLACK_IS_ZERO;
    Ok(SampleView {
        file,
        offset: offset.ok_or(TiffError::TagNotFound(tag))?,
        bytes: match endian {
            ByteOrder::LittleEndian => value.to_le_bytes(),
            ByteOrder::BigEndian => value.to_be_bytes(),
        },
        position: 0,
    })
}

struct SampleView {
    file: BufReader<File>,
    offset: u64,
    bytes: [u8; 2],
    position: u64,
}

impl Read for SampleView {
    fn read(&mut self, output: &mut [u8]) -> io::Result<usize> {
        let start = self.position;
        let count = self.file.read(output)?;
        self.position += count as u64;
        for (index, byte) in self.bytes.into_iter().enumerate() {
            let offset = self.offset + index as u64;
            if (start..self.position).contains(&offset) {
                output[(offset - start) as usize] = byte;
            }
        }
        Ok(count)
    }
}

impl Seek for SampleView {
    fn seek(&mut self, from: SeekFrom) -> io::Result<u64> {
        self.position = self.file.seek(from)?;
        Ok(self.position)
    }
}
