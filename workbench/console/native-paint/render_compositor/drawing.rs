//! Extract only the auxiliary planes present in our sealed EXR. The original
//! file remains authoritative for HDR, signed normals and absolute distances.
use super::{parse_header, uint, Image, Result, BAD};
use crate::asset_png::stage_asset;
use crate::file_hash::digest_hex;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{BufWriter, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
};

#[derive(Deserialize)]
struct Request {
    source: PathBuf,
    sha256: String,
    size: [usize; 2],
    bits: u8,
    passes: Vec<Pass>,
    #[serde(default)]
    picks: Vec<Pick>,
}

#[derive(Clone, Copy, Deserialize, serde::Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Pass {
    Normal,
    Depth,
    Shadow,
    Object,
    Material,
}

#[derive(Clone, Copy, Deserialize, serde::Serialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Object,
    Material,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Pick {
    kind: Kind,
    id: Option<u32>,
    name: Option<String>,
}

struct Mask<'a> {
    kind: Kind,
    id: u32,
    name: &'a str,
    unique: bool,
}

impl Pick {
    fn resolve<'a>(&self, labels: &'a Value) -> Result<Mask<'a>> {
        let table = labels[match self.kind {
            Kind::Object => "objects",
            Kind::Material => "materials",
        }]
        .as_object()
        .ok_or(BAD)?;
        let (id, name) = match (&self.name, self.id) {
            (Some(name), None) if !name.is_empty() => {
                let mut matches = table.iter().filter(|(_, v)| v.as_str() == Some(name));
                let (key, value) = matches
                    .next()
                    .ok_or("当前帧找不到同名目标，请重新选择物体或材质")?;
                if matches.next().is_some() {
                    return Err("存在多个同名目标，请按本帧 ID 选择".into());
                }
                (key.parse()?, value.as_str().ok_or(BAD)?)
            }
            (None, Some(id)) => (
                id,
                table
                    .get(&id.to_string())
                    .and_then(Value::as_str)
                    .ok_or("当前帧没有这个 ID")?,
            ),
            _ => return Err("请选择物体或材质的名称或 ID".into()),
        };
        if !(1..=16_777_215).contains(&id) || name.len() > 1024 {
            return Err("目标编号或名称超出范围".into());
        }
        let unique = !name.is_empty()
            && table
                .values()
                .filter(|v| v.as_str() == Some(name))
                .take(2)
                .count()
                == 1;
        Ok(Mask {
            kind: self.kind,
            id,
            name,
            unique,
        })
    }
}

// Route one ID lookup per pixel per requested channel, regardless of the
// number of masks. Two short sorted tables also handle sparse 24-bit IDs.
#[derive(Default)]
struct PickRows {
    objects: Vec<(u32, usize)>,
    materials: Vec<(u32, usize)>,
    pixels: Vec<Vec<u8>>,
    hits: Vec<usize>,
}

impl PickRows {
    fn add(&mut self, mask: &Mask, width: usize) -> Result<()> {
        let table = match mask.kind {
            Kind::Object => &mut self.objects,
            Kind::Material => &mut self.materials,
        };
        let Err(at) = table.binary_search_by_key(&mask.id, |pair| pair.0) else {
            return Err("同一个目标重复选择，请检查名称与 ID".into());
        };
        table.insert(at, (mask.id, self.pixels.len()));
        self.pixels.push(vec![0; width * 4]);
        self.hits.push(0);
        Ok(())
    }

    fn sample(&mut self, image: &Image, row: &[u8]) {
        // Preserve white luminance even on transparent pixels. Copy a
        // constant row template instead of allocating a frame per target.
        for line in &mut self.pixels {
            for pixel in line.chunks_exact_mut(4) {
                pixel.copy_from_slice(&[255, 255, 0, 0]);
            }
        }
        let stride = if image.half { 2 } else { 4 };
        for (table, offset) in [
            (&self.objects, image.offset[4]),
            (&self.materials, image.offset[5]),
        ] {
            if table.is_empty() {
                continue;
            }
            for x in 0..image.w {
                let id = value(row, offset + x * 4);
                // Fractional or malformed IDs must never alias a real object.
                let key = id as u32;
                if key == 0 || key as f32 != id {
                    continue;
                }
                if let Ok(i) = table.binary_search_by_key(&key, |pair| pair.0) {
                    let alpha = super::sample(row, image.offset[8] + x * stride, image.half);
                    let alpha = (alpha.clamp(0., 1.).min(super::coverage(row, image, x)) * 65535.)
                        .round() as u16;
                    self.hits[table[i].1] += usize::from(alpha > 0);
                    let line = &mut self.pixels[table[i].1];
                    line[4 * x + 2..4 * x + 4].copy_from_slice(&alpha.to_be_bytes());
                }
            }
        }
    }
}

