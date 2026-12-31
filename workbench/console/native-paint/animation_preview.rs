//! Bounded playback session. The authoring clip stays immutable; pose drafts
//! replace one FK/IK track for a single sample and are then removed.
use super::{motion::PackedPlayback, prepare_track, Clip, Track};
use serde_json::Value;

pub(crate) struct Preview {
    clip: Clip,
    output: PoseWriter,
}
// A draft moves its track to the end. A different track or activation flag
// changes the wire layout; key values and limits alone do not.
#[derive(Clone, Copy, PartialEq, Eq)]
struct DraftLayout {
    slot: usize,
    muted: bool,
    solo: bool,
}
#[derive(Default)]
struct PoseWriter {
    layout: Value,
    plan: Option<(Option<DraftLayout>, bool, PackedPlayback)>,
}
impl Preview {
    pub(crate) fn open(bytes: &[u8]) -> Option<Self> {
        let clip = Clip::prepare(serde_json::from_slice(bytes).ok()?).ok()?;
        Some(Self {
            clip,
            output: PoseWriter::default(),
        })
    }
    // Sliding windows of a single immutable clip. Only replace complete
    // linear keys, never targets, rig topology, constraints or authoring data.
    // Rows are [track index, key count, (frame, values...) * count].
    pub(crate) fn slide(&mut self, mut rows: &[f64]) -> Option<()> {
        let tracks = &mut self.clip.tracks;
        let mut total: usize = tracks.iter().map(|t| t.keys.len()).sum();
        let mut updates = Vec::new();
        let mut next_index = 0;
        while !rows.is_empty() {
            let (&[index, count], rest) = rows.split_first_chunk::<2>()?;
            let i = index as usize;
            let n = count as usize;
            let t = tracks.get(i)?;
            if i < next_index
                || index != i as f64
                || n == 0
                || count != n as f64
                || !matches!(t.kind.as_str(), "bone" | "shape" | "camera" | "object")
                // A spline path or rotation limit needs lane indices but
                // doesn't change the representation of complete linear keys.
                || t.route.is_some()
                || !t.modifiers.is_empty()
                || t.keys.iter().any(|k| {
                    k.interpolation != "linear"
                        || k.ease.is_some()
                        || k.channels.is_some()
                        || !k.curves.is_empty()
                })
            {
                return None;
            }
            next_index = i + 1;
            let stride = 1 + t.keys.first()?.values.len();
            let (data, rest) = rest.split_at_checked(n.checked_mul(stride)?)?;
            let mut previous = -1.;
            for key in data.chunks_exact(stride) {
                let frame = key[0];
                if frame <= previous
                    || frame > 100000.
                    || frame.fract() != 0.
                    || !super::valid(&t.kind, &key[1..])
                {
                    return None;
                }
                previous = frame;
            }
            total = total.checked_sub(t.keys.len())?.checked_add(n)?;
            updates.push((i, data, stride));
            rows = rest;
        }
        if total > crate::capacity::KEYS {
            return None;
        }
        // Validate the entire update before touching the last usable pose.
        for (i, data, stride) in updates {
            let t = &mut tracks[i];
            let count = data.len() / stride;
            if count != t.keys.len() {
                t.keys.resize_with(count, || super::Key {
                    frame: 0,
                    values: vec![0.; stride - 1],
                    interpolation: "linear".into(),
                    ease: None,
                    channels: None,
                    curves: Default::default(),
                });
                for lane in &mut t.lanes {
                    lane.clear();
                    lane.extend(0..count);
                }
            }
            for (key, row) in t.keys.iter_mut().zip(data.chunks_exact(stride)) {
                key.frame = row[0] as u32;
                key.values.copy_from_slice(&row[1..]);
            }
        }
        Some(())
    }
    // A timing drag separates a channel from its original row. Build the
    // same per-component indices as prepare_track for this single query.
    // Complete linear rows have no orbit or handle data coupled to a lane.
    pub(crate) fn sparse_curve(
        &mut self,
        axis: usize,
        count: u32,
        first: f64,
        last: f64,
        masks: &[f64],
    ) -> Option<Vec<u8>> {
        let t = self.clip.tracks.first_mut()?;
        if !t.packed_only
            || !t.lanes.is_empty()
            || t.keys.len() != masks.len()
            || t.keys.iter().any(|k| k.interpolation != "linear")
        {
            return None;
        }
        let width = t.keys.first()?.values.len();
        let mut lanes = vec![Vec::new(); width];
        for (row, &value) in masks.iter().enumerate() {
            let mask = value as u32;
            if mask == 0 || mask >= 1 << width || value != mask as f64 {
                return None;
            }
            for (i, lane) in lanes.iter_mut().enumerate() {
                if mask & (1 << i) != 0 {
                    lane.push(row);
                }
            }
        }
        t.lanes = lanes;
        t.packed_only = false;
        let result = self.curve(axis, count, first, last);
        let t = &mut self.clip.tracks[0];
        t.lanes = Vec::new();
        t.packed_only = true;
        result
    }

