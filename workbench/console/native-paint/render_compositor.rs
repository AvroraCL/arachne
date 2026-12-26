// Only the workbench's verified, uncompressed multi-pass EXR layout is accepted.
use crate::{filters, render_exr_spaces::exr_space, render_layers::PLANES};
use serde::Deserialize;
use serde_json::Value;
use std::{
    collections::BTreeMap,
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
fn parse(mut data: &[u8]) -> Result<Image<'_>> {
    let len = data.len();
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
    let labels = serde_json::from_slice(attr("arachneMasks")?)?;
    let space = std::str::from_utf8(attr("colorInteropID")?)?;
    exr_space(space).ok_or(BAD)?;
    let mut channels = attr("channels")?;
    let mut half = false;
    let mut offset = [0; 12];
    let mut step = 8;
    for (name, k) in PLANES {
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
    let start = len - data.len() + h * 8;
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
fn pixels(image: &Image) -> Vec<[f32; 4]> {
    let mut out = Vec::with_capacity(image.w * image.h);
    for row in image.rows.chunks_exact(image.step) {
        for x in 0..image.w {
            out.push([11, 10, 9, 8].map(|k| {
                sample(
                    row,
                    image.offset[k] + x * if image.half { 2 } else { 4 },
                    image.half,
                )
            }));
        }
    }
    out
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
    let mut writer = encoder.write_header()?;
    if w.max(h) <= 4096 {
        writer.write_image_data(&apply_nodes(src, other, plan)?)?;
    } else {
        let mut stream = writer.stream_writer()?;
        for start in (0..h).step_by(256) {
            let end = (start + 256).min(h);
            let lo = start.saturating_sub(halo);
            let hi = (end + halo).min(h);
            let b = other.map(|img| img.band(lo, hi));
            let bytes = apply_nodes(&src.band(lo, hi), b.as_ref(), plan)?;
            stream.write_all(&bytes[(start-lo)*w*4..(end-lo)*w*4])?;
        }
        stream.finish()?;
    }
    writer.finish()?;
    Ok(())
}

impl Image<'_> {
    fn band(&self, lo: usize, hi: usize) -> Self {
        Self { h: hi-lo, rows: &self.rows[lo*self.step..hi*self.step], ..self.clone() }
    }
}

fn apply_nodes(src: &Image, other: Option<&Image>, plan: &[Node]) -> Result<Vec<u8>> {
    let (w, h) = (src.w, src.h);
    let mut rgba = pixels(src);
    let mut depth: Vec<_> = plane(src, 3).collect();
    let mut merged = false;
    for op in plan {
        match *op {
            Node::Grade {
                exposure,
                saturation,
            } if exposure.abs() <= 24. && (0.0..=10.).contains(&saturation) => {
                let k = exposure.exp2();
                for p in &mut rgba {
                    let l = p[0] * 0.2126 + p[1] * 0.7152 + p[2] * 0.0722;
                    for c in &mut p[..3] {
                        *c = (l + (*c - l) * saturation) * k;
                    }
                }
            }
            Node::Glow {
                threshold,
                radius,
                strength,
            } if (1..=256).contains(&radius)
                && threshold >= 0.
                && (0.0..=10.).contains(&strength) =>
            {
                let mut light = rgba.clone();
                for p in &mut light {
                    let v = p[0].max(p[1]).max(p[2]);
                    let gain = if v > threshold {
                        strength * (1. - threshold / v)
                    } else {
                        0.
                    };
                    for c in p {
                        *c *= gain;
                    }
                }
                filters::blur(light.as_flattened_mut(), h, w, 4, radius, 0.);
                for (p, l) in rgba.iter_mut().zip(light) {
                    for k in 0..3 {
                        p[k] += l[k];
                    }
                    p[3] = (p[3] + l[3]).min(1.);
                }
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
                for ((p, z), v) in rgba.iter_mut().zip(&mut depth).zip(plane(src, k)) {
                    if v != id as f32 {
                        *p = [0.; 4];
                        *z = 0.;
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
                    .zip(pixels(b))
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
    let space = exr_space(src.space).ok_or(BAD)?;
    let inv = space.matrix.map(|m| {
        let mut a = [[0.; 3]; 3];
        for i in 0..3 {
            for j in 0..3 {
                let at = |s: usize, t: usize| m[(j + s) % 3 * 3 + (i + t) % 3];
                a[i][j] = at(1, 1) * at(2, 2) - at(1, 2) * at(2, 1);
            }
        }
        let det = m[0] * a[0][0] + m[1] * a[1][0] + m[2] * a[2][0];
        a.map(|row| row.map(|v| (v / det) as f32))
    });
    let mut bytes = Vec::with_capacity(w * h * 4);
    for [r, g, b, a] in rgba {
        let rgb = inv.map_or([r, g, b], |m| m.map(|[x, y, z]| r * x + g * y + b * z));
        for v in rgb {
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
// Cryptomatte's specified MurmurHash3_x86_32, seed zero, on UTF-8 names.
fn matte_hash(name: &str) -> u32 {
    fn mix(v: u32) -> u32 {
        v.wrapping_mul(0xcc9e2d51)
            .rotate_left(15)
            .wrapping_mul(0x1b873593)
    }
    let mut h = 0u32;
    let mut blocks = name.as_bytes().chunks_exact(4);
    for block in &mut blocks {
        h ^= mix(uint(block) as u32);
        h = h.rotate_left(13).wrapping_mul(5).wrapping_add(0xe6546b64);
    }
    let tail = blocks.remainder();
    let mut end = [0; 4];
    end[..tail.len()].copy_from_slice(tail);
    h ^= mix(u32::from_le_bytes(end)) ^ name.len() as u32;
    h = (h ^ (h >> 16)).wrapping_mul(0x85ebca6b);
    h = (h ^ (h >> 13)).wrapping_mul(0xc2b2ae35);
    h ^ (h >> 16)
}
fn matte_bits(hash: u32) -> u32 {
    if matches!((hash >> 23) & 255, 0 | 255) {
        hash ^ (1 << 23)
    } else {
        hash
    }
}
fn attribute(w: &mut impl Write, name: &str, ty: &str, data: &[u8]) -> Result<()> {
    write!(w, "{}\0{}\0", name, ty)?;
    w.write_all(&(data.len() as u32).to_le_bytes())?;
    w.write_all(data)?;
    Ok(())
}
fn crypto(src: &Image, mut out: impl Write) -> Result<()> {
    let mut header = vec![118, 47, 49, 1, 2, 0, 0, 0];
    let mut channels = Vec::new();
    let mut ids = Vec::new();
    for (kind, key) in [("CryptoMaterial", "materials"), ("CryptoObject", "objects")] {
        let labels = src.labels[key].as_object().ok_or(BAD)?;
        let mut table = vec![0u32; labels.len() + 1];
        let mut manifest = BTreeMap::new();
        for (id, name) in labels {
            let name = name.as_str().ok_or(BAD)?;
            let hash = matte_hash(name);
            manifest.insert(name, format!("{hash:08x}"));
            let i = id.parse::<usize>()?;
            if i > 1000000 {
                return Err(BAD.into());
            }
            if i >= table.len() {
                table.resize(i + 1, 0);
            }
            table[i] = matte_bits(hash);
        }
        ids.push(table);
        let prefix = format!("cryptomatte/{:07x}/", matte_hash(kind) >> 4);
        for (k, v) in [
            ("name", kind),
            ("hash", "MurmurHash3_32"),
            ("conversion", "uint32_to_float32"),
            ("manifest", &serde_json::to_string(&manifest)?),
        ] {
            attribute(&mut header, &(prefix.clone() + k), "string", v.as_bytes())?;
        }
        for c in ["A", "B", "G", "R"] {
            write!(channels, "{kind}00.{c}\0")?;
            channels.extend([2, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]);
        }
    }
    // Keep every original channel. Insert both RGBA groups after A and B.
    for &(key, kind, value) in &src.attrs {
        if key == "channels" {
            let mut data = value[..36].to_vec();
            data.extend_from_slice(&channels);
            data.extend_from_slice(&value[36..]);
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
                    .copy_from_slice(&(if bits == 0 { 0f32 } else { 1f32 }).to_le_bytes());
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
    if f.metadata()?.len() > 3_300_000_000 {
        return Err(BAD.into());
    }
    let len = usize::try_from(f.metadata()?.len())?;
    let mut data = Vec::new();
    data.try_reserve_exact(len)?;
    f.take(len as u64).read_to_end(&mut data)?;
    Ok(data)
}
pub fn run(first: &Path, second: Option<&Path>) -> Result<()> {
    let plan: Plan = serde_json::from_reader(std::io::stdin().lock())?;
    let data = read(first)?;
    let image = parse(&data)?;
    let out = std::io::BufWriter::new(std::io::stdout().lock());
    match plan.action.as_str() {
        "labels" => serde_json::to_writer(out, &image.labels)?,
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
}
