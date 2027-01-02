//! Reuse the paint correspondence raster for independent channel assets.
//! Pull the same source texel for the composite, masks and editable layers.
//! No conversion through RGBA8 or working-space color is involved.
mod manual;
mod origin;
mod scope;
use super::{decode, edge, Lookup, Result, EMPTY};
use crate::asset_png::{stage_asset, Asset, ASSET_LIMIT};
use crate::document_png::encode_scanlines;
use crate::file_hash::{sha256_reader, valid_sha256};
use serde::Deserialize;
use std::fs::{self, File};
use std::io::{BufReader, BufWriter, Seek, Write};
use std::path::{Path, PathBuf};

#[derive(Deserialize)]
struct Job {
    from: String,
    to: String,
    tile: usize,
    #[serde(rename = "destinationTile")]
    destination: Option<usize>,
    #[serde(default)]
    backgrounds: Vec<String>,
    side: usize,
    margin: usize,
    assets: Vec<String>,
    root: PathBuf,
    #[serde(default)]
    remember: bool,
    #[serde(default, rename = "uvParts")]
    parts: Vec<[usize; 3]>,
    origin: Option<origin::Origin>,
    #[serde(default)]
    groups: Vec<origin::Group>,
    #[serde(default)]
    manual: bool,
    #[serde(default)]
    tangents: bool,
}

fn lookup(
    job: &Job,
    moved: &origin::Moved,
    origin: Option<&origin::Origin>,
) -> Result<Option<Lookup>> {
    let mut source = match origin {
        Some(prior) => decode(&prior.from)?,
        None => moved.src.clone(),
    };
    let mut dest = moved.dst.clone();
    if source.len() != dest.len() {
        return Err("瓦片原图角点数量不符".into());
    }
    let target = job.destination.unwrap_or(job.tile);
    let mut count = 0;
    let mut cost = 0.;
    for i in (0..source.len()).step_by(3) {
        if source[i..i + 3] == dest[i..i + 3] {
            continue;
        }
        for (data, tile) in [(&mut source, job.tile), (&mut dest, target)] {
            let col = ((tile - 1001) % 10) as f64;
            let row = ((tile - 1001) / 10) as f64;
            for j in 0..3 {
                // Lookup expects a lower-left origin. The GLB and tile
                // asset both store rows from the top of the image.
                let [x, y] = data[i + j];
                let uv = [x - col, 1. - y - row];
                if !uv.iter().all(|axis| (0.0..=1.0).contains(axis)) {
                    return Err("只可在同一瓦片内转移贴图".into());
                }
                data[count + j] = uv;
            }
            if edge(data[count], data[count + 1], data[count + 2]).abs() < 1e-18 {
                return Err("存在退化 UV 面，无法可靠转移瓦片贴图".into());
            }
        }
        let [a, b, c] = [dest[count], dest[count + 1], dest[count + 2]];
        let span =
            |k: usize| (a[k].max(b[k]).max(c[k]) - a[k].min(b[k]).min(c[k])) * job.side as f64 + 1.;
        cost += span(0) * span(1);
        count += 3;
    }
    if count == 0 {
        // Returning every selected face to its authored UV uses the original bytes.
        return Ok(None);
    }
    if cost > (job.side * job.side * 64) as f64 {
        return Err("瓦片 UV 过于密集，请分批整理".into());
    }
    let mut map = if let Some(guard) = &moved.guard {
        Lookup::mapped(&source[..count], &dest[..count], job.side, |i, w, p, q| {
            guard.check(i, w, p, q)
        })?
    } else {
        Lookup::new(&source[..count], &dest[..count], job.side)?
    };
    if map.cells.iter().all(|uv| uv[0] == EMPTY) {
        return Err("瓦片上没有可转移的像素，请提高贴图分辨率".into());
    }
    // Keep one texel of bleed for bilinear sampling, only with room for it.
    if job.margin >= 2 {
        bleed(&mut map);
    }
    Ok(Some(map))
}

