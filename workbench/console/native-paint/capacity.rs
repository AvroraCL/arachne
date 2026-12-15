//! Portable decoding ceilings stay independent of the machine opening a file.
//! Only admission of new work is scaled. One unit represents 4 GiB of RAM.
pub const MATERIAL_LAYERS: usize = 1024;
pub const IMAGE_LAYERS: usize = 512;
pub const LIGHTS: usize = 64;
pub const BONES: usize = 2048;
pub const KEYS: usize = 131072;
pub const WEIGHTS: usize = 8_000_000;

pub fn material_layers(mib: usize) -> usize {
    (mib / 32).min(MATERIAL_LAYERS)
}

pub const MODEL_MIB: usize = 1024;
pub const TRIANGLES: usize = 16_000_000;
pub const FACES: usize = 2_000_000;
pub const ARCHIVE_MIB: u64 = 3072; // Keep offsets and entries below ZIP32 bounds.

#[cfg(target_arch = "wasm32")]
mod policy {
    use std::cell::Cell;
    thread_local! { static MEMORY: Cell<usize> = const { Cell::new(4096) }; }

    #[no_mangle]
    pub extern "C" fn configure_capacity(mib: usize) {
        MEMORY.set(mib.clamp(4096, 65536));
    }

    // The worker's JS heap is separate from native buffers and WASM linear memory.
    #[no_mangle]
    pub extern "C" fn workbench_limit(kind: usize, heap_mib: usize) -> usize {
        let ram = MEMORY.get();
        let mesh = ram.min(heap_mib.saturating_mul(4).max(4096));
        match kind {
            0 => ram,
            1 => (ram / 32).min(super::MODEL_MIB) * 1024 * 1024,
            2 => (mesh * 15_625 / 256).min(super::FACES),
            3 => ram / 256 * 62_500,
            4 => super::ARCHIVE_MIB as usize,
            5 => (ram / 256 * 3).min(384),
            6 => super::material_layers(ram),
            7 => (ram / 64).min(super::IMAGE_LAYERS),
            8 => (ram / 512).min(super::LIGHTS),
            9 => (ram / 16).min(super::BONES),
            10 => ram * 2,
            11 => ram / 256 * 31_250,
            _ => 0,
        }
    }
}
#[cfg(target_arch = "wasm32")]
pub use policy::workbench_limit;

#[cfg(not(target_arch = "wasm32"))]
pub fn memory_mib() -> usize {
    static RAM: std::sync::OnceLock<usize> = std::sync::OnceLock::new();
    *RAM.get_or_init(|| {
        #[cfg(unix)]
        let bytes = {
            // SAFETY: these sysconf selectors have no pointer arguments.
            let pages = unsafe { libc::sysconf(libc::_SC_PHYS_PAGES) };
            let page = unsafe { libc::sysconf(libc::_SC_PAGESIZE) };
            pages.max(0) as u64 * page.max(0) as u64
        };
        #[cfg(windows)]
        let bytes = {
            #[repr(C)]
            struct Status {
                length: u32,
                load: u32,
                total: u64,
                rest: [u64; 6],
            }
            #[link(name = "kernel32")]
            extern "system" {
                fn GlobalMemoryStatusEx(status: *mut Status) -> i32;
            }
            let mut status = Status {
                length: std::mem::size_of::<Status>() as u32,
                load: 0,
                total: 0,
                rest: [0; 6],
            };
            // SAFETY: status has the MEMORYSTATUSEX layout and its required length.
            if unsafe { GlobalMemoryStatusEx(&mut status) } != 0 {
                status.total
            } else {
                0
            }
        };
        #[cfg(not(any(unix, windows)))]
        let bytes = 0u64;
        let mib = (bytes >> 20) as usize;
        #[cfg(target_os = "linux")]
        let mib = if let Some(max) = std::fs::read_to_string("/sys/fs/cgroup/memory.max")
            .ok()
            .and_then(|v| v.trim().parse::<usize>().ok())
        {
            mib.min(max >> 20)
        } else {
            mib
        };
        mib.clamp(4096, 65536)
    })
}

#[cfg(not(target_arch = "wasm32"))]
pub fn import_triangles() -> usize {
    memory_mib() / 256 * 62_500
}
