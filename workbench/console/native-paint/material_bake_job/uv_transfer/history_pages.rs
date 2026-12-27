//! Some older projects recorded A→B on the primary image, moved only
//! secondary UDIMs, then recorded B'→C. Verify the entire chain, not just
//! a bounding box or approximate corner counts, before omitting a resample.
use super::{LayoutChange, Result, LIMIT};
use base64::{engine::general_purpose::STANDARD, read::DecoderReader};
use flate2::read::ZlibDecoder;
use std::io::Read;

fn page(face: &[u8]) -> Option<u32> {
    let read = |p: &[u8]| f32::from_le_bytes(p.try_into().unwrap()) as f64;
    let mut u = [0.; 3];
    let mut v = [0.; 3];
    for (i, p) in face.chunks_exact(8).enumerate() {
        u[i] = read(&p[..4]);
        v[i] = 1. - read(&p[4..]);
    }
    let axis = |p: [f64; 3], max: f64| {
        let start = (p.iter().sum::<f64>() / 3.).floor();
        ((0.0..max).contains(&start) && p.iter().all(|x| (start..=start + 1.).contains(x)))
            .then_some(start as u32)
    };
    let tile = 1001 + axis(u, 10.)? + 10 * axis(v, 100.)?;
    (tile <= 1999).then_some(tile)
}

// Only a discontinuity *entirely* in the same secondary page at all
// four endpoints is irrelevant to the shared 1001 raster. Require an
// unchanged ordering of matching primary faces, and no paint boundary.
pub(super) fn continuous(a: &LayoutChange, b: &LayoutChange) -> Result<bool> {
    if a.layers != b.layers {
        return Ok(false);
    }
    const BLOCK: u64 = 48 * 1024;
    let mut streams = [&a.from, &a.to, &b.from, &b.to]
        .map(|s| ZlibDecoder::new(DecoderReader::new(s.as_bytes(), &STANDARD)));
    let mut blocks = [const { Vec::new() }; 4];
    let mut n = 0;
    let mut primary = false;
    let mut secondary = false;
    loop {
        for (stream, bytes) in streams.iter_mut().zip(&mut blocks) {
            bytes.clear();
            stream.by_ref().take(BLOCK).read_to_end(bytes)?;
        }
        let len = blocks[0].len();
        n += len as u64;
        if n > LIMIT || len % 24 != 0 || blocks.iter().any(|b| b.len() != len) {
            return Ok(false);
        }
        for i in (0..len).step_by(24) {
            let face = blocks.each_ref().map(|b| &b[i..i + 24]);
            if face[1] == face[2] {
                if !primary && face.iter().all(|f| page(f) == Some(1001)) {
                    primary = true;
                }
                if face.iter().any(|f| {
                    f.chunks_exact(4)
                        .any(|c| !f32::from_le_bytes(c.try_into().unwrap()).is_finite())
                }) {
                    return Err("UV 对应表坐标无效".into());
                }
            } else {
                let Some(tile) = page(face[1]).filter(|n| *n > 1001) else {
                    return Ok(false);
                };
                if face.iter().any(|f| page(f) != Some(tile)) {
                    return Ok(false);
                }
                secondary = true;
            }
        }
        if len < BLOCK as usize {
            return Ok(primary && secondary);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine;
    use flate2::{write::ZlibEncoder, Compression};
    use serde_json::json;
    use std::io::Write;
    fn frame(inside: f32, u: f32, v: f32) -> String {
        let mut z = ZlibEncoder::new(Vec::new(), Compression::fast());
        for p in [
            inside,
            0.,
            0.,
            0.25,
            0.25,
            0.75,
            u,
            v,
            u + 0.1,
            v,
            u,
            v + 0.1,
        ] {
            z.write_all(&p.to_le_bytes()).unwrap();
        }
        STANDARD.encode(z.finish().unwrap())
    }
    #[test]
    fn only_disjoint_secondary_faces_can_bridge_a_gap() {
        let a = frame(0.2, 1.2, -0.8);
        let b = frame(0.3, 1.2, -0.8);
        let mid = frame(0.3, 1.5, -0.2);
        let d = frame(0.5, 1.5, -0.2);
        let change = |from: &str, to: &str, paint: u32| -> LayoutChange {
            serde_json::from_value(
                json!({"from":from,"to":to,"layers":[{"id":"Ink","strokes":0,"paint":paint}]}),
            )
            .unwrap()
        };
        let first = change(&a, &b, 0);
        let last = change(&mid, &d, 0);
        assert!(continuous(&first, &last).unwrap());
        assert!(!continuous(&first, &change(&mid, &d, 1)).unwrap());
        for broken in [
            frame(0.301, 1.5, -0.2), // primary changed between operations
            frame(0.3, 0.95, -0.2),  // straddles the 1011/1012 boundary
            frame(0.3, 2.2, -0.2),   // different secondary page
            frame(0.3, 0.5, 0.5),    // enters the primary page
            frame(0.3, -0.4, 0.2),   // negative U repeating material
        ] {
            assert!(!continuous(&first, &change(&broken, &d, 0)).unwrap());
        }
        assert!(!continuous(&change(&frame(0.2, 0.4, 0.4), &b, 0), &last).unwrap());
        assert!(!continuous(&first, &change(&mid, &frame(0.5, 0.4, 0.4), 0)).unwrap());
    }
}
