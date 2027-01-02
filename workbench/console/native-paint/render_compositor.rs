// Only the workbench's verified, uncompressed multi-pass EXR layout is accepted.
pub mod drawing;
use crate::{filters, render_exr_spaces::exr_space, render_layers::planes};
use serde::Deserialize;
use serde_json::Value;
use std::{
    fs::File,
    io::{Read, Write},
    path::Path,
};
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const BAD: &str = "需要阿拉克涅生成的完整多层 EXR";
type Attr<'a> = (&'a str, &'a str, &'a [u8]);
#[derive(Clone)]
struct Image<'a> {
    attrs: Vec<Attr<'a>>,
    rows: &'a [u8],
    w: usize,
    h: usize,
    step: usize,
    offset: [usize; 12],
    half: bool,
    labels: Value,
    space: &'a str,
}
fn take<'a>(data: &mut &'a [u8], n: usize) -> Result<&'a [u8]> {
    let (a, b) = data.split_at_checked(n).ok_or(BAD)?;
    *data = b;
    Ok(a)
}
fn text<'a>(data: &mut &'a [u8]) -> Result<&'a str> {
    let n = data.iter().position(|v| *v == 0).ok_or(BAD)?;
    Ok(std::str::from_utf8(&take(data, n + 1)?[..n])?)
}
fn uint(bytes: &[u8]) -> usize {
    u32::from_le_bytes(bytes[..4].try_into().unwrap()) as usize
}
fn parse(data: &[u8]) -> Result<Image<'_>> {
    parse_header(data, data.len())
}

