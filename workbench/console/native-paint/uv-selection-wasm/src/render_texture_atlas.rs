//! Select per-texture upload sizes within the path tracer's device budget.

use serde::{Deserialize, Serialize};
use serde_json::Value;

const MIB: u128 = 1024 * 1024;
const MAX_EXACT_NUMBER: u64 = (1 << 53) - 1;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Limits {
    max_edge: u32,
    max_layers: usize,
    width: u32,
    height: u32,
    software: bool,
    #[serde(rename = "memoryMiB")]
    memory_mib: Option<u32>,
}

#[derive(Deserialize)]
struct Request {
    sizes: Value,
    limits: Limits,
}

#[derive(Serialize)]
pub(super) struct Plan {
    atlas: [u64; 2],
    layers: Vec<[u64; 2]>,
    reduced: bool,
}

fn plan(sizes: Vec<[u64; 2]>, limits: Limits) -> Result<Plan, &'static str> {
    let count = sizes.len();
    if sizes
        .iter()
        .flatten()
        .any(|n| !(1..=MAX_EXACT_NUMBER).contains(n))
    {
        return Err("无法确定源贴图尺寸");
    }
    if count > limits.max_layers {
        return Err("贴图数量超过当前设备支持的纹理层数");
    }
    let Some(maximum) = sizes.iter().flatten().copied().max() else {
        return Ok(Plan {
            atlas: [1, 1],
            layers: sizes,
            reduced: false,
        });
    };
    // The tracer can allocate three RGBA32F buffers, depth, and the canvas.
    // WebGL exposes texture capabilities, not dedicated VRAM. Keep the
    // allocation probe and retry at smaller dimensions in the client.
    let budget = match (limits.software, limits.memory_mib) {
        (true, Some(m)) => (m / 16).clamp(384, 1024),
        (false, Some(m)) => (m / 12).clamp(512, 2048),
        (true, None) => 512,
        (false, None) => 1280,
    } as u128 * MIB;
    let reserved = u128::from(limits.width) * u128::from(limits.height) * 64 + 64 * MIB;
    let available = budget.saturating_sub(reserved);
    if available < count as u128 * 8 {
        return Err("出图分辨率超出当前纹理内存预算，请降低输出尺寸");
    }

    let mut cap = u64::from(limits.max_edge).min(maximum);
    let mut layers = vec![[1, 1]; count];
    loop {
        let mut atlas = [1, 1];
        let mut uploads = 0_u128;
        for (&size, layer) in sizes.iter().zip(&mut layers) {
            let largest = size[0].max(size[1]);
            let scale = (cap as f64 / largest as f64).min(1.0);
            *layer = size.map(|n| ((n as f64 * scale).floor() as u64).max(1));
            atlas[0] = atlas[0].max(layer[0]);
            atlas[1] = atlas[1].max(layer[1]);
            uploads += u128::from(layer[0]) * u128::from(layer[1]);
        }
        let bytes = 4 * (u128::from(atlas[0]) * u128::from(atlas[1]) * count as u128 + uploads);
        if bytes <= available {
            let reduced = layers != sizes;
            return Ok(Plan {
                atlas,
                layers,
                reduced,
            });
        }
        let scale = (available as f64 / bytes as f64).sqrt().min(0.98);
        cap = ((cap as f64 * scale).floor() as u64).max(1);
    }
}

pub(super) fn process(input: &[u8]) -> Result<Plan, &'static str> {
    let Request { sizes, limits } =
        serde_json::from_slice(input).map_err(|_| "贴图设备限制无效")?;
    let sizes = serde_json::from_value(sizes).map_err(|_| "无法确定源贴图尺寸")?;
    plan(sizes, limits)
}

pub(super) fn sampling_shader(source: &str, layers: usize) -> Option<String> {
    const UNIFORM: &str = "uniform sampler2DArray textures;";
    const SAMPLE: &str = "texture2D( textures,";
    if !source.contains(UNIFORM) || !source.contains(SAMPLE) {
        return None;
    }
    let sampler = format!(r#"
        uniform sampler2DArray textures;
        uniform vec2 arachneTextureSizes[{layers}];
        vec4 arachneSampleTexture(vec3 coord) {{
          ivec2 size = ivec2(arachneTextureSizes[int(coord.z)]);
          if (all(equal(size,textureSize(textures,0).xy))) return texture(textures,coord);
          vec2 pos = fract(coord.xy) * vec2(size) - .5;
          ivec2 lo = ivec2(floor(pos));
          ivec2 a = (lo + size) % size, b = (lo + 1) % size;
          vec2 f = fract(pos);
          int layer = int(coord.z);
          vec4 top = mix(texelFetch(textures,ivec3(a,layer),0),texelFetch(textures,ivec3(b.x,a.y,layer),0),f.x);
          vec4 bottom = mix(texelFetch(textures,ivec3(a.x,b.y,layer),0),texelFetch(textures,ivec3(b,layer),0),f.x);
          return mix(top,bottom,f.y);
        }}"#);
    Some(source.replace(SAMPLE, "arachneSampleTexture(").replacen(UNIFORM, &sampler, 1))
}
