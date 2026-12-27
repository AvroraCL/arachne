//! Sparse proof for growing selections. Reuse old pixels only if every
//! previously edited triangle is selected again and the complete intervening
//! tile layout still agrees. A missing proof keeps exact-set reuse intact.
use super::Job;
use crate::file_hash::digest_hex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

// Cap optional history overhead for checkerboard face selections. Exceeding
// the cap disables this optimization only, never the underlying UV edit.
const MAX_RUNS: usize = 4096;
type Range = [usize; 2]; // [first, past last) in material corner order

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Scope {
    id: String,
    pub(super) runs: Vec<Range>,
}

fn layout(job: &Job, positions: &[[f64; 2]]) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(b"tile-layout-v1");
    h.update((job.parts.len() as u64).to_le_bytes());
    for &n in job.parts.iter().flatten() {
        h.update((n as u64).to_le_bytes());
    }
    for face in positions.chunks_exact(3) {
        // UVs on an independent page may vary but its tile ID and corner
        // ordering must agree. Use a non-finite marker impossible in a GLB
        // accepted by decode(). Crossing or ambiguous faces still hash raw.
        let mut block = [0; 24];
        if let Some(other) = super::super::face_page([face[0], face[1], face[2]])
            .filter(|&page| page as usize != job.tile)
        {
            block[..4].copy_from_slice(&f32::NAN.to_le_bytes());
            block[4..8].copy_from_slice(&other.to_le_bytes());
        } else {
            for (bytes, &v) in block.chunks_exact_mut(4).zip(face.iter().flatten()) {
                bytes.copy_from_slice(&(v as f32).to_le_bytes());
            }
        }
        h.update(block);
    }
    h.finalize().into()
}

// Independently bind these ranges to the exact-set signature. Old archives
// and the existing material-fork checksum remain byte-for-byte compatible.
fn signature(layout: &[u8; 32], at: &str, runs: &[Range]) -> String {
    let mut h = Sha256::new();
    h.update(layout);
    h.update(at.as_bytes());
    for &n in runs.iter().flatten() {
        h.update((n as u64).to_le_bytes());
    }
    digest_hex(h.finalize())
}

pub(super) struct Selection {
    before: [u8; 32],
    after: [u8; 32],
    runs: Vec<Range>,
}

impl Selection {
    pub fn new(job: &Job, src: &[[f64; 2]], dst: &[[f64; 2]]) -> Option<Self> {
        (job.remember && !job.parts.is_empty()).then(|| Self {
            before: layout(job, src),
            after: layout(job, dst),
            runs: Vec::new(),
        })
    }
    pub fn cleared(&self) -> Self {
        Self {
            runs: Vec::new(),
            ..*self
        }
    }
    pub fn include(&mut self, i: usize) {
        if self.runs.len() > MAX_RUNS {
            return;
        }
        match self.runs.last_mut() {
            Some([_, end]) if *end == i => *end += 3,
            _ => self.runs.push([i, i + 3]),
        }
    }
    pub fn record(&self, at: &str) -> Option<Scope> {
        (self.runs.len() <= MAX_RUNS).then(|| Scope {
            id: signature(&self.after, at, &self.runs),
            runs: self.runs.clone(),
        })
    }
    pub fn matches(&self, prior: &Scope, at: &str) -> bool {
        !prior.runs.is_empty()
            && prior.runs.len() <= MAX_RUNS
            && prior.id == signature(&self.before, at, &prior.runs)
    }
    // Linear merge of sorted, non-overlapping ranges. Return offsets in the
    // compact stream for prior triangles, skipping newly selected triangles.
    pub fn offsets(&self, prior: &Scope) -> Option<Vec<Range>> {
        self.ranges(&prior.runs)
    }

    fn ranges(&self, runs: &[Range]) -> Option<Vec<Range>> {
        if self.runs.len() > MAX_RUNS {
            return None;
        }
        let (mut pos, mut base, mut prev) = (0, 0, 0);
        let mut offsets = Vec::with_capacity(runs.len());
        for &[first, end] in runs {
            if first < prev || first >= end || first % 3 != 0 || end % 3 != 0 {
                return None;
            }
            prev = end;
            loop {
                let &[a, b] = self.runs.get(pos)?;
                if first >= b {
                    base += b - a;
                    pos += 1;
                    continue;
                }
                if first < a || end > b {
                    return None;
                }
                offsets.push([base + (first - a), base + (end - a)]);
                break;
            }
        }
        Some(offsets)
    }
}

pub(super) fn overlay(
    output: &mut [[f64; 2]],
    source: &[[f64; 2]],
    ranges: &[Range],
) -> Option<()> {
    let mut cursor = 0;
    for &[a, b] in ranges {
        let stop = cursor + (b - a);
        output
            .get_mut(a..b)?
            .copy_from_slice(source.get(cursor..stop)?);
        cursor = stop;
    }
    (cursor == source.len()).then_some(())
}

impl Selection {
    // Carry a single bounded union of the affected charts, never a chain
    // of revisions. This is only an additional quality optimization.
    pub fn union(
        &self,
        prior: &Scope,
        from: &str,
        moved: &[[f64; 2]],
        at: &str,
    ) -> Option<(Scope, Vec<[f64; 2]>)> {
        if self.runs.len() > MAX_RUNS {
            return None;
        }
        let mut list = [self.runs.as_slice(), prior.runs.as_slice()].concat();
        list.sort_unstable();
        let mut runs: Vec<Range> = Vec::new();
        for [a, b] in list {
            if b <= a || a % 3 != 0 || b % 3 != 0 {
                return None;
            }
            match runs.last_mut() {
                Some([_, end]) if a <= *end => *end = (*end).max(b),
                _ => runs.push([a, b]),
            }
        }
        if runs.len() > MAX_RUNS {
            return None;
        }
        let n = runs
            .iter()
            .try_fold(0usize, |t, [a, b]| t.checked_add(b - a))?;
        if n > 1 << 20 {
            return None;
        }
        let merged = Selection { runs, ..*self };
        let mut points = vec![[0.; 2]; n];
        overlay(&mut points, moved, &merged.ranges(&self.runs)?)?;
        // The older authored coordinates win where the edits overlapped.
        // Decode only after checking the aggregate size. A malformed optional
        // history must not prevent a safe projection of the current pixels.
        let uv = super::decode(from).ok()?;
        overlay(&mut points, &uv, &merged.offsets(prior)?)?;
        Some((merged.record(at)?, points))
    }
}
