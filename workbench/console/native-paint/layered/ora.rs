//! OpenRaster 0.0.6 baseline, https://www.openraster.org/baseline/layer-stack-spec.html
//! XML orders each stack top first. Workbench stacks run bottom first.
//! Archive names are lookup keys only. No external path is ever extracted.
use super::{check_size, Layer, Result, Stack, MAX_DEPTH, MAX_LAYERS, MAX_PIXELS};
use crate::{asset_png, document_png, icc};
use roxmltree::{Document, Node, ParsingOptions};
use std::collections::BTreeMap;
use std::fs::File;
use std::io::{self, BufReader, BufWriter, Read, Write};
use std::path::Path;
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};

#[cfg(test)]
mod tests;

const MIME: &[u8] = b"image/openraster";
const XML_LIMIT: u64 = 2 << 20;
const PNG_LIMIT: u64 = asset_png::ASSET_LIMIT;
const LAYER_LIMIT: u64 = MAX_PIXELS * 4 + (64 << 20);
const ARCHIVE_LIMIT: u64 = LAYER_LIMIT + PNG_LIMIT + (32 << 20);
const TOO_LARGE: &str = "OpenRaster 图层或解压数据超出限制";

// Only source-over operators have the same alpha rule in both formats.
// In particular, svg:plus is not a synonym for linearDodge on translucent layers.
const BLENDS: &[(&str, &str)] = &[
    ("normal", "svg:src-over"),
    ("multiply", "svg:multiply"),
    ("screen", "svg:screen"),
    ("overlay", "svg:overlay"),
    ("darken", "svg:darken"),
    ("lighten", "svg:lighten"),
    ("colorDodge", "svg:color-dodge"),
    ("colorBurn", "svg:color-burn"),
    ("hardLight", "svg:hard-light"),
    ("softLight", "svg:soft-light"),
    ("difference", "svg:difference"),
    ("color", "svg:color"),
    ("luminosity", "svg:luminosity"),
    ("hue", "svg:hue"),
    ("saturation", "svg:saturation"),
];

fn safe_name(name: &str) -> bool {
    !name.contains(['\\', ':'])
        && !name.chars().any(char::is_control)
        && name.split('/').all(|part| !matches!(part, "" | "." | ".."))
}

type Archive = ZipArchive<BufReader<File>>;

fn open_archive(source: &Path) -> Result<Archive> {
    let mut file = BufReader::new(File::open(source)?);
    let size = file.get_ref().metadata()?.len();
    let count = crate::restore_archive::zip_count(&mut file)
        .map_err(|error| format!("OpenRaster {error}"))?;
    if size > ARCHIVE_LIMIT || count > MAX_LAYERS * 2 + 32 {
        return Err(TOO_LARGE.into());
    }
    let mut zip = ZipArchive::new(file)?;
    // The zip reader indexes by name. Duplicate names would be silently shadowed.
    if zip.len() != count {
        return Err("OpenRaster 目录含重名条目".into());
    }
    let mut remaining = ARCHIVE_LIMIT;
    for i in 0..count {
        let entry = zip.by_index_raw(i)?;
        let path = entry.name();
        if !safe_name(path.strip_suffix('/').unwrap_or(path))
            || entry.is_symlink()
            || entry.encrypted()
            || entry.compressed_size() > size
            || !matches!(
                entry.compression(),
                CompressionMethod::Stored | CompressionMethod::Deflated
            )
        {
            return Err("OpenRaster 条目路径或压缩格式无效".into());
        }
        remaining = remaining.checked_sub(entry.size()).ok_or(TOO_LARGE)?;
    }
    if zip.has_overlapping_files()? {
        return Err("OpenRaster 条目重叠".into());
    }
    Ok(zip)
}

fn member(zip: &mut Archive, name: &str, limit: u64) -> Result<Vec<u8>> {
    let entry = zip.by_name(name)?;
    let size = entry.size();
    if !entry.is_file() || size > limit {
        return Err(TOO_LARGE.into());
    }
    // Read through EOF to verify the ZIP checksum without trusting size hints.
    let mut bytes = Vec::new();
    bytes.try_reserve_exact((size + 1) as usize)?;
    entry.take(size + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 != size {
        return Err("OpenRaster 条目长度不符".into());
    }
    Ok(bytes)
}

struct Import<'a> {
    working: &'a str,
    spool: crate::glb_surface_cache::StageDir,
    depth: u8,
    zip: Archive,
    dir: &'a Path,
    count: usize,
    bytes: u64,
    pixels: u64,
    // Only scratch paths and pixel costs. Never retain decoded frames in RAM.
    decoded: BTreeMap<String, (String, u64)>,
    // Publication reads immutable PNGs. Direct codec callers may edit them.
    aliases: Option<&'a mut BTreeMap<String, String>>,
}

