//! Same calculation for the Node cache, the settings readout and WebGL.
use serde_json::{json, Value};

pub fn resolve(input: &Value) -> Value {
    let d = &input["device"];
    let s = &input["studio"];
    let number = |id: &str, default: u64| s[id].as_u64().unwrap_or(default);
    let metric = |id: &str| d[id].as_u64().unwrap_or(0).min(1 << 24);
    let ram = metric("ram");
    let cores = metric("cores").max(1);
    let dedicated = metric("vram");
    let unified = d["unified"] == true || (dedicated < 512 && metric("shared") > 0);
    // Shared graphics competes with the host cache. Never count all system
    // memory as VRAM. A missing probe keeps the old conservative GPU policy.
    let pool = if unified {
        let share = if metric("shared") > 0 {
            metric("shared")
        } else {
            ram
        };
        share.min(ram / 4)
    } else {
        dedicated
    };
    let auto = s["budgetMode"] != "fixed";
    let mut gpu = number("gpuMiB", 256).clamp(32, 8192);
    let mut trace = number("traceMiB", 0).min(8192);
    let mut cache = number("ramMiB", 48).min(4096);
    let mut threads = number("threads", 0).min(8);
    if auto {
        if pool > 0 {
            let effective = if !unified && metric("budget") > 0 {
                pool.min(metric("budget"))
            } else {
                pool
            };
            gpu = (effective * number("gpuPercent", 30).clamp(1, 50) / 100).clamp(32, 8192);
            trace = (effective * number("tracePercent", 20).clamp(1, 30) / 100).clamp(128, 8192);
        } else {
            gpu = 256;
            trace = 0;
        }
        if ram > 0 {
            cache = (ram * number("ramPercent", 15).clamp(1, 40) / 100).min(4096);
            // Reduce retention before the OS runs out of headroom. Quantized
            // levels prevent cache churn on small changes in available RAM.
            if let Some(free) = d["free"].as_u64() {
                if free < ram / 20 {
                    // An unconstrained host may have few immediately free pages
                    // while retaining a large reclaimable file cache. Keep only
                    // a small interactive working set, never the full target.
                    let available = metric("available");
                    cache = if free >= 128 && available >= (ram / 8).max(2048) && available <= ram {
                        cache.min(free / 4).min(128)
                    } else {
                        0
                    };
                } else if free < ram / 10 {
                    cache = cache.min(ram / 50);
                }
            }
        }
        threads = (cores * number("threadPercent", 75).clamp(1, 100) / 100).clamp(1, 8);
    }
    json!({"gpuMiB":gpu,"traceMiB":trace,"ramMiB":cache,"threads":threads,
        "poolMiB":pool,"unified":unified})
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reclaimable_memory_protects_only_a_small_working_set() {
        let mut i = json!({"device":{"ram":24576,"free":1024,"available":8192}});
        assert_eq!(resolve(&i)["ramMiB"], 128);
        i["device"]["free"] = json!(256);
        assert_eq!(resolve(&i)["ramMiB"], 64);
        i["device"]["free"] = json!(32);
        assert_eq!(resolve(&i)["ramMiB"], 0);
        i["device"]["free"] = json!(1024);
        for bad in [0, 1024, 2048, 65536] {
            i["device"]["available"] = json!(bad);
            assert_eq!(resolve(&i)["ramMiB"], 0);
        }
        i["device"] = json!({"ram":8192,"free":384,"available":2400});
        i["studio"] = json!({"ramPercent":1});
        assert_eq!(resolve(&i)["ramMiB"], 81);
        i["studio"] = json!({"budgetMode":"fixed","ramMiB":0});
        assert_eq!(resolve(&i)["ramMiB"], 0);
    }

    #[test]
    fn hardware_budgets() {
        let mut i = json!({"device":{"ram":32768,"vram":12288,"cores":16},"studio":{}});
        let b = resolve(&i);
        assert_eq!(b["gpuMiB"], 3686);
        assert_eq!(b["traceMiB"], 2457);
        assert_eq!(b["threads"], 8);
        assert_eq!(b["ramMiB"], 4096);
        i["device"]["budget"] = json!(4096);
        assert_eq!(resolve(&i)["gpuMiB"], 1228);
        i["device"] = json!({"ram":8192,"shared":4096,"vram":128,"cores":4,"free":200});
        let b = resolve(&i);
        assert_eq!(b["gpuMiB"], 614);
        assert_eq!(b["ramMiB"], 0);
        assert_eq!(b["threads"], 3);
        i["studio"] = json!({"budgetMode":"fixed","gpuMiB":768,"ramMiB":83,"threads":0});
        assert_eq!(resolve(&i)["gpuMiB"], 768);
        assert_eq!(resolve(&i)["ramMiB"], 83);
        assert_eq!(resolve(&i)["threads"], 0);
        assert_eq!(resolve(&Value::Null)["gpuMiB"], 256);
    }
}
