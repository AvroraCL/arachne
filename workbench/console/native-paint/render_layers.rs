// Merge the browser's two float attachments with the exact scene-linear
// beauty scanlines. Keep auxiliary planes float even for a half-float beauty.
use crate::{
    exr_scanlines::{custom_header, image_header},
    file_hash::HashWriter,
    render_exr_spaces::exr_space,
};
use std::{
    fs::{File, OpenOptions},
    io::{BufReader, BufWriter, Read, Write},
    path::Path,
};
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const INVALID: &str = "多层 EXR 数据与冻结画面不一致";
// Source layout: [normal XYZ, depth], [object, material, shadow, coverage].
// OpenEXR requires the physical channel order to be lexicographic.
const PLANES: [(&str, usize); 12] = [
    ("A", 8),
    ("B", 9),
    ("Coverage.Y", 7),
    ("Depth.Z", 3),
    ("G", 10),
    ("Material.ID", 5),
    ("Normal.X", 0),
    ("Normal.Y", 1),
    ("Normal.Z", 2),
    ("Object.ID", 4),
    ("R", 11),
    ("Shadow.Y", 6),
];
pub(crate) fn planes(coverage: bool) -> impl Iterator<Item = (&'static str, usize)> {
    PLANES.into_iter().filter(move |&(_, i)| i != 7 || coverage)
}
fn number(r: &mut impl Read) -> Result<u32> {
    let mut bytes = [0; 4];
    r.read_exact(&mut bytes)?;
    Ok(u32::from_le_bytes(bytes))
}
pub(crate) fn pack(
    beauty: &Path,
    passes: &Path,
    output: &Path,
    [width, height]: [u32; 2],
    bits: u8,
    space: &str,
) -> Result<String> {
    if width == 0 || height == 0 || !matches!(bits, 16 | 32) {
        return Err(INVALID.into());
    }
    let primaries = exr_space(space).ok_or(INVALID)?.primaries.map(|v| v as f32);
    let mut image = BufReader::new(File::open(beauty)?);
    let mut extra = BufReader::new(File::open(passes)?);
    let len = number(&mut extra)? as usize;
    if len > 16 * 1024 * 1024
        || extra.get_ref().metadata()?.len()
            != 4 + len as u64 + u64::from(width) * 32 * u64::from(height)
    {
        return Err(INVALID.into());
    }
    let mut labels = vec![0; len];
    extra.read_exact(&mut labels)?;
    let info: serde_json::Value = serde_json::from_slice(&labels)?;
    let coverage = info["coverage"] == true;
    let mut standard = [0; 1024];
    let base_len = image_header(
        &mut standard,
        width,
        height,
        bits == 16,
        &primaries,
        space.as_bytes(),
        0,
    )
    .used;
    let mut actual = vec![0; base_len];
    image.read_exact(&mut actual)?;
    if actual != standard[..base_len] {
        return Err(INVALID.into());
    }
    let color_bytes = width as usize * (bits as usize / 8);
    let size = u32::try_from(color_bytes * 4 + width as usize * (if coverage { 32 } else { 28 }))?;
    let stride = 8 + color_bytes as u64 * 4;
    let first = base_len as u64 + 8 * u64::from(height);
    let mut offset = [0; 8];
    for y in 0..height {
        image.read_exact(&mut offset)?;
        if u64::from_le_bytes(offset) != first + u64::from(y) * stride {
            return Err(INVALID.into());
        }
    }
    let mut channels = Vec::new();
    for (key, k) in planes(coverage) {
        channels.extend(key.as_bytes());
        channels.push(0);
        channels.extend(if k >= 8 && bits == 16 { 1u32 } else { 2u32 }.to_le_bytes());
        channels.extend([0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]);
    }
    channels.push(0);
    let mut header = vec![0; len + 2048];
    let used = custom_header(
        &mut header,
        width,
        height,
        &primaries,
        space.as_bytes(),
        0,
        &channels,
        Some(&labels),
    )
    .used;
    let mut out = HashWriter::new(BufWriter::new(
        OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(output)?,
    ));
    out.write_all(&header[..used])?;
    let start = used as u64 + 8 * u64::from(height);
    for y in 0..height {
        out.write_all(&(start + u64::from(y) * (8 + u64::from(size))).to_le_bytes())?;
    }
    let mut rgba = vec![0; color_bytes * 4];
    let mut aux = vec![0; width as usize * 32];
    let mut plane = vec![0; width as usize * 4];
    for row in 0..height {
        if number(&mut image)? != row || number(&mut image)? as usize != rgba.len() {
            return Err(INVALID.into());
        }
        image.read_exact(&mut rgba)?;
        extra.read_exact(&mut aux)?;
        out.write_all(&row.to_le_bytes())?;
        out.write_all(&size.to_le_bytes())?;
        for (_, k) in planes(coverage) {
            if k >= 8 {
                let start = (k - 8) * color_bytes;
                out.write_all(&rgba[start..start + color_bytes])?;
            } else {
                let component = (k % 4) * 4;
                for (pixel, dst) in aux[k / 4 * width as usize * 16..]
                    .chunks_exact(16)
                    .zip(plane.chunks_exact_mut(4))
                {
                    dst.copy_from_slice(&pixel[component..component + 4]);
                    let value = f32::from_le_bytes((*dst).try_into()?);
                    if !value.is_finite() || (k == 7 && !(0.0..=1.0).contains(&value)) {
                        return Err(INVALID.into());
                    }
                }
                out.write_all(&plane)?;
            }
        }
    }
    if image.read(&mut [0])? != 0 {
        return Err(INVALID.into());
    }
    Ok(out.finish()?)
}