// Pass extraction needs only the header and offset table in memory.
fn parse_header(mut data: &[u8], len: usize) -> Result<Image<'_>> {
    let available = data.len();
    if take(&mut data, 8)? != [118, 47, 49, 1, 2, 0, 0, 0] {
        return Err(BAD.into());
    }
    let mut attrs = Vec::new();
    loop {
        let key = text(&mut data)?;
        if key.is_empty() {
            break;
        }
        let ty = text(&mut data)?;
        let n = uint(take(&mut data, 4)?);
        if attrs.len() > 32 {
            return Err(BAD.into());
        }
        attrs.push((key, ty, take(&mut data, n)?));
    }
    let attr = |key: &str| attrs.iter().find(|a| a.0 == key).map(|a| a.2).ok_or(BAD);
    let rect = attr("dataWindow")?;
    if rect.len() != 16 || rect[..8] != [0; 8] || attr("compression")? != [0] {
        return Err(BAD.into());
    }
    let (w, h) = (uint(&rect[8..]) + 1, uint(&rect[12..]) + 1);
    if w > 8192 || h > 8192 {
        return Err(BAD.into());
    }
    let labels: Value = serde_json::from_slice(attr("arachneMasks")?)?;
    let space = std::str::from_utf8(attr("colorInteropID")?)?;
    exr_space(space).ok_or(BAD)?;
    let mut channels = attr("channels")?;
    let mut half = false;
    let mut offset = [0; 12];
    let mut step = 8;
    for (name, k) in planes(labels["coverage"] == true) {
        if text(&mut channels)? != name {
            return Err(BAD.into());
        }
        let kind = uint(take(&mut channels, 16)?);
        if k == 8 {
            half = kind == 1;
        }
        let short = half && k >= 8;
        if kind != if short { 1 } else { 2 } {
            return Err(BAD.into());
        }
        offset[k] = step;
        step += w * if short { 2 } else { 4 };
    }
    let start = available - data.len() + h * 8;
    if channels != [0] || len != start + step * h {
        return Err(BAD.into());
    }
    for i in 0..h {
        if take(&mut data, 8)? != ((start + i * step) as u64).to_le_bytes() {
            return Err(BAD.into());
        }
    }
    for (y, row) in data.chunks_exact(step).enumerate() {
        if uint(row) != y || uint(&row[4..]) != step - 8 {
            return Err(BAD.into());
        }
    }
    Ok(Image {
        attrs,
        rows: data,
        w,
        h,
        step,
        offset,
        half,
        labels,
        space,
    })
}
fn sample(row: &[u8], p: usize, half: bool) -> f32 {
    if half {
        let n = u16::from_le_bytes([row[p], row[p + 1]]) as u32;
        let exponent = (n >> 10) & 31;
        let m = n & 1023;
        let sign = if n & 32768 != 0 { -1. } else { 1. };
        return sign
            * match exponent {
                0 => m as f32 / 16777216.,
                31 => 0.,
                _ => f32::from_bits(((exponent + 112) << 23) | (m << 13)),
            };
    }
    let v = f32::from_bits(uint(&row[p..]) as u32);
    if v.is_finite() {
        v
    } else {
        0.
    }
}
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
enum Node {
    Grade {
        exposure: f32,
        saturation: f32,
    },
    Glow {
        threshold: f32,
        radius: usize,
        strength: f32,
    },
    Focus {
        distance: f32,
        range: f32,
        radius: usize,
    },
    Object {
        id: u32,
    },
    Material {
        id: u32,
    },
    DepthMerge,
}
#[derive(Deserialize)]
struct Plan {
    action: String,
    #[serde(default)]
    nodes: Vec<Node>,
}
// Grade and glow use linear Rec.709 luminance and thresholds. Decode both
// inputs to that space before applying nodes, retaining premultiplied alpha.
fn pixels<'a>(image: &'a Image<'_>) -> Result<impl Iterator<Item = [f32; 4]> + 'a> {
    let inv = exr_space(image.space).ok_or(BAD)?.matrix.map(|m| {
        let rows = std::array::from_fn(|i| std::array::from_fn(|j| m[3 * i + j]));
        crate::document_exr::inverse(rows).map(|row| row.map(|v| v as f32))
    });
    let stride = if image.half { 2 } else { 4 };
    Ok(image.rows.chunks_exact(image.step).flat_map(move |row| {
        (0..image.w).map(move |x| {
            let [r, g, b, a] = [11, 10, 9, 8].map(|k| {
                sample(row, image.offset[k] + x * stride, image.half)
            });
            let [r, g, b] = inv.map_or([r, g, b], |m| m.map(|[x, y, z]| r * x + g * y + b * z));
            [r, g, b, a]
        })
    }))
}
fn coverage(row: &[u8], image: &Image, x: usize) -> f32 {
    if image.offset[7] == 0 {
        1.
    } else {
        sample(row, image.offset[7] + 4 * x, false).clamp(0., 1.)
    }
}

fn plane<'a>(image: &'a Image<'a>, k: usize) -> impl Iterator<Item = f32> + 'a {
    image
        .rows
        .chunks_exact(image.step)
        .flat_map(move |row| (0..image.w).map(move |x| sample(row, image.offset[k] + 4 * x, false)))
}
fn composite(src: &Image, other: Option<&Image>, plan: &[Node], out: impl Write) -> Result<()> {
    let (w, h) = (src.w, src.h);
    if plan.len() > 128 {
        return Err("合成节点过多".into());
    }
    if other.is_some_and(|b| (b.w, b.h) != (w, h)) {
        return Err("合成图尺寸不同".into());
    }
    // Each blur is three separable box passes. Keep the combined support
    // across successive nodes and only encode the interior once.
    let halo: usize = plan.iter().map(|n| match n {
        Node::Glow {radius,..} | Node::Focus {radius,..} => 3 * (radius.min(&256) + 1),
        _ => 0,
    }).sum();
    let mut encoder = png::Encoder::new(out, w as u32, h as u32);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_source_srgb(png::SrgbRenderingIntent::Perceptual);
    // The HTTP bridge forwards stdout directly. Do not commit a PNG response
    // until the nodes (including masks and the merge source) have succeeded.
    if w.max(h) <= 4096 {
        let bytes = apply_nodes(src, other, plan)?;
        let mut writer = encoder.write_header()?;
        writer.write_image_data(&bytes)?;
        writer.finish()?;
    } else {
        let band = |start: usize| -> Result<_> {
            let end = (start + 256).min(h);
            let lo = start.saturating_sub(halo);
            let hi = (end + halo).min(h);
            let b = other.map(|img| img.band(lo, hi));
            let bytes = apply_nodes(&src.band(lo, hi), b.as_ref(), plan)?;
            Ok((bytes, (start - lo) * w * 4..(end - lo) * w * 4))
        };
        let first = band(0)?;
        let mut writer = encoder.write_header()?;
        let mut stream = writer.stream_writer()?;
        let rest = (256..h).step_by(256).map(band);
        for result in std::iter::once(Ok(first)).chain(rest) {
            let (bytes, range) = result?;
            stream.write_all(&bytes[range])?;
        }
        stream.finish()?;
        writer.finish()?;
    }
    Ok(())
}