fn bleed(map: &mut Lookup) {
    let side = map.side;
    let mut previous = vec![[EMPTY; 2]; side];
    let mut current = previous.clone();
    for y in 0..side {
        let row = y * side;
        current.copy_from_slice(&map.cells[row..row + side]);
        for x in 0..side {
            if current[x][0] != EMPTY {
                continue;
            }
            let empty = [EMPTY; 2];
            let left = if x > 0 { current[x - 1] } else { empty };
            let right = if x + 1 < side { current[x + 1] } else { empty };
            let down = if y + 1 < side {
                map.cells[row + side + x]
            } else {
                empty
            };
            if let Some(uv) = [left, right, previous[x], down]
                .into_iter()
                .find(|p| p[0] != EMPTY)
            {
                map.cells[row + x] = uv;
            }
        }
        std::mem::swap(&mut previous, &mut current);
    }
}

fn verified(input: &Path, hash: &str) -> Result<File> {
    let mut file = File::open(input).map_err(|_| "找不到瓦片贴图，请恢复工程素材")?;
    if file.metadata()?.len() > ASSET_LIMIT || sha256_reader(&mut file)? != hash {
        return Err("瓦片贴图已改变，请重新载入".into());
    }
    file.rewind()?;
    Ok(file)
}

// Packed grayscale and indexed masks store samples MSB first with padding
// at the end of *each row*. Move the bits themselves, preserving PLTE and
// tRNS as well as unused samples that share a byte with the edited region.
fn packed_row(map: &Lookup, pixels: &[u8], y: usize, bits: usize, row: &mut [u8]) {
    let per_byte = 8 / bits;
    let mask = (1u8 << bits) - 1;
    let shift = |x: usize| 8 - (x % per_byte + 1) * bits;
    let stride = row.len();

    for x in 0..map.side {
        let Some(src) = map.source(y * map.side + x) else {
            continue;
        };
        let sx = src % map.side;
        let sample = pixels[src / map.side * stride + sx / per_byte] >> shift(sx) & mask;
        let byte = &mut row[x / per_byte];
        *byte = (*byte & !(mask << shift(x))) | (sample << shift(x));
    }
}

fn warp(
    input: &Path,
    hash: &str,
    output: &Path,
    map: &Lookup,
    background: Option<(&Path, &str)>,
) -> Result<()> {
    let file = verified(input, hash)?;
    let mut reader = png::Decoder::new(BufReader::new(file)).read_info()?;
    let mut info = reader.info().clone();
    let side = map.side;
    if info.width as usize != side
        || info.height as usize != side
        || info.animation_control.is_some()
    {
        return Err("请选择尺寸与瓦片相同的单帧 PNG".into());
    }
    let bits = info.bit_depth as usize;
    let stride = info.color_type.samples() * bits / 8;
    let row_bytes = info.raw_row_length() - 1;
    let bytes = row_bytes * side;
    if reader.output_buffer_size() != Some(bytes) {
        return Err("瓦片像素格式无效".into());
    }
    let mut pixels = Vec::new();
    pixels
        .try_reserve_exact(bytes)
        .map_err(|_| "内存不足，请减小瓦片尺寸")?;
    pixels.resize(bytes, 0);
    reader.next_frame(&mut pixels)?;
    reader.finish()?;
    // Keep the destination's unrelated pixels, including packed mask bits.
    // A blank page starts as a copy of the original layer stack.
    let mut backdrop = Vec::new();
    let base = if let Some((path, id)) = background {
        let mut other = png::Decoder::new(BufReader::new(verified(path, id)?)).read_info()?;
        let b = other.info();
        if b.width != info.width
            || b.height != info.height
            || b.color_type != info.color_type
            || b.bit_depth != info.bit_depth
            || b.trns != info.trns
            || b.palette != info.palette
            || b.animation_control.is_some()
            || other.output_buffer_size() != Some(bytes)
        {
            return Err("目标瓦片像素格式不同，请选择空白瓦片".into());
        }
        backdrop
            .try_reserve_exact(bytes)
            .map_err(|_| "目标瓦片内存不足")?;
        backdrop.resize(bytes, 0);
        other.next_frame(&mut backdrop)?;
        other.finish()?;
        &backdrop
    } else {
        &pixels
    };
    info.interlaced = false;
    let mut stream = BufWriter::new(File::create_new(output)?);
    let mut row = vec![0; row_bytes];
    encode_scanlines(info, &mut stream, |dest| {
        for y in 0..side {
            if bits < 8 {
                row.copy_from_slice(&base[y * row_bytes..(y + 1) * row_bytes]);
                packed_row(map, &pixels, y, bits, &mut row);
                dest.write_all(&row)?;
                continue;
            }
            for (x, pixel) in row.chunks_exact_mut(stride).enumerate() {
                let i = y * side + x;
                // Preserve unrelated chart pixels and all unused artwork.
                let (data, offset) = map.source(i).map_or((base, i), |src| (&pixels, src));
                let start = offset * stride;
                pixel.copy_from_slice(&data[start..start + stride]);
            }
            dest.write_all(&row)?;
        }
        Ok(())
    })?;
    stream.flush()?;
    Ok(())
}

