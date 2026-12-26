//! Binary painting imports are bounded by the actual image. Base64, clipboard,
//! brush, SVG and ICC uploads retain their own, smaller admission limits.
use super::*;
use std::io::Cursor;

pub(crate) const INVALID: &str = "请选择完整的 PNG，宽高不能超过 8192 像素";
const TOO_LARGE: &str = "PNG 超过当前尺寸、通道和位深的文件容量";

fn budget(header: &[u8; 33]) -> Result<u64> {
    let mut decoder = png::Decoder::new(Cursor::new(header));
    let info = decoder.read_header_info().map_err(|_| INVALID)?;
    require(
        (1..=8192).contains(&info.width) && (1..=8192).contains(&info.height),
        INVALID,
    )?;
    // One filter byte per row plus room for the same ancillary chunks and
    // DEFLATE overhead as our own 8K exports. Never reject a former valid size.
    Ok(
        (info.raw_row_length() as u64 * u64::from(info.height) + 16 * 1024 * 1024)
            .clamp(PNG_UPLOAD_LIMIT, ASSET_LIMIT),
    )
}

pub fn check_size(mut input: impl Read, length: u64) -> Result<()> {
    let mut header = [0; 33];
    input.read_exact(&mut header).map_err(|_| INVALID)?;
    require(length <= budget(&header)?, TOO_LARGE)
}

pub(crate) fn spool(mut input: impl Read, path: &Path, opening: bool) -> Result<()> {
    let mut header = [0; 33];
    input.read_exact(&mut header).map_err(|_| INVALID)?;
    let limit = budget(&header)?;
    spool_upload(
        header.as_slice().chain(input),
        path,
        limit,
        INVALID,
        TOO_LARGE,
    )?;
    // Open Image already decodes the stream. For large detached assets check
    // DEFLATE data too, before publishing anything into the project.
    if !opening && fs::metadata(path)?.len() > PNG_UPLOAD_LIMIT {
        let mut decoder = png::Decoder::new(BufReader::new(File::open(path)?));
        decoder.set_ignore_text_chunk(true);
        let mut reader = decoder.read_info().map_err(|_| INVALID)?;
        require(reader.info().animation_control.is_none(), "请使用单帧 PNG")?;
        while reader.next_row().map_err(|_| INVALID)?.is_some() {}
        reader.finish().map_err(|_| INVALID)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn header(w: u32, h: u32, depth: png::BitDepth, color: png::ColorType) -> [u8; 33] {
        let mut bytes = Vec::new();
        let mut image = png::Encoder::new(&mut bytes, w, h);
        image.set_color(color);
        image.set_depth(depth);
        drop(image.write_header().unwrap());
        bytes[..33].try_into().unwrap()
    }

    #[test]
    fn raw_depth_and_extent_bound_binary_png_uploads() {
        use png::{
            BitDepth::{Eight, Sixteen},
            ColorType::{Grayscale, Rgba},
        };
        let limit = |w, h, depth, color| budget(&header(w, h, depth, color)).unwrap();
        assert_eq!(limit(8192, 8192, Sixteen, Rgba), ASSET_LIMIT);
        assert_eq!(limit(23, 45, Sixteen, Rgba), PNG_UPLOAD_LIMIT);
        assert!(limit(8192, 8192, Eight, Rgba) < ASSET_LIMIT);
        assert!(limit(8192, 8192, Eight, Grayscale) < 128 * 1024 * 1024);
        assert!(budget(&header(8193, 1, Sixteen, Rgba)).is_err());
        assert!(check_size(&header(8, 8, Eight, Grayscale)[..], PNG_UPLOAD_LIMIT + 1).is_err());
    }
}