impl Image<'_> {
    fn band(&self, lo: usize, hi: usize) -> Self {
        Self { h: hi-lo, rows: &self.rows[lo*self.step..hi*self.step], ..self.clone() }
    }
}

fn apply_nodes(src: &Image, other: Option<&Image>, plan: &[Node]) -> Result<Vec<u8>> {
    let (w, h) = (src.w, src.h);
    let mut rgba = Vec::with_capacity(w * h);
    rgba.extend(pixels(src)?);
    let mut depth = if plan.iter().any(|n| !matches!(n, Node::Grade { .. } | Node::Glow { .. })) {
        plane(src, 3).collect::<Vec<_>>()
    } else {
        Vec::new()
    };
    let mut merged = false;
    for op in plan {
        match *op {
            Node::Grade {
                exposure,
                saturation,
            } if exposure.abs() <= 24. && (0.0..=10.).contains(&saturation) => {
                crate::frame_nodes::grade(&mut rgba, exposure, saturation);
            }
            Node::Glow {
                threshold,
                radius,
                strength,
            } if (1..=256).contains(&radius)
                && threshold >= 0.
                && (0.0..=10.).contains(&strength) =>
            {
                crate::frame_nodes::glow(&mut rgba, w, h, threshold, radius, strength);
            }
            Node::Focus {
                distance,
                range,
                radius,
            } if (1..=256).contains(&radius) && range > 0. && distance >= 0. => {
                let mut blur = rgba.clone();
                filters::blur(blur.as_flattened_mut(), h, w, 4, radius, 0.);
                for ((p, b), &d) in rgba.iter_mut().zip(blur).zip(&depth) {
                    let t = if d > 0. {
                        ((d - distance).abs() / range).min(1.)
                    } else {
                        1.
                    };
                    for k in 0..4 {
                        p[k] += (b[k] - p[k]) * t;
                    }
                }
            }
            Node::Object { id } | Node::Material { id } => {
                if merged {
                    return Err("请在深度合成之前提取遮罩".into());
                }
                let (key, k) = if matches!(op, Node::Object { .. }) {
                    ("objects", 4)
                } else {
                    ("materials", 5)
                };
                if id == 0 || src.labels[key].get(id.to_string()).is_none() {
                    return Err("遮罩编号不存在".into());
                }
                for (i, ((p, z), v)) in rgba.iter_mut().zip(&mut depth).zip(plane(src, k)).enumerate() {
                    if v != id as f32 {
                        *p = [0.; 4];
                        *z = 0.;
                    } else if src.offset[7] != 0 && p[3] > 0. {
                        // The premultiplied beauty may already include this alpha.
                        let row = &src.rows[(i / w) * src.step..];
                        let scale = (coverage(row, src, i % w) / p[3]).min(1.);
                        for v in p {
                            *v *= scale;
                        }
                    }
                }
            }
            Node::DepthMerge if !merged => {
                let b = other.ok_or("请选择另一张多层结果")?;
                if (b.w, b.h, b.space) != (w, h, src.space) {
                    return Err("合成图尺寸或色彩空间不同".into());
                }
                for (((p, z), q), d) in rgba
                    .iter_mut()
                    .zip(&mut depth)
                    .zip(pixels(b)?)
                    .zip(plane(b, 3))
                {
                    if d > 0. && (*z <= 0. || d < *z) {
                        *p = q;
                        *z = d;
                    }
                }
                merged = true;
            }
            _ => return Err("合成参数超出范围或重复深度合成".into()),
        }
    }
    let mut bytes = Vec::with_capacity(w * h * 4);
    for [r, g, b, a] in rgba {
        for v in [r, g, b] {
            let t = if a > 0. { (v / a).clamp(0., 1.) } else { 0. };
            let encoded = if t <= 0.0031308 {
                12.92 * t
            } else {
                1.055 * t.powf(1. / 2.4) - 0.055
            };
            bytes.push((encoded * 255.).round() as u8);
        }
        bytes.push((a * 255.).round() as u8);
    }
    Ok(bytes)
}
use crate::matte_manifest::{attribute,manifest};
#[cfg(test)]
use crate::matte_manifest::{matte_bits,matte_hash};
fn crypto(src: &Image, mut out: impl Write) -> Result<()> {
    let (mut header, channels, ids) = manifest(&src.labels)?;
    // Crypto groups follow A, B and optional Coverage.Y in EXR lexical order.
    let split = planes(src.offset[7] != 0)
        .take_while(|&(_, k)| k != 3)
        .map(|(name, _)| name.len() + 17)
        .sum::<usize>();
    for &(key, kind, value) in &src.attrs {
        if key == "channels" {
            let mut data = value[..split].to_vec();
            data.extend_from_slice(&channels);
            data.extend_from_slice(&value[split..]);
            attribute(&mut header, key, kind, &data)?;
        } else {
            attribute(&mut header, key, kind, value)?;
        }
    }
    header.push(0);
    out.write_all(&header)?;
    let stride = src.step + src.w * 32;
    for y in 0..src.h {
        out.write_all(&((header.len() + 8 * src.h + y * stride) as u64).to_le_bytes())?;
    }
    let mut planes = vec![0; src.w * 32];
    for row in src.rows.chunks_exact(src.step) {
        out.write_all(&row[..4])?;
        out.write_all(&((stride - 8) as u32).to_le_bytes())?;
        out.write_all(&row[8..src.offset[3]])?;
        for (layer, k) in [5, 4].into_iter().enumerate() {
            for x in 0..src.w {
                let id = sample(row, src.offset[k] + x * 4, false) as usize;
                let bits = *ids[layer].get(id).ok_or(BAD)?;
                let p = ((layer * 4 + 2) * src.w + x) * 4;
                planes[p..p + 4]
                    .copy_from_slice(&(if bits == 0 { 0f32 } else { coverage(row, src, x) }).to_le_bytes());
                planes[p + 4 * src.w..p + 4 * src.w + 4].copy_from_slice(&bits.to_le_bytes());
            }
        }
        out.write_all(&planes)?;
        out.write_all(&row[src.offset[3]..])?;
    }
    out.flush()?;
    Ok(())
}
fn read(path: &Path) -> Result<Vec<u8>> {
    let f = File::open(path)?;
    let len = usize::try_from(f.metadata()?.len())?;
    if len > 3_300_000_000 {
        return Err(BAD.into());
    }
    let mut data = Vec::new();
    data.try_reserve_exact(len)?;
    f.take(len as u64).read_to_end(&mut data)?;
    Ok(data)
}
pub fn run(first: &Path, second: Option<&Path>) -> Result<()> {
    let plan: Plan = serde_json::from_reader(std::io::stdin().lock())?;
    // Picking a name must not allocate the complete 8K image. Native labels
    // are capped at 16 MiB and the offset table at 8192 entries.
    if plan.action == "labels" {
        let f = File::open(first)?;
        let len = usize::try_from(f.metadata()?.len())?;
        let mut bytes = Vec::new();
        f.take(17 * 1024 * 1024).read_to_end(&mut bytes)?;
        let image = parse_header(&bytes, len)?;
        serde_json::to_writer(std::io::BufWriter::new(std::io::stdout().lock()), &image.labels)?;
        return Ok(());
    }
    let data = read(first)?;
    let image = parse(&data)?;
    let out = std::io::BufWriter::new(std::io::stdout().lock());
    match plan.action.as_str() {
        "crypto" => crypto(&image, out)?,
        "compose" => {
            let extra = second.map(read).transpose()?;
            let other = extra.as_deref().map(parse).transpose()?;
            composite(&image, other.as_ref(), &plan.nodes, out)?;
        }
        _ => return Err("未知合成请求".into()),
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn names() {
        assert_eq!(matte_hash("foo"), 0xf6a5c420);
        assert_eq!(matte_hash("hello"), 0x248bfa47);
        assert_eq!(matte_bits(0), 0x800000);
    }

    // Store the same premultiplied red in each supported EXR space.
    fn render_red(space: &str, nodes: &[Node], merge: bool) -> Vec<u8> {
        let mut row = [0u8; 48];
        let m = exr_space(space).unwrap().matrix;
        let mut put = |k: usize, v: f32| row[4*k..4*k+4].copy_from_slice(&v.to_le_bytes());
        put(8, 0.5);
        put(3, 1.);
        for (i, v) in m.map_or([1., 0., 0.], |m| [m[0], m[3], m[6]]).into_iter().enumerate() {
            put(11 - i, v as f32 * 0.5);
        }
        let image = Image {
            attrs: vec![], rows: &row, w: 1, h: 1, step: row.len(),
            offset: std::array::from_fn(|k| k * 4), half: false, labels: Value::Null, space,
        };
        if merge {
            let empty = Image { rows: &[0; 48], ..image.clone() };
            apply_nodes(&empty, Some(&image), nodes).unwrap()
        } else {
            apply_nodes(&image, None, nodes).unwrap()
        }
    }

    #[test]
    fn grading_is_independent_of_exr_storage_primaries() {
        let grade = Node::Grade { exposure: 0., saturation: 0. };
        for (space, _) in crate::render_exr_spaces::EXR_SPACES {
            assert_eq!(render_red(space, std::slice::from_ref(&grade), false), [127, 127, 127, 128], "{space}");
        }
    }

    #[test]
    fn glow_threshold_uses_scene_rgb_even_after_depth_merge() {
        let nodes = [Node::DepthMerge, Node::Glow { threshold: 0.4, radius: 1, strength: 1. }];
        for (space, _) in crate::render_exr_spaces::EXR_SPACES {
            assert_eq!(render_red(space, &nodes, true), [255, 0, 0, 153], "{space}");
        }
    }

    #[test]
    fn invalid_nodes_do_not_publish_a_partial_png() {
        for w in [1, 4097] {
            let row = vec![0; w * 48];
            let image = Image {
                attrs: vec![], rows: &row, w, h: 1, step: row.len(),
                offset: std::array::from_fn(|k| k * w * 4), half: false,
                labels: Value::Null, space: crate::render_exr_spaces::DEFAULT_EXR,
            };
            let mut out = Vec::new();
            let err = composite(&image, None, &[Node::Object { id: 7 }], &mut out).unwrap_err();
            assert_eq!(err.to_string(), "遮罩编号不存在");
            assert!(out.is_empty(), "{w}px: wrote {} bytes before error", out.len());
            composite(&image, None, &[], &mut out).unwrap();
            assert_eq!(&out[..8], b"\x89PNG\r\n\x1a\n");
        }
    }
}
