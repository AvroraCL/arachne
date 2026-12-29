//! Normalize explicitly uploaded material maps, preserving channel values and profiles.

#[path = "material_upload_budget.rs"]
mod budget;
#[path = "material_stroke_patch.rs"]
mod stroke_patch;
mod orientation;
pub(crate) use orientation::oriented_rows;

use crate::asset_png::{stage_asset, Asset};
use crate::document_png::encode_scanlines;
use crate::glb_image::{checked_size, Image, ImageMetadata, UNSUPPORTED};
use indexmap::IndexMap;
use png::ColorType;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::borrow::Cow;
use std::fs::{self, File, OpenOptions};
use std::io::{BufReader, BufWriter, Write};
use std::path::{Path, PathBuf};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const UNREADABLE: &str = "无法读取贴图";
const SIZE: &str = "宽高不能超过 8192 像素";
const SINGLE_FRAME: &str = "请选择单帧贴图";

#[derive(Deserialize)]
struct Entry {
    name: String,
    source: PathBuf,
    destination: PathBuf,
    #[serde(default)]
    patch: Option<[u32; 3]>,
}

fn size(width: u32, height: u32) -> Result<[usize; 2]> {
    if (1..=8192).contains(&width) && (1..=8192).contains(&height) {
        Ok([width as usize, height as usize])
    } else {
        Err(SIZE.into())
    }
}

fn verify_png(path: &Path, length: u64) -> Result<()> {
    let large = length > 64 * budget::MIB;
    let file = File::open(path).map_err(|_| UNREADABLE)?;
    if large {
        // Reuse the same bit depth, dimensions and channel budget as binary
        // image import. Keep former valid small files admissible as before.
        use std::io::Seek;
        let mut input = &file;
        crate::asset_png::upload::check_size(&mut input, length)?;
        input.rewind()?;
    }
    let mut decoder = png::Decoder::new(BufReader::with_capacity(64 * 1024, file));
    decoder.set_ignore_text_chunk(true);
    decoder.set_ignore_iccp_chunk(true);
    decoder.ignore_checksums(false);
    let header = decoder.read_header_info().map_err(|_| UNREADABLE)?;
    size(header.width, header.height)?;
    let mut image = decoder.read_info().map_err(|_| UNREADABLE)?;
    let info = image.info();
    if info.animation_control.is_some_and(|control| control.num_frames != 1 || info.frame_control.is_none()) {
        return Err(SINGLE_FRAME.into());
    }
    // finish() skips unread image data. Even a tiny, CRC-correct PNG can
    // contain a short frame or an invalid scanline filter.
    while image.next_row().map_err(|_| UNREADABLE)?.is_some() {}
    image.finish().map_err(|_| UNREADABLE)?;
    Ok(())
}

fn exif_orientation(data: &[u8]) -> Option<u8> {
    let tiff = data.strip_prefix(b"Exif\0\0").unwrap_or(data);
    let little = match tiff.get(..4)? {
        b"II*\0" => true,
        b"MM\0*" => false,
        _ => return None,
    };
    let short = |bytes: &[u8]| {
        let bytes = [bytes[0], bytes[1]];
        if little { u16::from_le_bytes(bytes) } else { u16::from_be_bytes(bytes) }
    };
    let long = |bytes: [u8; 4]| {
        if little { u32::from_le_bytes(bytes) } else { u32::from_be_bytes(bytes) }
    };
    let ifd = tiff.get(long(tiff.get(4..8)?.try_into().ok()?) as usize..)?;
    let count = short(ifd.get(..2)?) as usize;
    for entry in ifd[2..].chunks_exact(12).take(count) {
        if short(entry) == 274 && short(&entry[2..]) == 3 && long(entry[4..8].try_into().ok()?) == 1 {
            return u8::try_from(short(&entry[8..])).ok().filter(|n| (1..=8).contains(n));
        }
    }
    None
}

