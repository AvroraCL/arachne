//! Decode untrusted output completely, then encode only the requested frame's pixels.
use super::Result;
use std::{
    ffi::OsStr,
    fs::{self, File},
    io::BufReader,
    path::Path,
};

pub fn publish(input: &Path, output: &Path, width: &OsStr, height: &OsStr) -> Result<()> {
    let size = (
        width.to_string_lossy().parse::<u32>()?,
        height.to_string_lossy().parse::<u32>()?,
    );
    let meta = fs::symlink_metadata(input)?;
    if !meta.is_file() || meta.len() > 80 * 1024 * 1024 || size.0 > 4096 || size.1 > 4096 {
        return Err("外部渲染图像无效或超过限制".into());
    }
    let mut reader = png::Decoder::new(BufReader::new(File::open(input)?)).read_info()?;
    let info = reader.info();
    if (info.width, info.height) != size
        || info.animation_control.is_some()
        || info.bit_depth != png::BitDepth::Eight
        || !matches!(info.color_type, png::ColorType::Rgb | png::ColorType::Rgba)
    {
        return Err("请返回与请求尺寸一致的 RGB 或 RGBA 8 位 PNG".into());
    }
    let mut pixels = vec![0; reader.output_buffer_size().ok_or("图像过大")?];
    let frame = reader.next_frame(&mut pixels)?;
    reader.finish()?;
    let mut encoder = png::Encoder::new(File::create_new(output)?, size.0, size.1);
    encoder.set_color(frame.color_type);
    encoder.set_depth(png::BitDepth::Eight);
    let mut writer = encoder.write_header()?;
    writer.write_image_data(&pixels[..frame.buffer_size()])?;
    writer.finish()?;
    Ok(())
}
