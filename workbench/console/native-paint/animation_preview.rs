//! Bounded playback session. The authoring clip stays immutable; pose drafts
//! replace one FK/IK track for a single sample and are then removed.
use super::{prepare_track, Clip, Track};
use serde_json::Value;

pub(crate) struct Preview {
    clip: Clip,
    layout: Value,
}
impl Preview {
    pub(crate) fn open(bytes: &[u8]) -> Option<Self> {
        let clip = Clip::prepare(serde_json::from_slice(bytes).ok()?).ok()?;
        Some(Self {
            clip,
            layout: Value::Null,
        })
    }
    pub(crate) fn sample(&mut self, frame: f64, draft: &[u8]) -> Option<Vec<u8>> {
        if !frame.is_finite() {
            return None;
        }
        let c = &mut self.clip;
        let mut pose = if draft.is_empty() {
            c.sample(frame)
        } else {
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
            let old = c.tracks.remove(slot);
            c.tracks.push(t);
            let value = c.sample(frame);
            c.tracks.pop();
            c.tracks.insert(slot, old);
            value
        };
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
        Some(bytes)
    }
}
