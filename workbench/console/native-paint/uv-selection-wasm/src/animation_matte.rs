// Accumulate front-to-back coverage independently for each shutter/lens
// sample. Most pixels need one pair. Preserve rarer hits until final ranking.
use crate::matte_manifest::{attribute, manifest};
use std::collections::BTreeMap;
type Hit = (u32, f32);
#[derive(Default)]
struct Ranks {
    fast: Vec<[Hit; 2]>,
    extra: BTreeMap<usize, Vec<Hit>>,
}
impl Ranks {
    fn add(&mut self, i: usize, id: u32, weight: f32) {
        for hit in &mut self.fast[i] {
            if hit.0 == id || hit.0 == 0 {
                hit.0 = id;
                hit.1 += weight;
                return;
            }
        }
        let v = self.extra.entry(i).or_default();
        if let Some(hit) = v.iter_mut().find(|h| h.0 == id) {
            hit.1 += weight
        } else {
            v.push((id, weight))
        }
    }
    fn pair(&self, i: usize) -> [Hit; 2] {
        let mut hits = self.fast[i];
        if hits[0].1 < hits[1].1 {
            hits.swap(0, 1)
        }
        if hits[1].0 != 0 {
            if let Some(more) = self.extra.get(&i) {
                for &hit in more {
                    if hit.1 > hits[1].1 {
                        hits[1] = hit;
                        if hits[0].1 < hit.1 {
                            hits.swap(0, 1)
                        }
                    }
                }
            }
        }
        hits
    }
}
struct Matte {
    w: usize,
    h: usize,
    remaining: Vec<f32>,
    layers: [Ranks; 2],
    data: Vec<u8>,
}
impl Matte {
    fn encode(&mut self, labels: &[u8]) -> Result<(), Box<dyn std::error::Error>> {
        let (mut header, mut channels, ids) = manifest(&serde_json::from_slice(labels)?)?;
        channels.push(0);
        let (w, h) = (self.w, self.h);
        let mut rect = vec![0; 8];
        rect.extend(((w - 1) as u32).to_le_bytes());
        rect.extend(((h - 1) as u32).to_le_bytes());
        attribute(&mut header, "channels", "chlist", &channels)?;
        attribute(&mut header, "compression", "compression", &[0])?;
        for key in ["dataWindow", "displayWindow"] {
            attribute(&mut header, key, "box2i", &rect)?
        }
        attribute(&mut header, "lineOrder", "lineOrder", &[0])?;
        attribute(&mut header, "screenWindowCenter", "v2f", &[0; 8])?;
        for key in ["pixelAspectRatio", "screenWindowWidth"] {
            attribute(&mut header, key, "float", &1f32.to_le_bytes())?
        }
        header.push(0);
        let stride = 8 + 32 * w;
        let first = header.len() + 8 * h;
        header.reserve_exact((stride + 8) * h);
        for y in 0..h {
            header.extend(((first + y * stride) as u64).to_le_bytes())
        }
        for y in 0..h {
            header.extend((y as u32).to_le_bytes());
            header.extend(((stride - 8) as u32).to_le_bytes());
            for (table, ranks) in ids.iter().zip(&self.layers) {
                let base = header.len();
                header.resize(base + 16 * w, 0);
                for x in 0..w {
                    let [(a, p), (b, q)] = ranks.pair((h - 1 - y) * w + x);
                    let lookup = |id: u32| table.get(id as usize).copied().ok_or("unknown ID");
                    for (k, value) in [q.to_bits(), lookup(b)?, p.to_bits(), lookup(a)?]
                        .into_iter()
                        .enumerate()
                    {
                        let pos = base + 4 * (k * w + x);
                        header[pos..pos + 4].copy_from_slice(&value.to_le_bytes());
                    }
                }
            }
        }
        self.data = header;
        Ok(())
    }
}

// Handle lifetime is restricted to a single export frame.
#[no_mangle]
unsafe extern "C" fn matte_create(w: usize, h: usize) -> *mut Matte {
    if w == 0 || h == 0 || w > 4096 || h > 4096 || w * h > 4096 * 2160 {
        return std::ptr::null_mut();
    }
    Box::into_raw(Box::new(Matte {
        w,
        h,
        remaining: vec![0.; w * h],
        layers: std::array::from_fn(|_| Ranks {
            fast: vec![[(0, 0.); 2]; w * h],
            ..Default::default()
        }),
        data: Vec::new(),
    }))
}

#[no_mangle]
unsafe extern "C" fn matte_sample(m: &mut Matte, ptr: *const f32, weight: f32) -> bool {
    if weight > 0. {
        m.remaining.fill(weight)
    }
    let mut more = false;
    for (i, p) in std::slice::from_raw_parts(ptr, 4 * m.w * m.h)
        .chunks_exact(4)
        .enumerate()
    {
        if p[2] <= 0. || m.remaining[i] <= 0. {
            continue;
        }
        let contribution = m.remaining[i] * p[2].min(1.);
        m.remaining[i] -= contribution;
        m.layers[0].add(i, p[1] as u32, contribution);
        m.layers[1].add(i, p[0] as u32, contribution);
        more |= m.remaining[i] > 0.;
    }
    more
}
#[no_mangle]
unsafe extern "C" fn matte_encode(m: &mut Matte, ptr: *const u8, len: usize) -> usize {
    if m.encode(std::slice::from_raw_parts(ptr, len)).is_err() {
        return 0;
    }
    m.data.len()
}
#[no_mangle]
unsafe extern "C" fn matte_bytes(m: &Matte) -> *const u8 {
    m.data.as_ptr()
}
#[no_mangle]
unsafe extern "C" fn matte_free(ptr: *mut Matte) {
    drop(Box::from_raw(ptr))
}