impl Import<'_> {
    fn raster(&mut self, src: &str) -> Result<String> {
        if !safe_name(src)
            || !src.to_ascii_lowercase().ends_with(".png")
            || src == "mergedimage.png"
            || src.starts_with("Thumbnails/")
        {
            return Err("OpenRaster 仅支持文件内的 PNG 图层".into());
        }
        self.decode(src, None)
    }

    fn decode(&mut self, src: &str, canvas: Option<(u32, u32)>) -> Result<String> {
        // Repeated references consume the budget again, irrespective of ZIP size.
        // A single 8K RGBA16 PNG can occupy half a GiB. Keep the compressed
        // stream on disk and let the shared PNG reader consume one row at a time.
        let entry = self.zip.by_name(src)?;
        let size = entry.size();
        if !entry.is_file() || size > self.bytes.min(PNG_LIMIT) {
            return Err(TOO_LARGE.into());
        }
        self.bytes -= size;
        let filename = format!("{:04}.png", self.count - 1);
        let output = self.dir.join(&filename);
        if let Some((first, pixels)) = self.decoded.get(src) {
            self.pixels = self.pixels.checked_sub(*pixels).ok_or(TOO_LARGE)?;
            if let Some(aliases) = &mut self.aliases {
                aliases.insert(filename.clone(), first.clone());
                return Ok(filename);
            }
            // Keep independent scratch files for consumers editing individual layers.
            let mut input = File::open(self.dir.join(first))?;
            io::copy(&mut input, &mut File::create_new(output)?)?;
            return Ok(filename);
        }
        let packed = self.spool.0.join("source.png");
        let mut file = BufWriter::with_capacity(65536, File::create_new(&packed)?);
        let mut stream = BufReader::new(entry);
        let (w, h) = asset_png::validate_png(&mut stream, size, &mut [0; 8192], &mut file)?;
        // Drive the ZIP reader to EOF, including its own CRC check.
        if stream.read(&mut [0])? != 0 {
            return Err("OpenRaster 条目长度不符".into());
        }
        file.flush()?;
        drop(file);
        if canvas.is_some_and(|size| size != (w, h)) {
            return Err("OpenRaster 合成图尺寸与画布不一致".into());
        }
        let pixels = u64::from(w) * u64::from(h);
        self.pixels = self.pixels.checked_sub(pixels).ok_or(TOO_LARGE)?;
        let mut reader =
            document_png::open_png_with_alpha(BufReader::new(File::open(&packed)?), true)?;
        if reader.info().animation_control.is_some() {
            return Err("请先将 OpenRaster 图层转换为静态 PNG".into());
        }
        // Workbench RGBA exports already have the right pixel format. Check
        // the full stream one row at a time and avoid a second 8K framebuffer.
        let info = reader.info();
        let wide = info.bit_depth == png::BitDepth::Sixteen;
        if wide {
            self.depth = 16;
        }
        if self.working == "srgb"
            && info.color_type == png::ColorType::Rgba
            && info.srgb.is_some()
            && !info.interlaced
            && info.icc_profile.is_none()
            && info.coding_independent_code_points.is_none()
        {
            for _ in 0..h {
                reader.next_row()?.ok_or("OpenRaster 图层像素不完整")?;
            }
            reader.finish()?;
            drop(reader);
            std::fs::rename(&packed, &output)?;
            self.decoded.insert(src.into(), (filename.clone(), pixels));
            return Ok(filename);
        }
        let info = reader.info();
        let embedded = info.icc_profile.as_deref();
        let cicp = info
            .coding_independent_code_points
            .map(|tag| {
                icc::png_cicp_space(
                    [
                        tag.color_primaries,
                        tag.transfer_function,
                        tag.matrix_coefficients,
                        u8::from(tag.is_video_full_range_image),
                    ],
                    embedded.is_some() || info.srgb.is_some(),
                )
            })
            .transpose()?
            .flatten();
        let gray = matches!(
            info.color_type,
            png::ColorType::Grayscale | png::ColorType::GrayscaleAlpha
        );
        let linear =
            info.srgb.is_none() && info.gama_chunk.is_some_and(|g| g.into_scaled() == 100_000);
        let inferred = match (gray, linear) {
            (true, true) => "gray-linear",
            (true, false) => "gray-g22",
            (false, true) => "linear-srgb",
            (false, false) => "srgb",
        };
        let profile = match (cicp, embedded) {
            (Some(space), _) => icc::profile_bytes(space)?,
            (_, Some(icc)) => icc,
            _ => icc::profile_bytes(inferred)?,
        };
        let convert = (profile != icc::profile_bytes(self.working)?).then(|| profile.to_vec());
        crate::document_photo::write_png_samples(
            &mut reader,
            &output,
            1,
            self.working,
            convert.as_deref(),
        )?;
        drop(reader);
        std::fs::remove_file(packed)?;
        self.decoded.insert(src.into(), (filename.clone(), pixels));
        Ok(filename)
    }

    fn layers(&mut self, parent: Node<'_, '_>, depth: usize) -> Result<Vec<Layer>> {
        if depth > MAX_DEPTH {
            return Err("OpenRaster 图层组嵌套过深".into());
        }
        let mut layers = Vec::new();
        for node in parent.children().filter(Node::is_element).rev() {
            self.count += 1;
            if self.count > MAX_LAYERS {
                return Err(TOO_LARGE.into());
            }
            let group = node.has_tag_name("stack");
            if !group && (!node.has_tag_name("layer") || node.children().any(|n| n.is_element())) {
                return Err(super::unsupported("OpenRaster 包含暂不支持的图层或滤镜"));
            }
            let name = node
                .attribute("name")
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(if group { "图层组" } else { "图层" })
                .to_owned();
            let visible = match node.attribute("visibility").unwrap_or("visible") {
                "visible" => true,
                "hidden" => false,
                _ => return Err("OpenRaster 图层可见性无效".into()),
            };
            let opacity: f64 = node.attribute("opacity").unwrap_or("1").parse()?;
            if !(0.0..=1.0).contains(&opacity) {
                return Err("OpenRaster 图层不透明度无效".into());
            }
            let op = node.attribute("composite-op").unwrap_or("svg:src-over");
            let blend = match (group, node.attribute("isolation")) {
                (true, Some("auto")) => "passThrough",
                (true, Some(mode)) if mode != "isolate" => {
                    return Err("OpenRaster 图层组隔离模式无效".into())
                }
                _ => BLENDS
                    .iter()
                    .find(|(_, wire)| *wire == op)
                    .map(|(local, _)| *local)
                    .ok_or_else(|| {
                        super::unsupported(format!("暂不支持 OpenRaster 混合模式 {op}"))
                    })?,
            };
            // Offsets always refer to the image, never to a parent group.
            let (x, y, children, file) = if group {
                (0, 0, Some(self.layers(node, depth + 1)?), None)
            } else {
                let x = node.attribute("x").unwrap_or("0").parse()?;
                let y = node.attribute("y").unwrap_or("0").parse()?;
                let src = node.attribute("src").ok_or("OpenRaster 图层缺少源图片")?;
                (x, y, None, Some(self.raster(src)?))
            };
            layers.push(Layer {
                keep_extent: false,
                editing: super::Editing::ora(node)?,
                mask: None,
                srgb_blend: node.attribute((super::BLEND_NS, "blend-space")) != Some("linear"),
                name,
                visible,
                clipped: false,
                opacity,
                blend: blend.to_owned(),
                x,
                y,
                children,
                file,
            });
        }
        Ok(layers)
    }
}