fn xmp_orientation(data: &[u8]) -> Option<u8> {
    const TAG: (&str, &str) = ("http://ns.adobe.com/tiff/1.0/", "Orientation");
    // Prefixes, quote styles and whitespace vary between photo editors.
    // Do not treat comments or the first digit of a malformed value as a tag.
    if data.len() > 1024 * 1024 {
        return None;
    }
    let xml = std::str::from_utf8(data).ok()?.trim_end_matches('\0');
    if !xml.contains(TAG.1) {
        return None;
    }
    let doc = roxmltree::Document::parse_with_options(
        xml,
        roxmltree::ParsingOptions {
            allow_dtd: false,
            nodes_limit: 4096,
            ..Default::default()
        },
    ).ok()?;
    doc.descendants().filter(|node| node.is_element()).find_map(|node| {
        let value = if node.has_tag_name(TAG) { node.text() } else { node.attribute(TAG) }?;
        value.trim().parse::<u8>().ok().filter(|n| (1..=8).contains(n))
    })
}

pub(crate) fn source_coordinates(orientation: u8, [w, h]: [usize; 2], x: usize, y: usize) -> [usize; 2] {
    match orientation {
        2 => [w - 1 - x, y],
        3 => [w - 1 - x, h - 1 - y],
        4 => [x, h - 1 - y],
        5 => [y, x],
        6 => [y, h - 1 - x],
        7 => [w - 1 - y, h - 1 - x],
        8 => [w - 1 - y, x],
        _ => [x, y],
    }
}

pub(crate) fn image_orientation(tags: &ImageMetadata) -> u8 {
    tags.exif.as_deref().and_then(exif_orientation)
        .or_else(|| tags.xmp.as_deref().and_then(xmp_orientation)).unwrap_or(1)
}

// A failed conversion must not block a retry at the same destination.
// Only remove files created by this invocation, after closing them on Windows.
pub(crate) fn write_new(path: &Path, encode: impl FnOnce(&mut BufWriter<File>) -> Result<()>) -> Result<()> {
    let mut out = BufWriter::new(OpenOptions::new().write(true).create_new(true).open(path)?);
    let result = encode(&mut out).and_then(|()| Ok(out.flush()?));
    drop(out);
    if result.is_err() {
        let _ = fs::remove_file(path);
    }
    result
}

fn write_image(output: impl Write, image: &Image, color: ColorType, tags: ImageMetadata) -> Result<()> {
    let orientation = image_orientation(&tags);
    let [width, height] = if (5..=8).contains(&orientation) { [image.size[1], image.size[0]] } else { image.size };
    let mut info = png::Info::with_size(width as u32, height as u32);
    info.color_type = color;
    info.icc_profile = tags.icc.filter(|icc| !icc.is_empty()).map(Cow::Owned);
    let channels = color.samples();
    encode_scanlines(info, output, |stream| {
        if let Some(bytes) = image.direct_pixels(color) {
            return oriented_rows(bytes, image.size, channels, orientation, |row| stream.write_all(row));
        }
        let mut row = vec![0; width * channels];
        for y in 0..height {
            for (x, out) in row.chunks_exact_mut(channels).enumerate() {
                let [sx, sy] = source_coordinates(orientation, image.size, x, y);
                out.copy_from_slice(&image.pixel(sx, sy)[..channels]);
            }
            stream.write_all(&row)?;
        }
        Ok(())
    })?;
    Ok(())
}

pub(crate) fn platform_format_error(error: Box<dyn std::error::Error>) -> Box<dyn std::error::Error> {
    let message = error.to_string();
    if message == UNSUPPORTED { SIZE.into() }
    else if message == SINGLE_FRAME { error }
    else { UNREADABLE.into() }
}

fn convert(entry: &Entry, bytes: u64) -> Result<PathBuf> {
    let name = entry.name.to_ascii_lowercase();
    let extension = Path::new(&name).extension().and_then(|e| e.to_str()).ok_or(UNREADABLE)?;
    if bytes > budget::source(extension == "png") {
        return Err(budget::source_error().into());
    }
    if let Some(patch) = entry.patch {
        if extension != "png" { return Err(UNREADABLE.into()); }
        let input = BufReader::new(File::open(&entry.source)?);
        write_new(&entry.destination, |output| stroke_patch::expand(input, output, patch))?;
        return Ok(entry.destination.clone());
    }
    if extension == "png" {
        verify_png(&entry.source, bytes)?;
        return Ok(entry.source.clone());
    }
    if extension == "tga" {
        let input = File::open(&entry.source).map_err(|_| UNREADABLE)?;
        write_new(&entry.destination, |output| crate::tga_image::convert(input, output))?;
        return Ok(entry.destination.clone());
    }
    let source = fs::read(&entry.source).map_err(|_| UNREADABLE)?;
    let (image, color, tags) = match extension {
        "jpg" | "jpeg" => {
            let (image, tags) = Image::jpeg(&source, true, checked_size).map_err(platform_format_error)?;
            let color = image.color_type();
            (image, color, tags)
        }
        "webp" => {
            let (image, tags) = Image::webp(&source, true, checked_size).map_err(platform_format_error)?;
            let color = image.color_type();
            (image, color, tags)
        }
        _ => return Err(UNREADABLE.into()),
    };
    drop(source);
    write_new(&entry.destination, |output| write_image(output, &image, color, tags))?;
    Ok(entry.destination.clone())
}

