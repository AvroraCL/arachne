//! Select per-texture upload sizes within the path tracer's device budget.

use serde::{Deserialize, Serialize};
use serde_json::Value;

const MIB: u128 = 1024 * 1024;
const MAX_EXACT_NUMBER: u64 = (1 << 53) - 1;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Limits {
    #[serde(default)]
    pack: bool,
    max_edge: u32,
    max_layers: usize,
    max_tiles: Option<usize>,
    width: u32,
    height: u32,
    software: bool,
    #[serde(rename = "memoryMiB")]
    memory_mib: Option<u32>,
    #[serde(rename = "budgetMiB")]
    budget_mib: Option<u32>,
}

#[derive(Deserialize)]
struct Request {
    sizes: Value,
    limits: Limits,
}

#[derive(Serialize)]
pub(super) struct Plan {
    atlas: [u64; 2],
    pub(super) layers: Vec<[u64; 2]>,
    reduced: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    offsets: Option<Vec<[u64; 3]>>,
}

// Pack small maps into the unused regions of array pages. Rendering keeps
// source indices and UV domains intact; only the location in GPU memory changes.
// First-fit descending shelves, deterministic ties by source index. The page
// count can never exceed one per map. Do not rotate tangent-space images.
fn pack_layers(layers: &[[u64; 2]], [width, height]: [u64; 2]) -> (Vec<[u64; 3]>, usize) {
    let mut order: Vec<usize> = (0..layers.len()).collect();
    order.sort_unstable_by_key(|&i| (std::cmp::Reverse((layers[i][1], layers[i][0])), i));
    let mut offsets = vec![[0; 3]; layers.len()];
    // Each entry is the next free X, Y, height and page for a shelf.
    let mut shelves: Vec<[u64; 4]> = Vec::new();
    let mut used: Vec<u64> = Vec::new();
    for i in order {
        let [w, h] = layers[i];
        if let Some(row) = shelves.iter_mut().find(|s| s[0] + w <= width && h <= s[2]) {
            offsets[i] = [row[0], row[1], row[3]];
            row[0] += w;
            continue;
        }
        let page = used
            .iter()
            .position(|y| y + h <= height)
            .unwrap_or_else(|| {
                used.push(0);
                used.len() - 1
            });
        let y = used[page];
        offsets[i] = [0, y, page as u64];
        used[page] += h;
        if w < width {
            shelves.push([w, y, h, page as u64]);
        }
    }
    (offsets, used.len())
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
    let max_tiles = if limits.pack {
        limits.max_tiles.unwrap_or(limits.max_layers)
    } else {
        limits.max_layers
    };
    if count > max_tiles || (count > 0 && (limits.max_edge == 0 || limits.max_layers == 0)) {
        return Err("贴图数量超过当前设备支持的纹理层数");
    }
    let Some(maximum) = sizes.iter().flatten().copied().max() else {
        return Ok(Plan {
            atlas: [1, 1],
            layers: sizes,
            reduced: false,
            offsets: None,
        });
    };
    // The tracer can allocate three RGBA32F buffers, depth, and the canvas.
    // WebGL exposes texture capabilities, not dedicated VRAM. Keep the
    // allocation probe and retry at smaller dimensions in the client.
    let budget = match (limits.software, limits.memory_mib) {
        (true, Some(m)) => (m / 16).clamp(384, 1024),
        (false, _) if limits.budget_mib.unwrap_or(0) > 0 => {
            limits.budget_mib.unwrap_or_default().clamp(128, 8192)
        }
        (false, Some(m)) => (m / 12).clamp(512, 2048),
        (true, None) => 512,
        (false, None) => 1280,
    } as u128
        * MIB;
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
        let (offsets, pages) = if limits.pack {
            let (positions, n) = pack_layers(&layers, atlas);
            (Some(positions), n)
        } else {
            (None, count)
        };
        let bytes = 4 * (u128::from(atlas[0]) * u128::from(atlas[1]) * pages as u128 + uploads);
        if pages > limits.max_layers {
            return Err("贴图页数超过当前设备支持的纹理层数");
        }
        if bytes <= available {
            let reduced = layers != sizes;
            return Ok(Plan {
                atlas,
                layers,
                reduced,
                offsets,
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

pub(super) fn sampling_shader(source: &str, layers: usize, sequence: bool) -> Option<String> {
    const UNIFORM: &str = "uniform sampler2DArray textures;";
    const SAMPLE: &str = "texture2D( textures,";
    if !source.contains(UNIFORM) || !source.contains(SAMPLE) {
        return None;
    }
    let sampler = format!(
        r#"
        uniform sampler2DArray textures;
        uniform highp ivec4 arachneTiles[{layers}];
        vec4 arachneReadRect(ivec4 tile, vec2 uvCoord) {{
          ivec2 extent = textureSize(textures,0).xy;
          int layer = tile.y / extent.y;
          int modes = tile.x / extent.x;
          ivec2 base = ivec2(tile.x % extent.x, tile.y % extent.y);
          ivec2 size = tile.zw;
          // Encoded per axis: repeat, clamp to edge, mirror. The copy pass
          // never changes the source texture or relies on padding pixels.
          if (modes != 0) {{
            vec2 halfPixel = .5/vec2(size);
            ivec2 mode = ivec2(modes%3,modes/3);
            vec2 mirrored = 1.-abs(mod(uvCoord,2.)-1.);
            vec2 uv = mix(uvCoord,mirrored,equal(mode,ivec2(2)));
            uvCoord = mix(uv,clamp(uv,halfPixel,1.-halfPixel),notEqual(mode,ivec2(0)));
          }}
          #ifndef ARACHNE_PRECISE_MAPS
          if (all(equal(size,extent))) return texture(textures,vec3(uvCoord,float(layer)));
          #endif
          vec2 pos = fract(uvCoord) * vec2(size) - .5;
          ivec2 lo = ivec2(floor(pos));
          #ifndef ARACHNE_PRECISE_MAPS
          // Hardware bilinear away from seams. At a seam the neighbouring
          // texel wraps inside this map and must never sample an adjacent tile.
          if (all(greaterThanEqual(lo,ivec2(0))) && all(lessThan(lo+1,size))) {{
            return texture(textures,vec3((vec2(base)+pos+.5)/vec2(extent),float(layer)));
          }}
          #endif
          // A GPU may quantize hardware interpolation weights to eight bits.
          // Keep float interpolation for 16-bit PNG and OpenEXR gradients.
          ivec2 a = base+(lo + size) % size, b = base+(lo + 1) % size;
          vec2 f = fract(pos);
          vec4 top = mix(texelFetch(textures,ivec3(a,layer),0),texelFetch(textures,ivec3(b.x,a.y,layer),0),f.x);
          vec4 bottom = mix(texelFetch(textures,ivec3(a.x,b.y,layer),0),texelFetch(textures,ivec3(b,layer),0),f.x);
          return mix(top,bottom,f.y);
        }}
        {}"#,
        include_str!("udim_sampling.glsl")
    );
    let shader = source
        .replace(SAMPLE, "arachneSampleTexture(")
        .replacen(UNIFORM, &sampler, 1);
    // Only filter the visible hit. Shadow rays and secondary bounces keep
    // the original addressing and cost. Shader patches are keyed to 0.0.24.
    // The UV adapter carries an optional sampler override in uvPrime.z.
    // Use the upstream form unchanged when the adapter is absent.
    let overrides = shader.contains("vec4 arachneUv = textureSampleBarycoord(");
    let bind_samplers = |source: String| {
        if !overrides { return source; }
        source.replace(
            "arachneSampleTexture( vec3( uvPrime.xy, material.",
            "arachneSampleTexture(uvPrime.z, vec3( uvPrime.xy, material.",
        )
    };
    if !sequence {
        return Some(bind_samplers(shader));
    }
    let (prefix, rest) = shader.split_at(shader.find("int getSurfaceRecord(")?);
    let call = rest.rfind("getSurfaceRecord(")?;
    if call <= "int ".len() {
        return None;
    }
    let mut surface = rest.to_owned();
    surface.insert_str(call + "getSurfaceRecord(".len(), "ray, state.firstRay, ");
    surface.insert_str(
        "int getSurfaceRecord(".len(),
        "Ray primaryRay, bool primary, ",
    );
    // The UV adapter widens ATTR_UV.xy to xyzw before the atlas is
    // installed. Keep accepting the direct upstream shader for older hosts.
    let dual = surface.find("vec4 arachneUv = textureSampleBarycoord(");
    let uv = dual.or_else(|| surface.find("vec2 uv = textureSampleBarycoord("))?;
    surface.insert_str(
        uv,
        r#"
        mat2 footprint = mat2(0.), secondaryFootprint = mat2(0.);
        if (primary && (material.map != -1 || material.normalMap != -1 ||
                        material.roughnessMap != -1 || material.metalnessMap != -1)) {
            footprint = arachneFootprint(surfaceHit, primaryRay, secondaryFootprint);
        }
        "#,
    );
    for map in ["map", "normalMap", "roughnessMap", "metalnessMap"] {
        let sample = format!("arachneSampleTexture( vec3( uvPrime.xy, material.{map} ) )");
        let axes = if dual.is_some() {
            format!("(material.{map}Transform[0].z > 0.5 ? secondaryFootprint : footprint)")
        } else {
            "footprint".to_owned()
        };
        let mode = if overrides { "uvPrime.z" } else { "0." };
        let filtered = format!("arachneFiltered(vec3(uvPrime.xy, material.{map}), mat2(material.{map}Transform) * {axes}, {mode})");
        if !surface.contains(&sample) {
            return None;
        }
        surface = surface.replacen(&sample, &filtered, 1);
    }
    Some(bind_samplers(format!(
        "{prefix}{}\n{surface}",
        include_str!("sequence_texture.glsl")
    )))
}

/// A composited paint slot holds the CPU frame, scalar/colour channels and
/// live GPU textures. Reserve budget for the source GLB and renderer. The live
/// compositor accepts saved 4K stacks but opacity drafts top out at 2K.
pub(super) fn sequence_paint_size(edge: u32, slots: u32, memory_mib: u32, animated: bool) -> u32 {
    let budget = u128::from((memory_mib / 10).clamp(256, 2048)) * MIB;
    let fits = |side: u32| u128::from(side).pow(2) * 48 * u128::from(slots.max(1)) <= budget;
    if !animated && edge > 2048 && fits(4096) {
        4096
    } else if edge > 512 && fits(2048) {
        2048
    } else if edge > 512 && fits(1024) {
        1024
    } else {
        512
    }
}
