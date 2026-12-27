//! A material has one square sheet shared by all of its UDIM channels.
//! Allocate whole cells so filtering cannot cross a tile boundary.

use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    slots: Vec<Slot>,
    max_edge: u32,
    #[serde(rename = "gpuMiB")]
    gpu_mib: u32,
}

#[derive(Deserialize)]
struct Slot {
    cols: u32,
    target: u32,
    active: bool,
}

pub(super) fn plan(input: &[u8]) -> Result<Vec<u32>, &'static str> {
    let Request {
        slots,
        max_edge,
        gpu_mib,
    } = serde_json::from_slice(input).map_err(|_| "无效的瓦片分配参数")?;
    let edge = max_edge.min(4096);
    // Leave most of the soft viewport budget for live PBR maps, mipmaps
    // and browser uploads. Unlike a free-memory probe this is stable across
    // adjacent frames and does not cause a decode/evict feedback loop.
    let mut available = u64::from(gpu_mib.clamp(32, 8192)) * 1024 * 1024 / 4;
    let mut sizes = Vec::with_capacity(slots.len());
    let bytes = |cols: u32, side: u32| 4 * u64::from(cols * side).pow(2);
    for slot in &slots {
        if slot.cols == 0 || slot.cols > edge / 2 {
            return Err("瓦片数量超过显卡支持的贴图尺寸");
        }
        // Even when severely limited, retain a sample for every channel.
        available = available.saturating_sub(bytes(slot.cols, 2));
        sizes.push(2);
    }
    // Give every material a base level, then favor the edited material.
    // Two optional 4K maps must not starve the other slots of a usable image.
    let mut order: Vec<usize> = (0..slots.len()).collect();
    order.sort_by_key(|&i| !slots[i].active);
    for level in [8, 16, 32, 64, 128, 256, 512, 1024, 2048, 4096] {
        for &i in &order {
            let slot = &slots[i];
            let target = level.min(edge / slot.cols).min(slot.target);
            if target <= sizes[i] {
                continue;
            }
            let delta = bytes(slot.cols, target) - bytes(slot.cols, sizes[i]);
            if let Some(remaining) = available.checked_sub(delta) {
                sizes[i] = target;
                available = remaining;
            }
        }
    }
    Ok(sizes)
}
