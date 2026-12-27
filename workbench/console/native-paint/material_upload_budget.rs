//! Shared limits for the multipart stream and the native map converter.
//! Only one image is decoded at a time. Allow raw 8K RGBA plus room for
//! compression overhead and profiles, including 16-bit channels in PNG.
pub const MIB: u64 = 1024 * 1024;
pub const PNG: u64 = 8192 * 8192 * 8 + 16 * MIB;
pub const COLOR8: u64 = 8192 * 8192 * 4 + 16 * MIB;

pub fn source(png: bool) -> u64 {
    if png {
        PNG
    } else {
        COLOR8
    }
}

pub fn batch() -> u64 {
    #[cfg(target_arch = "wasm32")]
    let memory = crate::capacity::workbench_limit(0, 0);
    #[cfg(not(target_arch = "wasm32"))]
    let memory = crate::capacity::memory_mib();
    allowance(memory)
}

fn allowance(memory: usize) -> u64 {
    // Leave space for multipart headers below the signed WebAssembly limit.
    (memory / 4).clamp(1024, crate::capacity::MODEL_MIB) as u64 * MIB
}

pub fn source_error() -> String {
    format!(
        "PNG 贴图单张不能超过 {} MiB，其他格式单张不能超过 {} MiB",
        PNG / MIB,
        COLOR8 / MIB
    )
}

pub fn batch_error() -> String {
    format!(
        "整批材质贴图不能超过 {} MiB，请减少一次处理的瓦片或贴图数量",
        batch() / MIB
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn one_full_stroke_fits_the_smallest_batch_and_bounds_follow_ram() {
        assert_eq!(source(true), crate::asset_png::ASSET_LIMIT);
        assert!(allowance(4096) >= 3 * source(false));
        assert!(allowance(4096) >= source(true) + source(false));
        assert_eq!(allowance(6144), 1536 * MIB);
        assert!(allowance(65536) + 512 * 1024 < i32::MAX as u64);
    }
}
