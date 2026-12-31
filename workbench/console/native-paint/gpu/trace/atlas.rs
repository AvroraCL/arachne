//! Lossless 8x8 pages. Solid pages fit in one word. Never allocate
//! a full RGBA atlas for mostly uniform 4K scalar maps.
use super::*;
use std::collections::HashMap;

#[allow(dead_code)]
#[path = "../../uv-selection-wasm/src/render_texture_atlas.rs"]
mod planner;

// Only material bindings use this bit. Page tags inside a texture are local
// to the page table. MAX is far below the high bit of an atlas address.
const CANVAS_TRANSFER: u32 = 1 << 31;
const SIDE: usize = 8;
const MAX: usize = 128 * 1024 * 1024 / 4;
const CHANNELS: [&str; 6] = ["color", "metallic", "roughness", "emission", "normal", "ao"];
pub(super) struct Atlas {
    pub words: Vec<u32>,
    pub slots: HashMap<String, usize>,
    pub count: usize,
    pub canvas_maps: usize,
    project: bool,
}

fn decode(path: &str) -> Result<(Vec<u32>, bool)> {
    let reader = crate::document_png::open_raster(path)?;
    let info = reader.info();
    let linear = info.srgb.is_none() && info.gama_chunk.is_some_and(|g| g.into_scaled() == 100_000);
    Ok((pack(reader)?, linear))
}

// The workbench's resizeTexture draws tagged linear PNGs through a
// color-managed canvas only for reduced layers. Match its material response
// without reducing native resolution or changing any source pixels.
fn canvas_transfers(input: &Value, sizes: &[[u32; 2]], linear: &[bool]) -> Result<Vec<bool>> {
    let Some(memory) = input["referenceMemoryMiB"].as_u64() else {
        return Ok(vec![false; sizes.len()]);
    };
    if !linear.contains(&true) {
        return Ok(vec![false; sizes.len()]);
    }
    let settings = &input["settings"];
    let plan = planner::process(&serde_json::to_vec(&json!({
        "sizes": sizes,
        "limits": {"pack":true,"maxEdge":8192,"maxLayers":sizes.len(),
            "width":settings["width"],"height":settings["height"],
            "software":false,"memoryMiB":memory}
    }))?)?;
    Ok(sizes
        .iter()
        .zip(plan.layers)
        .zip(linear)
        .map(|((size, layer), tagged)| *tagged && size.map(u64::from) != layer)
        .collect())
}

