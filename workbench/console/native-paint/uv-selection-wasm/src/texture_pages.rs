//! A material has a shared PBR stack and optional per-UDIM channel maps.
//! The stack supplies tile 1001 when no replacement image is bound.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Layout {
    size: u32,
    tiles: Vec<Tile>,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Tile {
    number: u16,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    size: Option<u32>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    layers: Vec<StrokeLayer>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    asset: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    color: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    maps: BTreeMap<String, Binding>,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct StrokeLayer {
    channel: String,
    source: String,
    asset: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    mask: Option<String>,
    visible: bool,
    opacity: u8,
    mode: String,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Binding {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    asset: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    color: Option<String>,
}
fn valid_map(asset: &Option<String>, color: &Option<String>) -> bool {
    match (asset, color) {
        (Some(id), None) => {
            id.len() == 64
                && id
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        }
        (None, Some(c)) => {
            c.len() == 7 && c.starts_with('#') && c[1..].bytes().all(|b| b.is_ascii_hexdigit())
        }
        _ => false,
    }
}

pub(super) fn normalize(value: Value) -> Result<Value, String> {
    let mut slots: BTreeMap<String, Layout> =
        serde_json::from_value(value).map_err(|_| "纹理集布局无效")?;
    if slots.len() > 1024 {
        return Err("纹理集数量过多".into());
    }
    for (name, layout) in &mut slots {
        if name.trim().is_empty()
            || name.len() > 1024
            || !matches!(layout.size, 512 | 1024 | 2048 | 4096 | 8192)
        {
            return Err("纹理集名称或分辨率无效".into());
        }
        if layout.tiles.len() > 100 {
            return Err("每个纹理集最多支持 100 个 UDIM 瓦片".into());
        }
        let mut seen = BTreeSet::new();
        for tile in &layout.tiles {
            if !(1001..=1999).contains(&tile.number) || !seen.insert(tile.number) {
                return Err("UDIM 编号须在 1001–1999 之间且不能重复".into());
            }
            if tile.size.is_some_and(|v| !matches!(v, 512 | 1024 | 2048 | 4096 | 8192)) {
                return Err("无效的瓦片分辨率".into());
            }
            let mut bases = BTreeMap::new();
            for layer in &tile.layers {
                let bound = if layer.channel == "color" { tile.asset.is_some() }
                    else { tile.maps.get(&layer.channel).is_some_and(|m|m.asset.is_some()) };
                if !bound || layer.opacity > 100 || !matches!(layer.mode.as_str(), "paint" | "clone" | "smear")
                    || bases.insert(&layer.channel,&layer.source).is_some_and(|old|old != &layer.source)
                    || [&layer.source,&layer.asset].into_iter().chain(layer.mask.iter())
                        .any(|s| !valid_map(&Some(s.clone()), &None)) {
                    return Err("无效的瓦片笔触、底图或蒙版".into());
                }
            }
            if (tile.asset.is_some() || tile.color.is_some() || (tile.maps.is_empty() && tile.size.is_none()))
                && !valid_map(&tile.asset, &tile.color)
            {
                return Err("UDIM 瓦片需要有效的颜色或贴图".into());
            }
            for (name, binding) in &tile.maps {
                if !matches!(
                    name.as_str(),
                    "metallic" | "roughness" | "normal" | "height" | "emission" | "alpha" | "ao"
                ) || !valid_map(&binding.asset, &binding.color)
                {
                    return Err("UDIM 通道或贴图无效".into());
                }
            }
        }
        layout.tiles.sort_unstable_by_key(|t| t.number);
    }
    serde_json::to_value(slots).map_err(|_| "纹理集布局无效".into())
}

// Reduce in short row bands so a resize never duplicates a full PBR frame
// in WASM. Preserve discrete surface flags, average color in linear light.
#[no_mangle]
pub unsafe extern "C" fn reduce_pbr_band(
    ptr: *mut u8,
    width: usize,
    rows: usize,
    stride: usize,
    scale: usize,
) -> usize {
    if !matches!(stride, 6 | 15)
        || !matches!(scale, 2 | 4 | 8 | 16)
        || !(1..=8192).contains(&width)
        || !(1..=64).contains(&rows)
        || width % scale != 0
        || rows % scale != 0
    {
        return 0;
    }
    let data = unsafe { std::slice::from_raw_parts_mut(ptr, width * rows * stride) };
    let linear: [f32; 256] = std::array::from_fn(|i| {
        let x = i as f32 / 255.;
        if x <= 0.04045 {
            x / 12.92
        } else {
            ((x + 0.055) / 1.055).powf(2.4)
        }
    });
    let mut dst = 0;
    let n = (scale * scale) as f32;
    for y in (0..rows).step_by(scale) {
        for x in (0..width).step_by(scale) {
            let mut sum = [0f32; 15];
            let mut flags = 0;
            for j in y..y + scale {
                let start = (j * width + x) * stride;
                for p in data[start..start + scale * stride].chunks_exact(stride) {
                    flags |= p[5];
                    for i in 0..3 {
                        sum[i] += linear[p[i] as usize];
                    }
                    for i in 3..stride {
                        sum[i] += p[i] as f32;
                    }
                }
            }
            for i in 0..stride {
                let v = sum[i] / n;
                data[dst + i] = if i == 5 {
                    flags
                } else if i < 3 {
                    let s = if v <= 0.0031308 {
                        v * 12.92
                    } else {
                        1.055 * v.powf(1. / 2.4) - 0.055
                    };
                    (255. * s).round() as u8
                } else {
                    v.round() as u8
                };
            }
            dst += stride;
        }
    }
    dst
}
