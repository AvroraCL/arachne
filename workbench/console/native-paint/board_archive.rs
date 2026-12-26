//! The CLI and the workbench both store PNG samples as-is. Only the central
//! directory and a bounded copy buffer need to remain resident.
use std::fs::File;
use std::io::{self, BufRead, BufWriter, Read, Seek, Write};
use std::path::Path;
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

pub fn start_png<W: Write + Seek>(zip: &mut ZipWriter<W>, name: &str) -> Result<()> {
    if !name.ends_with(".png")
        || name.len() > 255
        || name.contains(['/', '\\', ':', '\0'])
        || name.chars().any(|c| c.is_ascii_control())
    {
        return Err("无效图片名称".into());
    }
    zip.start_file(
        name,
        SimpleFileOptions::default().compression_method(CompressionMethod::Stored),
    )?;
    Ok(())
}

// A short JSON line [safe filename, byte count] precedes each PNG on stdin.
// The child never resolves user-supplied paths. EOF alone is not a commit.
fn write_boards(mut reader: impl BufRead, out: impl Write + Seek, count: usize) -> Result<()> {
    if count == 0 {
        return Err("请选择要导出的画板或复合".into());
    }
    let mut zip = ZipWriter::new(out);
    let mut header = String::new();
    for _ in 0..count {
        header.clear();
        reader.by_ref().take(2048).read_line(&mut header)?;
        if !header.ends_with('\n') {
            return Err("画板清单不完整".into());
        }
        let (name, size): (String, u64) = serde_json::from_str(&header)?;
        start_png(&mut zip, &name)?;
        crate::asset_png::copy_export_png(&mut reader, size, &mut zip)?;
    }
    if !reader.fill_buf()?.is_empty() {
        return Err("画板数量与清单不符".into());
    }
    zip.finish()?.flush()?;
    Ok(())
}

pub fn pack(output: &Path, count: &str) -> Result<()> {
    let out = BufWriter::new(File::create_new(output)?);
    write_boards(io::stdin().lock(), out, count.parse()?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;
    #[test]
    fn stored_png_is_verbatim_and_truncated_batches_fail() {
        let mut png = Vec::new();
        {
            let mut image = png::Encoder::new(&mut png, 3, 7);
            image.set_color(png::ColorType::Rgba);
            image
                .write_header()
                .unwrap()
                .write_image_data(&[13; 84])
                .unwrap();
        }
        let packet = |name: &str| {
            let mut input = serde_json::to_vec(&(name, png.len())).unwrap();
            input.push(b'\n');
            input.extend_from_slice(&png);
            input
        };
        let first = packet("绘制.png");
        let data = [first.clone(), packet("底色.png")].concat();
        let mut output = Cursor::new(Vec::new());
        write_boards(&data[..], &mut output, 2).unwrap();
        let mut archive = zip::ZipArchive::new(output).unwrap();
        assert_eq!(archive.len(), 2);
        for name in ["绘制.png", "底色.png"] {
            let mut image = archive.by_name(name).unwrap();
            assert_eq!(image.compression(), CompressionMethod::Stored);
            let mut bytes = Vec::new();
            image.read_to_end(&mut bytes).unwrap();
            assert_eq!(bytes, png);
        }
        let reject = |input: &[u8], count| {
            assert!(write_boards(input, Cursor::new(Vec::new()), count).is_err())
        };
        reject(&data, 1);
        reject(&data[..data.len() - 1], 2);
        reject(&first, 2);
        let mut corrupt = first.clone();
        *corrupt.last_mut().unwrap() ^= 1;
        reject(&corrupt, 1);
        // A plausible size for an 8K board is invalid for this 3 x 7 image.
        let mut tiny = png.as_slice();
        assert!(crate::asset_png::copy_export_png(&mut tiny, 270 << 20, io::sink()).is_err());
        assert_eq!(tiny, &png[33..]);
        for size in [0, 44, crate::asset_png::ASSET_LIMIT + 1] {
            let mut next = png.as_slice();
            assert!(crate::asset_png::copy_export_png(&mut next, size, io::sink()).is_err());
            assert_eq!(next, png);
        }
        reject(&packet("../unsafe.png"), 1);
        reject(&[first.clone(), first].concat(), 2);
    }
}