fn pack<R: std::io::BufRead + std::io::Seek>(mut reader: png::Reader<R>) -> Result<Vec<u32>> {
    let (fmt, bits) = reader.output_color_type();
    let (w, h) = (reader.info().width as usize, reader.info().height as usize);
    if w > 8192 || h > 8192 || bits != png::BitDepth::Eight {
        return Err("原生渲染需要 8 位、最大 8K 贴图".into());
    }
    if reader.info().interlaced {
        return Err("interlaced texture input is unsupported".into());
    }
    let stride = fmt.samples();
    let columns = w.div_ceil(SIDE);
    let entries = columns * h.div_ceil(SIDE);
    let mut words = vec![0; entries + 2];
    words[0] = w as u32;
    words[1] = h as u32;
    let mut band = vec![0u8; SIDE * w * stride];
    for row in (0..h).step_by(SIDE) {
        let height = (h - row).min(SIDE);
        for y in 0..height {
            let line = reader.next_row()?.ok_or("truncated texture")?;
            band[y * w * stride..(y + 1) * w * stride].copy_from_slice(line.data());
        }
        for x in (0..w).step_by(SIDE) {
            let width = (w - x).min(SIDE);
            let offset = 2 + (row / SIDE) * columns + x / SIDE;
            let line = |y: usize| &band[(y * w + x) * stride..(y * w + x + width) * stride];
            let first = line(0);
            let pixel = |p: &[u8]| {
                if stride <= 2 {
                    u32::from(p[0]) * 0x010101
                } else {
                    u32::from_le_bytes([p[0], p[1], p[2], 0])
                }
            };
            if first[stride..] == first[..first.len() - stride]
                && (1..height).all(|y| line(y) == first)
            {
                words[offset] = 0x80000000 | pixel(first);
                continue;
            }
            if stride == 1 {
                if words.len() + SIDE * SIDE / 4 > MAX {
                    return Err("纹理页超出存储预算".into());
                }
                let start = words.len();
                words[offset] = 0x40000000 | start as u32;
                words.resize(start + SIDE * SIDE / 4, 0);
                let packed = bytemuck::cast_slice_mut::<u32, u8>(&mut words[start..]);
                for y in 0..height {
                    packed[y * SIDE..y * SIDE + width].copy_from_slice(line(y));
                }
                #[cfg(target_endian = "big")]
                for w in &mut words[start..] {
                    *w = w.swap_bytes();
                }
                continue;
            }
            if words.len() + SIDE * SIDE > MAX {
                return Err("纹理页超出存储预算".into());
            }
            let start = words.len();
            words[offset] = start as u32;
            words.resize(start + SIDE * SIDE, 0);
            for y in 0..height {
                for (i, p) in line(y).chunks_exact(stride).enumerate() {
                    words[start + y * SIDE + i] = pixel(p);
                }
            }
        }
    }
    reader.finish()?;
    Ok(words)
}
impl Atlas {
    // Studio previews intentionally use factors only. Project jobs must
    // never silently turn an embedded texture into a uniform material.
    pub fn check_material(&self, mat: &Value, slot: usize) -> Result<()> {
        if !self.project {
            return Ok(());
        }
        let name = mat["name"].as_str().unwrap_or("GLB");
        if mat["alphaMode"].as_str().unwrap_or("OPAQUE") != "OPAQUE"
            || mat["extensions"].as_object().is_some_and(|e| !e.is_empty())
        {
            return Err(format!("材质 {name} 的透明度或扩展需要默认渲染器").into());
        }
        let pbr = &mat["pbrMetallicRoughness"];
        let sources = [
            &pbr["baseColorTexture"],
            &pbr["metallicRoughnessTexture"],
            &pbr["metallicRoughnessTexture"],
            &mat["emissiveTexture"],
            &mat["normalTexture"],
            &mat["occlusionTexture"],
        ];
        for (i, source) in sources.iter().enumerate() {
            if !source.is_null() && (slot == 0 || self.words[slot + i] == 0) {
                return Err(
                    format!("材质 {name} 的内嵌贴图 {} 需要默认渲染器", CHANNELS[i]).into(),
                );
            }
        }
        Ok(())
    }

    pub fn new(input: &Value, files: &Value) -> Result<Self> {
        let mut words = vec![0];
        let mut slots = HashMap::new();
        let mut paths = Vec::<&str>::new();
        let mut binds = Vec::new();
        let mut add = |name: &str, maps: &Value| -> Result<()> {
            let base = words.len();
            slots.insert(name.to_string(), base);
            words.resize(base + CHANNELS.len(), 0);
            for (key, url) in maps.as_object().ok_or("invalid texture bindings")? {
                let c = CHANNELS
                    .iter()
                    .position(|ch| *ch == key)
                    .ok_or("该贴图通道需要默认渲染器")?;
                let path = files[url.as_str().ok_or("invalid texture route")?]
                    .as_str()
                    .ok_or("missing frozen texture")?;
                let idx = paths.iter().position(|p| *p == path).unwrap_or_else(|| {
                    paths.push(path);
                    paths.len() - 1
                });
                binds.push((
                    base + c,
                    idx,
                    matches!(key.as_str(), "roughness" | "metallic"),
                ));
            }
            Ok(())
        };
        if let Some(name) = input["material"].as_str() {
            add(name, &input["maps"])?;
        }
        if let Some(maps) = input["textureSets"].as_object() {
            for (name, stack) in maps {
                add(name, stack)?;
            }
        }
        let mut offsets = Vec::new();
        let mut sizes = Vec::new();
        let mut linear = Vec::new();
        let parallel = std::thread::available_parallelism()
            .map_or(1, |n| n.get())
            .min(4);
        for batch in paths.chunks(parallel) {
            std::thread::scope(|scope| -> Result<()> {
                let jobs: Vec<_> = batch
                    .iter()
                    .map(|p| scope.spawn(move || decode(p).map_err(|e| e.to_string())))
                    .collect();
                for job in jobs {
                    let (map, tagged) = job.join().map_err(|_| "texture worker failed")??;
                    if words.len() + map.len() > MAX {
                        return Err("纹理页超出 128 MiB，请使用默认渲染器".into());
                    }
                    sizes.push([map[0], map[1]]);
                    linear.push(tagged);
                    offsets.push(words.len() as u32);
                    words.extend(map);
                }
                Ok(())
            })?;
        }
        let transfer = canvas_transfers(input, &sizes, &linear)?;
        let mut canvas_maps = 0;
        for (address, index, scalar) in binds {
            words[address] = offsets[index];
            if scalar && transfer[index] {
                canvas_maps += 1;
                words[address] |= CANVAS_TRANSFER;
            }
        }
        Ok(Self {
            words,
            slots,
            count: offsets.len(),
            canvas_maps,
            project: !files.is_null(),
        })
    }
}

