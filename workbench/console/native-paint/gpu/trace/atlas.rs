//! Lossless 8x8 pages. Solid pages fit in one word. Never allocate
//! a full RGBA atlas for mostly uniform 4K scalar maps.
mod embedded;
use super::*;
use std::{
    collections::HashMap,
    sync::{atomic::AtomicUsize, Mutex},
};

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
    bindings: Vec<u32>,
    pages: Vec<PackedMap>,
    pub slots: HashMap<String, usize>,
    pub canvas_maps: usize,
    project: bool,
}

#[derive(Default)]
struct PackedMap {
    words: Vec<u32>,
    linear: bool,
}

// Charge the shared GPU limit while decoding, not after allocating a complete
// atlas per worker. Each worker can overshoot by at most one 8-pixel band.
struct PageBudget(AtomicUsize);

impl PageBudget {
    fn add(&self, count: usize) -> Result<()> {
        if count != 0 && self.0.fetch_add(count, Ordering::Relaxed) + count > MAX {
            return Err("纹理页超出 128 MiB，请使用默认渲染器".into());
        }
        Ok(())
    }
}

fn decode(path: &str, budget: &PageBudget) -> Result<PackedMap> {
    let reader = crate::document_png::open_raster(path)?;
    let info = reader.info();
    let linear = info.srgb.is_none() && info.gama_chunk.is_some_and(|g| g.into_scaled() == 100_000);
    Ok(PackedMap {
        words: pack(reader, budget)?,
        linear,
    })
}

// Keep the results in binding order while distributing the next PNG as soon
// as a worker finishes. Never wait for a complete batch of decoders.
fn load_maps(paths: &[&str], header_words: usize) -> Result<Vec<PackedMap>> {
    let budget = PageBudget(AtomicUsize::new(0));
    budget.add(header_words)?;
    if paths.is_empty() {
        return Ok(Vec::new());
    }
    let workers = std::thread::available_parallelism()
        .map_or(1, |n| n.get())
        .min(8)
        .min(paths.len());
    let mut maps: Vec<_> = (0..paths.len()).map(|_| PackedMap::default()).collect();
    let queue = Mutex::new(paths.iter().zip(&mut maps));
    let worker = || -> std::result::Result<(), String> {
        loop {
            let Some((path, dst)) = queue.lock().map_err(|_| "texture worker failed")?.next()
            else {
                return Ok(());
            };
            *dst = decode(path, &budget).map_err(|e| e.to_string())?;
        }
    };
    std::thread::scope(|scope| -> Result<()> {
        let mut jobs = Vec::new();
        for _ in 1..workers {
            // When the host cannot spawn a worker, the caller can drain the queue.
            let Ok(job) = std::thread::Builder::new().spawn_scoped(scope, worker) else {
                break;
            };
            jobs.push(job);
        }
        let mut result = worker();
        for job in jobs {
            result = result.and(job.join().map_err(|_| "texture worker failed")?);
        }
        result?;
        Ok(())
    })?;
    Ok(maps)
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
    // The browser planner reserves a full frame. Match existing canvas
    // transfers when possible, but never charge a tiled dispatch for rows
    // that are not resident on the device.
    let width = settings["width"].as_u64().ok_or("missing frame width")?;
    let height = settings["height"].as_u64().ok_or("missing frame height")?;
    let plan_for = |height: u64| {
        planner::process(&serde_json::to_vec(&json!({
            "sizes": sizes,
            "limits": {"pack":true,"maxEdge":8192,"maxLayers":sizes.len(),
                "width":width,"height":height,
                "software":false,"memoryMiB":memory}
        }))?)
        .map_err(Into::<Box<dyn std::error::Error>>::into)
    };
    let plan = plan_for(height).or_else(|e| {
        let rows = (1 << 20) / width.max(1);
        if rows >= height {
            Err(e)
        } else {
            plan_for(rows)
        }
    })?;
    Ok(sizes
        .iter()
        .zip(plan.layers)
        .zip(linear)
        .map(|((size, layer), tagged)| *tagged && size.map(u64::from) != layer)
        .collect())
}