#[cfg(test)]
fn read(source: &Path, dir: &Path) -> Result<Stack> {
    open(source, dir, false)
}

#[cfg(test)]
fn open(source: &Path, dir: &Path, composite: bool) -> Result<Stack> {
    open_in_space(source, dir, composite, "srgb", None)
}

pub(super) fn open_in_space(
    source: &Path,
    dir: &Path,
    composite: bool,
    working: &str,
    aliases: Option<&mut BTreeMap<String, String>>,
) -> Result<Stack> {
    let mut zip = open_archive(source)?;
    if member(&mut zip, "mimetype", 64)? != MIME {
        return Err("OpenRaster 文件标识无效".into());
    }
    let xml = member(&mut zip, "stack.xml", XML_LIMIT)?;
    let tree = Document::parse_with_options(
        std::str::from_utf8(&xml)?,
        ParsingOptions {
            nodes_limit: (MAX_LAYERS * 6 + 32) as u32,
            allow_dtd: false,
            entity_resolver: None,
        },
    )?;
    let image = tree.root_element();
    let mut children = image.children().filter(Node::is_element);
    let root = children
        .next()
        .filter(|n| n.has_tag_name("stack"))
        .ok_or("OpenRaster 缺少根图层组")?;
    if !image.has_tag_name("image") || children.next().is_some() {
        return Err("OpenRaster 根节点无效".into());
    }
    let width = image.attribute("w").ok_or("OpenRaster 缺少宽度")?.parse()?;
    let height = image.attribute("h").ok_or("OpenRaster 缺少高度")?.parse()?;
    check_size(width, height)?;
    let mut import = Import {
        working,
        spool: crate::glb_surface_cache::StageDir::create(dir, ".ora-")?,
        depth: 8,
        zip,
        dir,
        count: 0,
        bytes: LAYER_LIMIT,
        pixels: MAX_PIXELS,
        decoded: BTreeMap::new(),
        aliases,
    };
    const MERGED: &str = "mergedimage.png";
    let has_composite = import.zip.index_for_name(MERGED).is_some();
    let layers = if composite {
        if !has_composite {
            return Err("OpenRaster 未内嵌合成图".into());
        }
        import.count = 1;
        vec![Layer::composite(
            import.decode(MERGED, Some((width, height)))?,
        )]
    } else {
        import.layers(root, 0).map_err(|error| {
            if has_composite {
                error
            } else {
                super::no_composite(error)
            }
        })?
    };
    if layers.is_empty() {
        return Err("OpenRaster 不含图层".into());
    }
    Ok(Stack {
        bit_depth: import.depth,
        width,
        height,
        layers,
    })
}