fn normalize(inputs: &[Entry]) -> Result<Vec<PathBuf>> {
    let mut result = Vec::with_capacity(inputs.len());
    if let Err(error) = normalize_into(inputs, &mut result) {
        // Conversion publishes exclusively created files, except for ordinary
        // PNGs which are returned by reference and belong to the caller.
        for (entry, file) in inputs.iter().zip(result) {
            if file != entry.source {
                let _ = fs::remove_file(file);
            }
        }
        return Err(error);
    }
    Ok(result)
}

fn normalize_into(inputs: &[Entry], result: &mut Vec<PathBuf>) -> Result<()> {
    let limit = budget::batch();
    let (mut incoming, mut total) = (0_u64, 0_u64);
    for entry in inputs {
        let source = fs::metadata(&entry.source).map_err(|_| UNREADABLE)?.len();
        incoming = incoming.saturating_add(source);
        if incoming > limit { return Err(budget::batch_error().into()); }
        let file = convert(entry, source).map_err(|error| format!("{error}：{}", entry.name))?;
        let metadata = fs::metadata(&file);
        result.push(file);
        let bytes = metadata?.len();
        total = total.saturating_add(bytes);
        if bytes > budget::PNG { return Err(budget::source_error().into()); }
        if total > limit { return Err(format!("转换后{}", budget::batch_error()).into()); }
    }
    Ok(())
}

pub fn normalize_material_images(config: &Path) -> Result<Vec<PathBuf>> {
    normalize(&serde_json::from_slice::<Vec<Entry>>(&fs::read(config)?)?)
}

#[derive(Deserialize)]
struct ImportBatch {
    files: Vec<Entry>,
    existing: Map<String, Value>,
}

#[derive(Serialize)]
struct UploadedMap {
    id: String,
    name: String,
}

#[derive(Serialize)]
pub struct PreparedMaps {
    uploaded: Vec<UploadedMap>,
    entries: Vec<Value>,
    install: Vec<(String, String, bool)>,
    changed: bool,
}

fn asset_label(name: &str) -> &str {
    let name = name.trim_matches(|ch: char| ch == '\u{feff}' || (ch != '\u{85}' && ch.is_whitespace()));
    if name.is_empty() {
        return "PNG";
    }
    let mut units = 0;
    for (offset, ch) in name.char_indices() {
        units += ch.len_utf16();
        if units > 100 {
            return &name[..offset];
        }
    }
    name
}

fn prepared_maps(
    maps: impl Iterator<Item = Result<(String, Asset)>>,
    existing: &Map<String, Value>,
) -> Result<PreparedMaps> {
    let mut uploaded = Vec::new();
    let mut plans = IndexMap::new();
    for map in maps {
        let (name, Asset { id, width, height }) = map?;
        let saved = existing.get(&id).and_then(Value::as_object);
        let file = format!("paint-{id}.png");
        let mut entry = if let Some(entry) = saved {
            if entry.get("file").and_then(Value::as_str) != Some(file.as_str()) {
                return Err("无法安装材质贴图".into());
            }
            entry.clone()
        } else {
            Map::from_iter([
                ("id".into(), json!(id)),
                ("file".into(), json!(file)),
                ("sha256".into(), json!(id)),
                ("name".into(), json!(asset_label(&name))),
            ])
        };
        entry.insert("width".into(), json!(width));
        entry.insert("height".into(), json!(height));
        plans.insert(id.clone(), (Value::Object(entry), file, saved.is_some()));
        uploaded.push(UploadedMap { id, name });
    }
    let mut entries = Vec::with_capacity(plans.len());
    let mut install = Vec::with_capacity(plans.len());
    let mut changed = false;
    for (id, (entry, file, saved)) in plans {
        changed |= !saved;
        entries.push(entry);
        install.push((id, file, saved));
    }
    Ok(PreparedMaps { uploaded, entries, install, changed })
}

