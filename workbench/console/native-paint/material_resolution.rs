//! Shared by the server, CLI, preview validation and material sampler. Each
//! proxy samples the original 4096 grid, never a smaller cached proxy.
pub const PREVIEW_SIDES: [usize; 5] = [256, 512, 1024, 2048, 4096];

#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn proxy(side: usize) -> bool {
    side < 4096 && PREVIEW_SIDES.contains(&side)
}