#[test]
fn packed_pages_preserve_scalar_color_and_odd_edges() {
    for (format, stride) in [(png::ColorType::Grayscale, 1), (png::ColorType::Rgb, 3)] {
        let (w, h) = (19, 11);
        let mut pixels = vec![72u8; w * h * stride];
        for y in 0..h {
            for x in 8..w {
                for c in 0..stride {
                    pixels[(y * w + x) * stride + c] = (x + 37 * y + c * 55) as u8;
                }
            }
        }
        let mut png = Vec::new();
        let mut encoder = png::Encoder::new(&mut png, w as u32, h as u32);
        encoder.set_color(format);
        encoder
            .write_header()
            .unwrap()
            .write_image_data(&pixels)
            .unwrap();
        let words =
            pack(crate::document_png::open_png(std::io::Cursor::new(png)).unwrap()).unwrap();
        assert_eq!(words[2], 0x80484848);
        for y in 0..h {
            for x in 0..w {
                let page = words[2 + y / 8 * 3 + x / 8];
                let i = y % 8 * 8 + x % 8;
                let start = (page & 0x3fffffff) as usize;
                let rgb = match page >> 30 {
                    2 => page,
                    1 => ((words[start + i / 4] >> (i % 4 * 8)) & 255) * 0x010101,
                    0 => words[start + i],
                    _ => unreachable!(),
                };
                for c in 0..stride {
                    assert_eq!(rgb.to_le_bytes()[c], pixels[(y * w + x) * stride + c]);
                }
            }
        }
    }
}

#[test]
fn project_requires_coverage_of_embedded_channels() {
    let mat = json!({"pbrMetallicRoughness":{"metallicRoughnessTexture":{"index":0}}});
    let mut atlas = Atlas::new(&Value::Null, &json!({})).unwrap();
    assert!(atlas.check_material(&mat, 0).is_err());
    atlas.words.extend([0, 7, 0, 0, 0, 0]);
    assert!(atlas.check_material(&mat, 1).is_err());
    atlas.words[3] = 8;
    assert!(atlas.check_material(&mat, 1).is_ok());
    assert!(atlas
        .check_material(&json!({"alphaMode":"MASK"}), 0)
        .is_err());
    let preview = Atlas::new(&Value::Null, &Value::Null).unwrap();
    assert!(preview.check_material(&mat, 0).is_ok());
}

#[test]
fn transfer_follows_reference_resize_and_png_tag() {
    let mut input = json!({"settings":{"width":512,"height":384},"referenceMemoryMiB":6144});
    let sizes = [
        [4096, 4096],
        [4096, 4096],
        [64, 64],
        [4096, 4096],
        [4096, 4096],
    ];
    let tagged = [true, false, true, true, true];
    assert_eq!(
        canvas_transfers(&input, &sizes, &tagged).unwrap(),
        [true, false, false, true, true]
    );
    input["referenceMemoryMiB"] = json!(24576);
    assert_eq!(
        canvas_transfers(&input, &sizes, &tagged).unwrap(),
        [false; 5]
    );
    input["referenceMemoryMiB"] = Value::Null;
    assert_eq!(
        canvas_transfers(&input, &[[4096, 4096]; 25], &[true; 25]).unwrap(),
        [false; 25]
    );
}
