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
        || !(1..=5).contains(&req.passes.len())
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
    let stride = 8 + w * (28 + usize::from(req.bits) / 2);
    let header_len = len
        .checked_sub(stride * h)
        .filter(|n| *n <= 17 * 1024 * 1024)
        .ok_or(BAD)?;
    let mut header = vec![0; header_len];
    file.read_exact(&mut header)?;
    let image = parse_header(&header, len)?;
    if [image.w, image.h] != req.size || image.step != stride || !image.rows.is_empty() {
        return Err(BAD.into());
    }
    let mut row = vec![0; stride];
    let mut range = [f32::MAX, 0f32];
    if req.passes.contains(&Pass::Depth) {
        for _ in 0..h {
            file.read_exact(&mut row)?;
            for i in 0..w {
                let z = value(&row, image.offset[3] + 4 * i);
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
    let mut hash = Sha256::new();
    hash.update(&header);
    let mut line = Vec::with_capacity(w * 6);
    for y in 0..h {
        file.read_exact(&mut row)?;
        if uint(&row) != y || uint(&row[4..]) != stride - 8 {
            return Err(BAD.into());
        }
        hash.update(&row);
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
    Ok(results)
}
