//! Local adapter inventory. Never report device IDs, driver strings or paths.
use serde_json::{json, Value};

pub fn report() -> Value {
    let mut cards = Vec::<Value>::new();
    #[cfg(windows)]
    {
        use windows::{core::Interface, Win32::Graphics::Dxgi::*};
        // SAFETY: the generated bindings own the COM references. Node 0 and
        // a writable, initialized structure are passed to the optional query.
        unsafe {
            if let Ok(factory) = CreateDXGIFactory1::<IDXGIFactory1>() {
                for i in 0..32 {
                    let Ok(adapter) = factory.EnumAdapters1(i) else {
                        break;
                    };
                    let Ok(desc) = adapter.GetDesc1() else {
                        continue;
                    };
                    if desc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE.0 as u32 != 0 {
                        continue;
                    }
                    let mut info = DXGI_QUERY_VIDEO_MEMORY_INFO::default();
                    if let Ok(card) = adapter.cast::<IDXGIAdapter3>() {
                        let _ = card.QueryVideoMemoryInfo(
                            0,
                            DXGI_MEMORY_SEGMENT_GROUP_LOCAL,
                            &mut info,
                        );
                    }
                    let end = desc
                        .Description
                        .iter()
                        .position(|c| *c == 0)
                        .unwrap_or(desc.Description.len());
                    cards.push(
                        json!({"name":String::from_utf16_lossy(&desc.Description[..end]),
                        "vram":desc.DedicatedVideoMemory>>20,"budget":info.Budget>>20,
                        "shared":desc.SharedSystemMemory>>20}),
                    );
                }
            }
        }
    }
    #[cfg(target_os = "linux")]
    {
        for index in 0..32 {
            let path = format!("/sys/class/drm/card{index}/device/mem_info_vram_total");
            if let Some(bytes) = std::fs::read_to_string(path)
                .ok()
                .and_then(|n| n.trim().parse::<u64>().ok())
            {
                cards.push(json!({"vram":bytes>>20}));
            }
        }
        if let Ok(output) = std::process::Command::new("/usr/bin/nvidia-smi")
            .args([
                "--query-gpu=name,memory.total",
                "--format=csv,noheader,nounits",
            ])
            .output()
        {
            for line in String::from_utf8_lossy(&output.stdout).lines() {
                if let Some((name, size)) = line.rsplit_once(',') {
                    if let Ok(mib) = size.trim().parse::<u64>() {
                        cards.push(json!({"name":name,"vram":mib}));
                    }
                }
            }
        }
    }
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    cards.push(json!({"name":"Apple Silicon","unified":true}));
    json!({"adapters":cards})
}