pub fn prepare_material_maps(config: &Path) -> Result<PreparedMaps> {
    let ImportBatch { mut files, existing } = serde_json::from_slice(&fs::read(config)?)?;
    let folder = config.parent().ok_or(UNREADABLE)?;
    for file in &mut files {
        file.source = folder.join(&file.source);
        file.destination = folder.join(&file.destination);
    }
    let converted = normalize(&files)?;
    let prepared = folder.join("prepared");
    fs::create_dir(&prepared)?;
    let mut buffer = vec![0; 64 * 1024];
    let maps = files.into_iter().zip(converted).map(|(entry, file)| {
        let asset = stage_asset(&file, &prepared, &mut buffer)?;
        Ok((entry.name, asset))
    });
    prepared_maps(maps, &existing)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::document_png::glb_png_rgba;
    use image_webp::{ColorType as WebpColor, WebPEncoder};

    #[test]
    fn orientation_respects_valid_exif_then_namespaced_xmp() {
        let xmp = |body: &str| format!(
            r#"<x xmlns:photo="http://ns.adobe.com/tiff/1.0/">{body}</x>"#
        ).into_bytes();
        let mut tags = ImageMetadata {
            exif: Some(vec![b'I', b'I', 42, 0, 8, 0, 0, 0, 1, 0,
                0x12, 1, 3, 0, 1, 0, 0, 0, 3, 0, 0, 0, 0, 0, 0, 0]),
            xmp: Some(xmp("<d photo:Orientation = '6' />")),
            ..Default::default()
        };
        assert_eq!(image_orientation(&tags), 3);
        tags.exif.as_mut().unwrap()[18] = 0;
        assert_eq!(image_orientation(&tags), 6);
        tags.xmp = Some(xmp("<photo:Orientation> 8 </photo:Orientation>"));
        assert_eq!(image_orientation(&tags), 8);
        for body in [r#"<!-- tiff:Orientation="6" -->"#, "<d photo:Orientation='60'/>",
            "<photo:Orientation>9</photo:Orientation>", "<d Orientation='3'/>"] {
            tags.xmp = Some(xmp(body));
            assert_eq!(image_orientation(&tags), 1);
        }
    }

    #[test]
    fn rejected_batch_can_retry_and_preserves_borrowed_png_and_existing_files() -> Result<()> {
        let folder = std::env::temp_dir().join(format!("arachne-batch-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&folder)?;
        let source = folder.join("source.png");
        let mut info = png::Info::with_size(1, 1);
        info.color_type = ColorType::Rgba;
        let bytes = crate::document_png::encode(info, false, |_| &[1, 2, 3, 4])?;
        fs::write(&source, &bytes)?;
        let map = |destination, patch| Entry {
            name: "sample.png".into(), source: source.clone(), destination, patch,
        };
        let mut entries = [
            map(source.clone(), None),
            map(folder.join("converted.png"), Some([2, 1, 0])),
            map(folder.join("existing.png"), Some([2, 1, 0])),
        ];
        fs::write(&entries[2].destination, b"original")?;
        assert!(normalize(&entries).is_err());
        assert_eq!(fs::read(&source)?, bytes);
        assert!(!entries[1].destination.exists());
        assert_eq!(fs::read(&entries[2].destination)?, b"original");
        entries[2].destination = folder.join("retry.png");
        assert!(normalize(&entries)?.iter().all(|path| path.is_file()));
        fs::remove_dir_all(folder)?;
        Ok(())
    }

    #[test]
    fn failed_conversion_can_retry_without_removing_an_existing_destination() {
        let folder = std::env::temp_dir().join(format!("arachne-patch-map-{}", std::process::id()));
        fs::create_dir(&folder).unwrap();
        let mut entry = Entry {
            name: "sample.png".into(), source: folder.join("source.png"),
            destination: folder.join("normalized.png"), patch: Some([2, 2, 0]),
        };
        let mut info = png::Info::with_size(1, 1);
        info.color_type = ColorType::Rgba;
        let bytes = crate::document_png::encode(info, false, |_| &[1, 2, 3, 4]).unwrap();
        fs::write(&entry.source, &bytes).unwrap();
        let size = bytes.len() as u64;
        assert!(convert(&entry, size).is_err());
        assert!(!entry.destination.exists());
        entry.patch = Some([2, 1, 0]);
        convert(&entry, size).unwrap();
        let saved = fs::read(&entry.destination).unwrap();
        assert_eq!(glb_png_rgba(&saved).unwrap().1[1], [1, 2, 3, 4]);
        assert!(convert(&entry, size).is_err());
        assert_eq!(fs::read(&entry.destination).unwrap(), saved);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn small_png_requires_all_scanlines_even_with_valid_chunk_checksums() {
        let path = std::env::temp_dir().join(format!("arachne-short-map-{}.png", std::process::id()));
        let mut info = png::Info::with_size(1, 1);
        info.color_type = ColorType::Rgba;
        let mut bytes = crate::document_png::encode(info, false, |_| &[1, 2, 3, 4]).unwrap();
        bytes[20..24].copy_from_slice(&2_u32.to_be_bytes());
        let crc = crc32fast::hash(&bytes[12..29]);
        bytes[29..33].copy_from_slice(&crc.to_be_bytes());
        fs::write(&path, &bytes).unwrap();
        let result = verify_png(&path, bytes.len() as u64);
        fs::remove_file(path).unwrap();
        assert_eq!(result.unwrap_err().to_string(), UNREADABLE);
    }

    #[test]
    fn material_batch_keeps_png_bytes_and_webp_profile_while_applying_orientation() {
        let folder = std::env::temp_dir().join(format!("arachne-material-maps-{}", std::process::id()));
        fs::create_dir(&folder).unwrap();
        let raw_file = folder.join("original.png");
        let webp_file = folder.join("pixels.webp");
        let output = folder.join("normalized.png");
        let raw_copy = folder.join("unused.png");
        let profile = include_bytes!("../public/color-profiles/DisplayP3-v4.icc");
        let mut info = png::Info::with_size(2, 1);
        info.color_type = png::ColorType::Grayscale;
        info.bit_depth = png::BitDepth::Sixteen;
        let raw = crate::document_png::encode(info, false, |_| &[0, 1, 0xFC, 0xFF]).unwrap();
        fs::write(&raw_file, &raw).unwrap();

        let rgba = [[4, 18, 33, 49], [75, 88, 130, 241], [90, 2, 3, 181],
            [64, 38, 12, 249], [7, 8, 9, 255], [150, 100, 55, 55]];
        let mut webp = Vec::new();
        let mut encode = WebPEncoder::new(&mut webp);
        encode.set_icc_profile(profile.to_vec());
        encode.set_exif_metadata([b'I', b'I', 42, 0, 8, 0, 0, 0, 1, 0,
            0x12, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0].to_vec());
        encode.encode(rgba.as_flattened(), 2, 3, WebpColor::Rgba8).unwrap();
        fs::write(&webp_file, webp).unwrap();
        let manifest = folder.join("input.json");
        fs::write(&manifest, serde_json::to_vec(&serde_json::json!([
            {"name":"高度.png","source":raw_file,"destination":raw_copy},
            {"name":"颜色.webp","source":webp_file,"destination":output},
        ])).unwrap()).unwrap();
        assert_eq!(normalize_material_images(&manifest).unwrap(), [raw_file.clone(), output.clone()]);
        assert_eq!(fs::read(raw_file).unwrap(), raw);
        assert!(!raw_copy.exists());
        let normalized = fs::read(output).unwrap();
        fs::remove_dir_all(folder).unwrap();
        let (size, pixels) = glb_png_rgba(&normalized).unwrap();
        assert_eq!(size, [3, 2]);
        assert_eq!(pixels, [rgba[4],rgba[2],rgba[0],rgba[5],rgba[3],rgba[1]]);
        let png = png::Decoder::new(std::io::Cursor::new(normalized)).read_info().unwrap();
        assert_eq!(png.info().icc_profile.as_deref(), Some(profile.as_slice()));
    }
}
