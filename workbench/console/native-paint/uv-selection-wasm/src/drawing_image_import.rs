use serde::Serialize;

const INVALID_SIZE: &str = "无法读取图片格式或尺寸";

pub(super) fn supported_size(width: u32, height: u32) -> bool {
    (1..=8192).contains(&width) && (1..=8192).contains(&height)
}

#[derive(Serialize)]
pub(super) struct ImageHeader {
    format: &'static str,
    size: Option<[u32; 2]>,
}

fn jpeg_size(bytes: &[u8], file_length: usize) -> Result<Option<[u32; 2]>, &'static str> {
    let mut offset = 2;
    loop {
        if offset >= bytes.len() {
            return if bytes.len() < file_length {
                Ok(None)
            } else {
                Err(INVALID_SIZE)
            };
        }
        if bytes[offset] != 0xff {
            return Err(INVALID_SIZE);
        }
        while bytes.get(offset) == Some(&0xff) {
            offset += 1;
        }
        let marker = match bytes.get(offset) {
            Some(&marker) => marker,
            None if bytes.len() < file_length => return Ok(None),
            None => return Err(INVALID_SIZE),
        };
        offset += 1;
        if matches!(marker, 0xda | 0xd9) {
            return Err(INVALID_SIZE);
        }
        if matches!(marker, 1 | 0xd0..=0xd7) {
            continue;
        }
        let Some(length) = bytes.get(offset..offset + 2) else {
            return if offset + 2 <= file_length {
                Ok(None)
            } else {
                Err(INVALID_SIZE)
            };
        };
        let length = u16::from_be_bytes(length.try_into().unwrap()) as usize;
        if length < 2 || offset + length > file_length {
            return Err(INVALID_SIZE);
        }
        if matches!(marker, 0xc0..=0xcf) && !matches!(marker, 0xc4 | 0xc8 | 0xcc) && length >= 7 {
            let Some(dimensions) = bytes.get(offset + 3..offset + 7) else {
                return Ok(None);
            };
            let height = u16::from_be_bytes([dimensions[0], dimensions[1]]);
            let width = u16::from_be_bytes([dimensions[2], dimensions[3]]);
            return Ok(Some([width.into(), height.into()]));
        }
        offset += length;
    }
}

fn webp_size(bytes: &[u8]) -> Result<[u32; 2], &'static str> {
    let le24 = |offset: usize| {
        u32::from_le_bytes([bytes[offset], bytes[offset + 1], bytes[offset + 2], 0])
    };
    match bytes.get(12..16) {
        Some(b"VP8X") if bytes.len() >= 30 => {
            if bytes[20] & 2 != 0 {
                return Err("请先将动态 WebP 导出为单帧");
            }
            Ok([le24(24) + 1, le24(27) + 1])
        }
        Some(b"VP8L") if bytes.len() >= 25 && bytes[20] == 0x2f => {
            let bits = u32::from_le_bytes(bytes[21..25].try_into().unwrap());
            Ok([(bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1])
        }
        Some(b"VP8 ") if bytes.len() >= 30 && bytes[23..26] == [0x9d, 1, 0x2a] => {
            let width = u16::from_le_bytes([bytes[26], bytes[27]]);
            let height = u16::from_le_bytes([bytes[28], bytes[29]]);
            Ok([(width & 0x3fff).into(), (height & 0x3fff).into()])
        }
        _ => Err(INVALID_SIZE),
    }
}

pub(super) fn inspect(
    bytes: &[u8],
    file_length: usize,
    preserve_profile: bool,
) -> Result<ImageHeader, &'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        let size = super::clipboard::png_size(bytes)?;
        return Ok(ImageHeader {
            format: "png",
            size: Some(size),
        });
    }
    let format = if bytes.starts_with(b"\xff\xd8\xff") {
        "jpeg"
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        "webp"
    } else if bytes.starts_with(b"II\x2a\0") || bytes.starts_with(b"MM\0\x2a") {
        "tiff"
    } else {
        return Err(if preserve_profile {
            "无法读取图片格式"
        } else {
            INVALID_SIZE
        });
    };
    let size = if preserve_profile {
        None
    } else {
        match format {
            "jpeg" => jpeg_size(bytes, file_length)?,
            "webp" => Some(webp_size(bytes)?),
            _ => return Err(INVALID_SIZE),
        }
    };
    if size.is_some_and(|[width, height]| !supported_size(width, height)) {
        return Err("图片宽高不能超过 8192 像素");
    }
    Ok(ImageHeader { format, size })
}