fn value(row: &[u8], offset: usize) -> f32 {
    f32::from_bits(uint(&row[offset..]) as u32)
}

fn sample(pass: Pass, image: &Image, row: &[u8], x: usize, range: [f32; 2]) -> Result<[u16; 3]> {
    let get = |k: usize| value(row, image.offset[k] + 4 * x);
    let normalized = |v: f32| (v.clamp(0., 1.) * 65535.).round() as u16;
    let gray = |v| [normalized(v); 3];
    Ok(match pass {
        Pass::Normal if get(3) <= 0. => [0; 3],
        Pass::Normal => [0, 1, 2].map(|k| normalized(get(k) * 0.5 + 0.5)),
        Pass::Depth => {
            let z = get(3);
            let [near, far] = range;
            // Reserve black for the background, even at the furthest hit.
            if z <= 0. {
                [0; 3]
            } else if far <= near {
                [65535; 3]
            } else {
                [1 + (((far - z) / (far - near)).clamp(0., 1.) * 65534.).round() as u16; 3]
            }
        }
        Pass::Shadow => gray(get(6)),
        Pass::Object | Pass::Material => {
            let id = get(if pass == Pass::Object { 4 } else { 5 });
            if !(0.0..=16777215.).contains(&id) || id.fract() != 0. {
                return Err(BAD.into());
            }
            // Odd multiplication permutes the 24-bit ID space without
            // collisions. Zero remains black for the unassigned background.
            let color = (id as u32).wrapping_mul(0x9e3779);
            [16, 8, 0].map(|shift| ((color >> shift) & 255) as u16 * 257)
        }
    })
}

