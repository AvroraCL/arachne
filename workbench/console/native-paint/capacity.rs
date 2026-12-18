//! Admission budgets are machine preferences. The portable parser ceilings are
//! independent of both RAM and user overrides so existing files remain readable.
pub const MATERIAL_LAYERS: usize = 4096;
pub const IMAGE_LAYERS: usize = 2048;
pub const LIGHTS: usize = 256;
pub const BONES: usize = 8192;
pub const KEYS: usize = 1_048_576;
pub const WEIGHTS: usize = 32_000_000;
pub const MODEL_MIB: usize = 2047; // bytes and multipart overhead must fit signed wasm i32
pub const TRIANGLES: usize = 64_000_000;
pub const FACES: usize = 8_000_000;
pub const ARCHIVE_MIB: u64 = 3072; // ZIP32 with room for directory entries
pub const NODES: usize = 768;
pub const STEPS: usize = 32768;

const MAX: [usize; 13] = [
    0,
    MODEL_MIB,
    FACES,
    TRIANGLES,
    0,
    NODES,
    MATERIAL_LAYERS,
    IMAGE_LAYERS,
    LIGHTS,
    BONES,
    KEYS,
    WEIGHTS,
    STEPS,
];
type Overrides = [usize; MAX.len()];

fn resolve(kind: usize, mib: usize, heap: usize, custom: usize) -> usize {
    let ram = mib.clamp(4096, 65536);
    let requested = if custom <= MAX.get(kind).copied().unwrap_or(0) {
        custom
    } else {
        0
    };
    let value = if requested > 0 {
        requested
    } else {
        match kind {
            0 => ram,
            1 => (ram / 32).min(1024),
            2 => (ram.min(heap.saturating_mul(4).max(4096)) * 15_625 / 256).min(2_000_000),
            3 => ram / 256 * 62_500,
            4 => ARCHIVE_MIB as usize,
            5 => (ram / 256 * 3).min(384),
            6 => (ram / 32).min(1024),
            7 => (ram / 64).min(512),
            8 => (ram / 512).min(64),
            9 => (ram / 16).min(2048),
            // Dense physics tracks keep several copies during import, undo and
            // serialization. Reserve ~4 KiB per key, budgeting under 5% of RAM
            // and at most 1/4 of the workbench heap. Explicit limits still win.
            10 => (ram * 12).min(heap.saturating_mul(64)).max(8192),
            11 => ram / 256 * 31_250,
            12 => ram / 8,
            _ => 0,
        }
    };
    if kind == 1 {
        value * 1024 * 1024
    } else {
        value
    }
}

#[cfg(target_arch = "wasm32")]
mod policy {
    use super::*;
    use std::cell::Cell;
    thread_local! {
        static MEMORY: Cell<usize> = const { Cell::new(4096) };
        static CUSTOM: Cell<Overrides> = const { Cell::new([0;MAX.len()]) };
    }
    #[no_mangle]
    pub extern "C" fn configure_capacity(mib: usize) {
        MEMORY.set(mib.clamp(4096, 65536));
    }
    #[no_mangle]
    pub extern "C" fn set_capacity_limit(kind: usize, value: usize) {
        let mut settings = CUSTOM.get();
        if let Some(slot) = settings.get_mut(kind) {
            *slot = value;
            CUSTOM.set(settings);
        }
    }
    #[no_mangle]
    pub extern "C" fn recommended_limit(kind: usize, mib: usize, heap: usize) -> usize {
        resolve(kind, mib, heap, 0)
    }
    #[no_mangle]
    pub extern "C" fn workbench_limit(kind: usize, heap: usize) -> usize {
        resolve(
            kind,
            MEMORY.get(),
            heap,
            CUSTOM.get().get(kind).copied().unwrap_or_default(),
        )
    }
}
#[cfg(target_arch = "wasm32")]
pub use policy::workbench_limit;

#[cfg(not(target_arch = "wasm32"))]
mod machine {
    use super::*;
    use serde_json::{json, Value};
    use std::sync::OnceLock;
    static CUSTOM: OnceLock<Overrides> = OnceLock::new();

    pub fn fields() -> &'static [Value] {
        static FIELDS: OnceLock<Vec<Value>> = OnceLock::new();
        FIELDS.get_or_init(|| {
            let groups: Value = serde_json::from_str(include_str!("studio-options.json")).unwrap();
            groups
                .as_array()
                .unwrap()
                .iter()
                .flat_map(|g| g["fields"].as_array().unwrap())
                .filter(|f| f["capacity"].is_string())
                .cloned()
                .collect()
        })
    }

    fn overrides(studio: &Value) -> Overrides {
        let mut result = [0; MAX.len()];
        for field in fields() {
            let k = field["index"].as_u64().unwrap() as usize;
            let n = studio[field["id"].as_str().unwrap()].as_u64().unwrap_or(0);
            if n <= MAX[k] as u64 {
                result[k] = n as usize;
            }
        }
        result
    }

    pub fn configure(studio: &Value) {
        let _ = CUSTOM.set(overrides(studio));
    }

    pub fn current(kind: usize) -> usize {
        let custom = CUSTOM.get_or_init(|| {
            std::env::var("ARACHNE_CAPACITY")
                .ok()
                .and_then(|s| serde_json::from_str(&s).ok())
                .map(|v| overrides(&v))
                .unwrap_or_default()
        });
        resolve(kind, memory_mib(), usize::MAX, custom[kind])
    }

    pub fn report(studio: &Value, heap: usize) -> Value {
        let custom = overrides(studio);
        let mut result = json!({});
        for field in fields() {
            let k = field["index"].as_u64().unwrap() as usize;
            let unit = if k == 1 { 1024 * 1024 } else { 1 };
            result[field["capacity"].as_str().unwrap()] = json!({
                "recommended":resolve(k,memory_mib(),heap,0)/unit,
                "effective":resolve(k,memory_mib(),heap,custom[k])/unit,
                "maximum":MAX[k], "automatic":custom[k]==0
            });
        }
        result
    }
    #[test]
    fn catalog_matches_policy() {
        assert_eq!(fields().len(), 11);
        for field in fields() {
            let k = field["index"].as_u64().unwrap() as usize;
            assert_eq!(field["range"][1], MAX[k]);
            assert!(resolve(k, 65536, 8192, 0) < resolve(k, 4096, 1024, MAX[k]));
            assert_eq!(
                resolve(k, 4096, 1024, MAX[k] + 1),
                resolve(k, 4096, 1024, 0)
            );
        }
    }
}
#[cfg(not(target_arch = "wasm32"))]
pub use machine::*;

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
    current(3)
}