    // Sample raw track values directly, without computing a full rig pose.
    #[cfg(target_arch = "wasm32")]
    pub(crate) fn curve(&self, axis: usize, count: u32, first: f64, last: f64) -> Option<Vec<u8>> {
        let result = self.clip.curves(&[axis], count, Some([first, last])).ok()?;
        serde_json::to_vec(&result).ok()
    }

    pub(crate) fn bake(&self, start: u32, count: u32) -> Result<Vec<u8>, String> {
        self.clip.bake_window(start, count)
    }

    pub(crate) fn sample(&mut self, frame: f64, draft: &[u8]) -> Option<Vec<u8>> {
        if !frame.is_finite() {
            return None;
        }
        let c = &mut self.clip;
        if draft.is_empty() {
            return self.output.sample(c, frame, None);
        }
        let mut t: Track = serde_json::from_slice(draft).ok()?;
        if !matches!(t.kind.as_str(), "bone" | "ik")
            || t.keys.len() != 1
            || t.route.is_some()
            || t.parent.is_some()
            || !super::name(&t.target)
            || !c.drivers.is_empty()
            || !c.strips.is_empty()
        {
            return None;
        }
        prepare_track(&mut t).ok()?;
        let slot = c
            .tracks
            .iter()
            .position(|v| v.kind == t.kind && v.target == t.target)?;
        let draft = DraftLayout {
            slot,
            muted: t.muted,
            solo: t.solo,
        };
        let old = c.tracks.remove(slot);
        c.tracks.push(t);
        let result = self.output.sample(c, frame, Some(draft));
        c.tracks.pop();
        c.tracks.insert(slot, old);
        result
    }
}

impl PoseWriter {
    fn sample(&mut self, c: &Clip, frame: f64, draft: Option<DraftLayout>) -> Option<Vec<u8>> {
        // The first cut can add a camera or remove its aim metadata.
        // Further cuts change values only, including on backward seeks.
        let camera = c.camera_at(frame);
        let cut = camera.is_some();
        if let Some((layout, prior_cut, plan)) = &mut self.plan {
            if *layout == draft && *prior_cut == cut {
                return Some(plan.sample(c, frame, camera));
            }
        }
        self.plan = None;
        let mut pose = c.sample(frame);
        // LE u32 metadata offset, LE doubles, optional changed JSON layout.
        // Carry the extra fields verbatim (including camera cuts and parents).
        let mut bytes = vec![0; 4];
        for row in pose.as_array_mut()? {
            let values = row["values"].take();
            let values = values.as_array()?;
            row["values"] = Value::from(values.len());
            for v in values {
                bytes.extend_from_slice(&v.as_f64()?.to_le_bytes());
            }
            if let Some(matrix) = row.get_mut("matrix") {
                let rows = matrix.as_array()?;
                if rows.len() != 3 {
                    return None;
                }
                for r in rows {
                    let r = r.as_array()?;
                    if r.len() != 4 {
                        return None;
                    }
                    for x in r {
                        bytes.extend_from_slice(&x.as_f64()?.to_le_bytes());
                    }
                }
                *matrix = Value::Bool(true);
            }
        }
        let offset = bytes.len() as u32;
        bytes[..4].copy_from_slice(&offset.to_le_bytes());
        if self.layout != pose {
            serde_json::to_writer(&mut bytes, &pose).ok()?;
            self.layout = pose;
        }
        self.plan = PackedPlayback::prepare(c, cut).map(|plan| (draft, cut, plan));
        Some(bytes)
    }
}