fn pack<R: std::io::BufRead + std::io::Seek>(
    mut reader: png::Reader<R>,
    budget: &PageBudget,
) -> Result<Vec<u32>> {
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
    budget.add(entries + 2)?;
    let mut words = vec![0; entries + 2];
    words[0] = w as u32;
    words[1] = h as u32;
    let mut band = vec![0u8; SIDE * w * stride];
    let pixel = |p: &[u8]| {
        if stride <= 2 {
            u32::from(p[0]) * 0x010101
        } else {
            u32::from_le_bytes([p[0], p[1], p[2], 0])
        }
    };
    for row in (0..h).step_by(SIDE) {
        let height = (h - row).min(SIDE);
        let band = &mut band[..height * w * stride];
        for line in band.chunks_exact_mut(w * stride) {
            reader.read_row(line)?.ok_or("truncated texture")?;
        }
        let first_page = 2 + (row / SIDE) * columns;
        // Empty areas in painting masks routinely cover entire tile rows.
        if band[stride..] == band[..band.len() - stride] {
            words[first_page..first_page + columns].fill(0x80000000 | pixel(band));
            continue;
        }
        let start = words.len();
        for x in (0..w).step_by(SIDE) {
            let width = (w - x).min(SIDE);
            let offset = first_page + x / SIDE;
            let line = |y: usize| &band[(y * w + x) * stride..(y * w + x + width) * stride];
            let first = line(0);
            if first[stride..] == first[..first.len() - stride]
                && (1..height).all(|y| line(y) == first)
            {
                words[offset] = 0x80000000 | pixel(first);
                continue;
            }
            if stride == 1 {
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
            let start = words.len();
            words[offset] = start as u32;
            words.resize(start + SIDE * SIDE, 0);
            for y in 0..height {
                for (i, p) in line(y).chunks_exact(stride).enumerate() {
                    words[start + y * SIDE + i] = pixel(p);
                }
            }
        }
        budget.add(words.len() - start)?;
    }
    reader.finish()?;
    Ok(words)
}
impl Atlas {
    fn chunks(&self) -> impl Iterator<Item = &[u32]> {
        std::iter::once(self.bindings.as_slice())
            .chain(self.pages.iter().map(|p| p.words.as_slice()))
    }

    pub fn byte_len(&self) -> usize {
        self.chunks().map(std::mem::size_of_val).sum()
    }

    pub fn count(&self) -> usize {
        self.pages.len()
    }

    pub fn has_maps(&self, slot: usize) -> bool {
        slot != 0
            && self.bindings[slot..slot + CHANNELS.len()]
                .iter()
                .any(|v| *v != 0)
    }

    // The shader sees one contiguous table. Write the header and individual
    // PNGs straight into its mapped buffer, retaining CPU pages for GPU retry.
    pub fn upload(&self, device: &wgpu::Device) -> std::io::Result<wgpu::Buffer> {
        let buffer = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("Native trace texture atlas"),
            size: self.byte_len() as u64,
            usage: Usage::STORAGE,
            mapped_at_creation: true,
        });
        {
            let mut mapped = buffer.slice(..).get_mapped_range_mut();
            let mut dst = &mut mapped[..];
            for chunk in self.chunks() {
                dst.write_all(bytemuck::cast_slice(chunk))?;
            }
            debug_assert!(dst.is_empty());
        }
        buffer.unmap();
        Ok(buffer)
    }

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
            if !source.is_null() && (slot == 0 || self.bindings[slot + i] == 0) {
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
        let mut paths = Vec::new();
        let mut by_path = HashMap::new();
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
                let idx = *by_path.entry(path).or_insert_with(|| {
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
        let pages = load_maps(&paths, words.len())?;
        let mut offsets = Vec::with_capacity(pages.len());
        let mut sizes = Vec::with_capacity(pages.len());
        let mut linear = Vec::with_capacity(pages.len());
        let mut cursor = words.len() as u32;
        for map in &pages {
            sizes.push([map.words[0], map.words[1]]);
            linear.push(map.linear);
            offsets.push(cursor);
            cursor += map.words.len() as u32;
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
            bindings: words,
            pages,
            slots,
            canvas_maps,
            project: !files.is_null(),
        })
    }
}

#[cfg(test)]
mod tests;
