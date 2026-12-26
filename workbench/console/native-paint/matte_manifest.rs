use serde_json::Value;
use std::{collections::BTreeMap, io::Write};
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const BAD: &str = "Cryptomatte 名称清单无效";
// Cryptomatte's specified MurmurHash3_x86_32, seed zero, on UTF-8 names.
pub(crate) fn matte_hash(name: &str) -> u32 {
    fn mix(v: u32) -> u32 {
        v.wrapping_mul(0xcc9e2d51)
            .rotate_left(15)
            .wrapping_mul(0x1b873593)
    }
    let mut h = 0u32;
    let mut blocks = name.as_bytes().chunks_exact(4);
    for block in &mut blocks {
        h ^= mix(u32::from_le_bytes(block.try_into().unwrap()));
        h = h.rotate_left(13).wrapping_mul(5).wrapping_add(0xe6546b64);
    }
    let tail = blocks.remainder();
    let mut end = [0; 4];
    end[..tail.len()].copy_from_slice(tail);
    h ^= mix(u32::from_le_bytes(end)) ^ name.len() as u32;
    h = (h ^ (h >> 16)).wrapping_mul(0x85ebca6b);
    h = (h ^ (h >> 13)).wrapping_mul(0xc2b2ae35);
    h ^ (h >> 16)
}
pub(crate) fn matte_bits(hash: u32) -> u32 {
    if matches!((hash >> 23) & 255, 0 | 255) {
        hash ^ (1 << 23)
    } else {
        hash
    }
}
pub(crate) fn attribute(w: &mut impl Write, name: &str, ty: &str, data: &[u8]) -> Result<()> {
    write!(w, "{}\0{}\0", name, ty)?;
    w.write_all(&(data.len() as u32).to_le_bytes())?;
    w.write_all(data)?;
    Ok(())
}
pub(crate) fn manifest(labels: &Value) -> Result<(Vec<u8>, Vec<u8>, Vec<Vec<u32>>)> {
    let mut header = vec![118, 47, 49, 1, 2, 0, 0, 0];
    let mut channels = Vec::new();
    let mut ids = Vec::new();
    for (kind, key) in [("CryptoMaterial", "materials"), ("CryptoObject", "objects")] {
        let labels = labels[key].as_object().ok_or(BAD)?;
        let mut table = vec![0u32; labels.len() + 1];
        let mut manifest = BTreeMap::new();
        for (id, name) in labels {
            let name = name.as_str().ok_or(BAD)?;
            let hash = matte_hash(name);
            manifest.insert(name, format!("{hash:08x}"));
            let i = id.parse::<usize>()?;
            if i > 1000000 {
                return Err(BAD.into());
            }
            if i >= table.len() {
                table.resize(i + 1, 0);
            }
            table[i] = matte_bits(hash);
        }
        ids.push(table);
        let prefix = format!("cryptomatte/{:07x}/", matte_hash(kind) >> 4);
        for (k, v) in [
            ("name", kind),
            ("hash", "MurmurHash3_32"),
            ("conversion", "uint32_to_float32"),
            ("manifest", &serde_json::to_string(&manifest)?),
        ] {
            attribute(&mut header, &(prefix.clone() + k), "string", v.as_bytes())?;
        }
        for c in ["A", "B", "G", "R"] {
            write!(channels, "{kind}00.{c}\0")?;
            channels.extend([2, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]);
        }
    }
    Ok((header, channels, ids))
}