pub fn prepare(config: &Path) -> Result<Vec<Value>> {
    let req: Request = serde_json::from_slice(&fs::read(config)?)?;
    let [w, h] = req.size;
    if !matches!(req.bits, 16 | 32)
        || w.min(h) == 0
        || w.max(h) > 8192
        || (req.passes.is_empty() && req.picks.is_empty())
        || req.passes.len() > 5
        || req.picks.len() > 64
        || req
            .passes
            .iter()
            .enumerate()
            .any(|(i, p)| req.passes[..i].contains(p))
        || req.source.file_name() != Some("render.exr".as_ref())
        || !fs::symlink_metadata(&req.source)?.is_file()
    {
        return Err(BAD.into());
    }
    let mut file = File::open(&req.source)?;
    let len = usize::try_from(file.metadata()?.len())?;
    // Try the shorter header first. Older files omit the coverage plane.
    // Validate the actual channel layout and row offsets before streaming.
    let mut header = Vec::new();
    let mut candidates = [32, 28].into_iter().filter_map(|aux| {
        let stride = 8 + w * (aux + usize::from(req.bits) / 2);
        len.checked_sub(stride * h)
            .filter(|n| *n <= 17 * 1024 * 1024)
            .map(|n| (stride, n))
    });
    let (image, stride, header_len) = loop {
        let (stride, n) = candidates.next().ok_or(BAD)?;
        let previous = header.len();
        header.resize(n, 0);
        file.read_exact(&mut header[previous..])?;
        if let Ok(image) = parse_header(&header, len) {
            if [image.w, image.h] == req.size
                && image.step == stride
                && image.rows.is_empty()
                && image.half == (req.bits == 16)
            {
                break (image, stride, n);
            }
        }
    };
    let mut row = vec![0; stride];
    let mut range = [f32::MAX, 0f32];
    if req.passes.contains(&Pass::Depth) {
        // Range normalization only needs the Z plane. Skip the remaining
        // interleaved words per pixel on the preliminary pass.
        for y in 0..h {
            let offset = header_len + y * stride + image.offset[3];
            file.seek(SeekFrom::Start(offset as u64))?;
            file.read_exact(&mut row[..4 * w])?;
            for i in 0..w {
                let z = value(&row, 4 * i);
                if z > 0. {
                    range = [range[0].min(z), range[1].max(z)];
                }
            }
        }
        file.seek(SeekFrom::Start(header_len as u64))?;
        if range[1] == 0. {
            range = [0.; 2];
        }
    }
    let folder = config.parent().ok_or(BAD)?;
    let mut streams = Vec::new();
    for (i, &pass) in req.passes.iter().enumerate() {
        let path = folder.join(format!("pass-{i}.png"));
        let out = BufWriter::new(File::create_new(&path)?);
        let mut encoder = png::Encoder::new(out, w as u32, h as u32);
        let gray = matches!(pass, Pass::Depth | Pass::Shadow);
        encoder.set_color(if gray {
            png::ColorType::Grayscale
        } else {
            png::ColorType::Rgb
        });
        encoder.set_depth(png::BitDepth::Sixteen);
        // Non-color data: never apply the beauty view transform or sRGB OETF.
        encoder.set_source_gamma(png::ScaledFloat::new(1.));
        encoder.set_compression(png::Compression::Fast);
        streams.push((
            pass,
            path,
            if gray { 1 } else { 3 },
            encoder.write_header()?.into_stream_writer()?,
        ));
    }
    let mut masks = Vec::new();
    let mut masks_by_id = PickRows::default();
    for (i, pick) in req.picks.iter().enumerate() {
        let mask = pick.resolve(&image.labels)?;
        masks_by_id.add(&mask, w)?;
        let path = config.with_extension(format!("pick-{i}.png"));
        let mut encoder =
            png::Encoder::new(BufWriter::new(File::create_new(&path)?), w as u32, h as u32);
        encoder.set_color(png::ColorType::GrayscaleAlpha);
        encoder.set_depth(png::BitDepth::Sixteen);
        encoder.set_compression(png::Compression::Fast);
        masks.push((mask, path, encoder.write_header()?.into_stream_writer()?));
    }
    let mut hash = Sha256::new();
    hash.update(&header);
    let mut line = Vec::with_capacity(w * 6);
    for y in 0..h {
        file.read_exact(&mut row)?;
        if uint(&row) != y || uint(&row[4..]) != stride - 8 {
            return Err(BAD.into());
        }
        hash.update(&row);
        if !masks.is_empty() {
            masks_by_id.sample(&image, &row);
            for ((_, _, stream), pixels) in masks.iter_mut().zip(&masks_by_id.pixels) {
                stream.write_all(pixels)?;
            }
        }
        for (pass, _, channels, stream) in &mut streams {
            line.clear();
            for x in 0..w {
                let rgb = sample(*pass, &image, &row, x, range)?;
                for c in &rgb[..*channels] {
                    line.extend_from_slice(&c.to_be_bytes());
                }
            }
            stream.write_all(&line)?;
        }
    }
    if digest_hex(hash.finalize()) != req.sha256 || file.read(&mut [0])? != 0 {
        return Err("多层 EXR 已变化，请重新渲染".into());
    }
    let mut results = Vec::new();
    let mut scratch = vec![0; 64 * 1024];
    for (pass, path, _, stream) in streams {
        stream.finish()?;
        let mut asset =
            serde_json::to_value(stage_asset(&path, &folder.join("prepared"), &mut scratch)?)?;
        asset["pass"] = json!(pass);
        if pass == Pass::Depth {
            asset["depthRange"] = json!(range);
        }
        results.push(asset);
    }
    for (i, (mask, path, stream)) in masks.into_iter().enumerate() {
        stream.finish()?;
        let mut asset =
            serde_json::to_value(stage_asset(&path, &folder.join("prepared"), &mut scratch)?)?;
        asset["pass"] = json!(format!("pick-{i}"));
        asset["selection"] = json!({"name":mask.name,"kind":mask.kind,"id":mask.id,"unique":mask.unique,"pixels":masks_by_id.hits[i]});
        results.push(asset);
    }
    Ok(results)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn link_uses_names_across_reordered_ids_and_rejects_ambiguity() {
        let by_name = Pick {
            kind: Kind::Material,
            name: Some("paint".into()),
            id: None,
        };
        let by_id = Pick {
            kind: Kind::Material,
            name: None,
            id: Some(1),
        };
        let frame = json!({"materials":{"1":"paint","2":"metal"}});
        assert_eq!(by_name.resolve(&frame).unwrap().id, 1);
        let mut batch = PickRows::default();
        batch.add(&by_name.resolve(&frame).unwrap(), 8).unwrap();
        assert!(batch.add(&by_id.resolve(&frame).unwrap(), 8).is_err());
        let next = json!({"materials":{"2":"paint","1":"metal"}});
        assert_eq!(by_name.resolve(&next).unwrap().id, 2);
        assert_eq!(by_id.resolve(&next).unwrap().name, "metal");
        let duplicate = json!({"materials":{"2":"paint","1":"paint"}});
        assert!(by_name.resolve(&duplicate).is_err());
        assert!(!by_id.resolve(&duplicate).unwrap().unique);
        assert!(by_name
            .resolve(&json!({"materials":{"1":"metal"}}))
            .is_err());
    }
}