pub fn prepare_uv_tile(config: &Path) -> Result<Vec<Asset>> {
    let mut job: Job = serde_json::from_slice(&fs::read(config)?)?;
    if !(1001..=1999).contains(&job.tile)
        || !matches!(job.side, 512 | 1024 | 2048 | 4096 | 8192)
        || !(1..=128).contains(&job.margin)
        || job.manual && job.margin != 1
    {
        return Err("瓦片编号、间距或分辨率无效".into());
    }
    if job.assets.is_empty() || job.assets.iter().any(|id| !valid_sha256(id)) {
        return Err("瓦片素材登记无效".into());
    }
    if let Some(target) = job.destination {
        if !(1001..=1999).contains(&target)
            || target == job.tile
            || !job.manual
            || job.remember
            || job.origin.is_some()
            || !job.groups.is_empty()
            || !job.backgrounds.is_empty()
                && (job.backgrounds.len() != job.assets.len()
                    || job.backgrounds.iter().any(|id| !valid_sha256(id)))
        {
            return Err("跨瓦片转移参数无效".into());
        }
    } else if !job.backgrounds.is_empty() {
        return Err("缺少目标瓦片".into());
    }
    let moved = origin::compact(&job)?;
    let batch = !job.groups.is_empty();
    let groups = origin::groups(&mut job, &moved)?;
    let dir = config.parent().ok_or("临时目录无效")?;
    let stage = dir.join("prepared");
    fs::create_dir(&stage)?;
    let mut scratch = vec![0; 64 * 1024];
    let mut records = Vec::new();
    let mut restored_layout = None;
    let mut output = Vec::with_capacity(job.assets.len());
    // Newly painted channels may start at a later UV than untouched masks.
    // Build one lookup at a time so peak memory is independent of group count.
    for group in groups {
        let map = lookup(&job, &moved, group.origin.as_ref())?;
        for (j, &i) in group.indices.iter().enumerate() {
            let latest = &job.assets[i];
            let id = group.origin.as_ref().map_or(latest, |r| &r.assets[j]);
            if latest != id {
                verified(&job.root.join(format!("paint-{latest}.png")), latest)?;
            }
            let input = job.root.join(format!("paint-{id}.png"));
            let asset = if let Some(map) = &map {
                let file = dir.join(format!("uv-{i}.png"));
                let background = job
                    .backgrounds
                    .get(i)
                    .map(|s| (job.root.join(format!("paint-{s}.png")), s.as_str()));
                warp(
                    &input,
                    id,
                    &file,
                    map,
                    background.as_ref().map(|(p, s)| (p.as_path(), *s)),
                )?;
                stage_asset(&file, &stage, &mut scratch)?
            } else {
                verified(&input, id)?;
                Asset {
                    id: id.clone(),
                    width: job.side as u32,
                    height: job.side as u32,
                }
            };
            output.push((i, asset));
        }
        if job.remember {
            records.push(if map.is_some() {
                Some(group.record(&job, &moved)?)
            } else {
                group.residual(&job, &moved, &mut restored_layout)?
            });
        }
    }
    if job.remember {
        let file = File::create_new(dir.join("origin.json"))?;
        if batch {
            serde_json::to_writer(file, &records)?
        } else {
            serde_json::to_writer(file, &records[0])?
        };
    }
    output.sort_unstable_by_key(|row| row.0);
    Ok(output.into_iter().map(|(_, asset)| asset).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::document_png::encode;
    use crate::file_hash::file_sha256;

    #[test]
    fn grayscale16_samples_retain_low_bytes_and_unrelated_texels() -> Result<()> {
        let dir = std::env::temp_dir().join(format!("arachne-uv-tile-{}", std::process::id()));
        fs::create_dir(&dir)?;
        let input = dir.join("input.png");
        let output = dir.join("output.png");
        let mut info = png::Info::with_size(2, 2);
        info.color_type = png::ColorType::Grayscale;
        info.bit_depth = png::BitDepth::Sixteen;
        let rows = [[0, 37, 1, 62], [123, 43, 255, 12]];
        fs::write(&input, encode(info, false, |i| &rows[i])?)?;
        let mut map = Lookup {
            side: 2,
            cells: vec![[EMPTY; 2]; 4],
        };
        map.cells[0] = [49152, 16384];
        warp(&input, &file_sha256(&input)?, &output, &map, None)?;
        let mut reader = png::Decoder::new(BufReader::new(File::open(&output)?)).read_info()?;
        let mut bytes = [0; 8];
        let meta = reader.next_frame(&mut bytes)?;
        assert_eq!(meta.bit_depth, png::BitDepth::Sixteen);
        assert_eq!(bytes, [255, 12, 1, 62, 123, 43, 255, 12]);
        drop(reader);
        fs::remove_dir_all(dir)?;
        Ok(())
    }

    #[test]
    fn packed_mask_preserves_neighbors_transparency_and_row_padding() -> Result<()> {
        use png::{BitDepth, ColorType};
        let dir = std::env::temp_dir().join(format!("arachne-uv-packed-{}", std::process::id()));
        fs::create_dir(&dir)?;
        let mut map = Lookup {
            side: 3,
            cells: vec![[EMPTY; 2]; 9],
        };
        map.cells[0] = [EMPTY - 1, 0]; // sample the far corner, retain the second pixel
        for depth in [BitDepth::One, BitDepth::Two, BitDepth::Four] {
            for color in [ColorType::Grayscale, ColorType::Indexed] {
                let input = dir.join("source.png");
                let output = dir.join(format!("{depth:?}-{color:?}.png"));
                let mut info = png::Info::with_size(3, 3);
                info.color_type = color;
                info.bit_depth = depth;
                if color == ColorType::Indexed {
                    info.palette = Some(vec![20, 30, 40, 200, 255, 211].into());
                    info.trns = Some(vec![0, 100].into());
                }
                let bits = depth as usize;
                let stride = (bits * 3).div_ceil(8);
                let mut rows = vec![vec![0; stride]; 3];
                rows[0][0] = 1 << (8 - 2 * bits);
                rows[2][2 * bits / 8] = 1 << (8 - bits - 2 * bits % 8);
                fs::write(&input, encode(info.clone(), false, |i| &rows[i])?)?;
                warp(&input, &file_sha256(&input)?, &output, &map, None)?;
                let mut png = png::Decoder::new(BufReader::new(File::open(output)?)).read_info()?;
                assert_eq!(png.info().palette, info.palette);
                assert_eq!(png.info().trns, info.trns);
                let mut result = vec![0; stride * 3];
                let meta = png.next_frame(&mut result)?;
                assert_eq!((meta.color_type, meta.bit_depth), (color, depth));
                rows[0][0] |= 1 << (8 - bits);
                assert_eq!(result, rows.concat());
            }
        }
        fs::remove_dir_all(dir)?;
        Ok(())
    }

    #[test]
    fn one_texel_bleed_does_not_flood_the_next_island_or_wrap_a_row() {
        let mut map = Lookup {
            side: 5,
            cells: vec![[EMPTY; 2]; 25],
        };
        map.cells[9] = [2, 3];
        bleed(&mut map);
        let filled: Vec<_> = map
            .cells
            .iter()
            .enumerate()
            .filter_map(|(i, v)| (*v == [2, 3]).then_some(i))
            .collect();
        assert_eq!(filled, [4, 8, 9, 14]);
    }
}