fn escape_name(xml: &mut String, name: &str) -> Result<()> {
    for c in name.chars() {
        match c {
            '&' => xml.push_str("&amp;"),
            '<' => xml.push_str("&lt;"),
            '>' => xml.push_str("&gt;"),
            '"' => xml.push_str("&quot;"),
            '\r' => xml.push_str("&#13;"),
            '\n' => xml.push_str("&#10;"),
            '\t' => xml.push_str("&#9;"),
            '\u{fffe}' | '\u{ffff}' | '\0'..='\u{1f}' => {
                return Err("图层名称包含 XML 不支持的字符".into())
            }
            _ => xml.push(c),
        }
        if xml.len() as u64 > XML_LIMIT {
            return Err(TOO_LARGE.into());
        }
    }
    Ok(())
}

struct Export<'a> {
    dir: &'a Path,
    xml: String,
    files: Vec<(String, std::path::PathBuf)>,
    pixels: u64,
    count: usize,
}

impl Export<'_> {
    fn layers(&mut self, layers: &[Layer], depth: usize) -> Result<()> {
        use std::fmt::Write;
        if depth > MAX_DEPTH {
            return Err("OpenRaster 图层组嵌套过深".into());
        }
        for layer in layers.iter().rev() {
            self.count += 1;
            if self.count > MAX_LAYERS {
                return Err(TOO_LARGE.into());
            }
            if layer.clipped {
                return Err("OpenRaster 无法保留剪贴关系，请先合并相关图层或使用 PSD".into());
            }
            let group = layer.children.is_some();
            if !(0.0..=1.0).contains(&layer.opacity) {
                return Err("OpenRaster 图层不透明度无效".into());
            }
            let pass = group && layer.blend == "passThrough";
            let mode = if pass { "normal" } else { layer.blend.as_str() };
            let blend = BLENDS
                .iter()
                .find(|(local, _)| *local == mode)
                .map(|(_, wire)| *wire)
                .ok_or_else(|| format!("OpenRaster 不支持混合模式 {mode}，请先合并相关图层"))?;
            let tag = if group { "stack" } else { "layer" };
            let visibility = if layer.visible { "visible" } else { "hidden" };
            write!(self.xml, r#"<{tag} name=""#)?;
            escape_name(&mut self.xml, &layer.name)?;
            write!(
                self.xml,
                r#"" visibility="{visibility}" opacity="{}" composite-op="{blend}""#,
                layer.opacity
            )?;
            layer.editing.write_ora(&mut self.xml)?;
            if !layer.srgb_blend {
                self.xml.push_str(r#" ara:blend-space="linear""#);
            }
            match (&layer.children, &layer.file) {
                (Some(children), None) if layer.x == 0 && layer.y == 0 => {
                    let isolation = if pass { "auto" } else { "isolate" };
                    write!(self.xml, r#" isolation="{isolation}">"#)?;
                    self.layers(children, depth + 1)?;
                    self.xml.push_str("</stack>");
                }
                (None, Some(file))
                    if safe_name(file) && !file.contains('/') && file.ends_with(".png") =>
                {
                    let src = format!("data/layer{:04}.png", self.files.len());
                    let path = self.dir.join(file);
                    let (w, h) = png_size(&path)?;
                    self.pixels = self
                        .pixels
                        .checked_sub(u64::from(w) * u64::from(h))
                        .ok_or(TOO_LARGE)?;
                    self.files.push((src.clone(), path));
                    write!(
                        self.xml,
                        r#" x="{}" y="{}" src="{src}"/>"#,
                        layer.x, layer.y
                    )?;
                }
                _ => return Err("OpenRaster 图层结构、图层组偏移或文件名无效".into()),
            }
        }
        Ok(())
    }
}

fn png_size(path: &Path) -> Result<(u32, u32)> {
    let meta = path.symlink_metadata()?;
    if !meta.is_file() || meta.len() > PNG_LIMIT {
        return Err("OpenRaster 源图片无效".into());
    }
    let png = document_png::open_raster(path)?;
    let info = png.info();
    check_size(info.width, info.height)?;
    if !matches!(
        info.bit_depth,
        png::BitDepth::Eight | png::BitDepth::Sixteen
    ) || info.animation_control.is_some()
    {
        return Err("OpenRaster 仅支持 8 位或 16 位静态 PNG".into());
    }
    Ok((info.width, info.height))
}

pub(super) fn write(stack: &Stack, dir: &Path, output: &Path) -> Result<()> {
    check_size(stack.width, stack.height)?;
    if stack.layers.is_empty() {
        return Err("OpenRaster 不含图层".into());
    }
    let mut export = Export {
        dir,
        xml: format!(
            r#"<?xml version="1.0" encoding="UTF-8"?><image version="0.0.6" w="{}" h="{}" xmlns:ara="{}"><stack>"#,
            stack.width,
            stack.height,
            super::BLEND_NS
        ),
        count: 0,
        pixels: MAX_PIXELS,
        files: Vec::new(),
    };
    export.layers(&stack.layers, 0)?;
    export.xml.push_str("</stack></image>");
    if export.xml.len() as u64 > XML_LIMIT {
        return Err(TOO_LARGE.into());
    }
    let merged = dir.join("merged.png");
    if png_size(&merged)? != (stack.width, stack.height) {
        return Err("OpenRaster 合成图尺寸与画板不符".into());
    }
    let thumbnail = crate::asset_thumbnail(&merged)?;
    // The uncompressed MIME entry must come first. PNG data is already compressed.
    let opts = SimpleFileOptions::default()
        .compression_method(CompressionMethod::Stored)
        .unix_permissions(0o644);
    let mut zip = ZipWriter::new(BufWriter::new(File::create_new(output)?));
    zip.start_file("mimetype", opts)?;
    zip.write_all(MIME)?;
    zip.start_file(
        "stack.xml",
        opts.compression_method(CompressionMethod::Deflated),
    )?;
    zip.write_all(export.xml.as_bytes())?;
    zip.start_file("Thumbnails/thumbnail.png", opts)?;
    zip.write_all(&thumbnail)?;
    zip.start_file("mergedimage.png", opts)?;
    io::copy(&mut File::open(merged)?, &mut zip)?;
    for (src, image) in export.files {
        zip.start_file(src, opts)?;
        io::copy(&mut File::open(image)?, &mut zip)?;
    }
    zip.finish()?.flush()?;
    Ok(())
}
