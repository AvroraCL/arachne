//! Only audio explicitly attached to the animation is portable. Legacy audio
//! describes browser-local samples, even when a matching digest is on disk.
use crate::archive_json::is_digest;
use serde::Deserialize;
use serde_json::{value::RawValue, Value};
use std::collections::BTreeSet;

pub(crate) const MAX_BYTES: u64 = 64 * 1024 * 1024;
pub(crate) const SCHEMA: u64 = 3;
const BAD: &str = "工程音轨清单无效";
type Ids<'a> = BTreeSet<&'a str>;

#[derive(Deserialize)]
struct Track<'a> {
    id: &'a str,
    #[serde(default)]
    packed: bool,
}

#[derive(Deserialize)]
struct Tracks<'a> {
    #[serde(borrow)]
    audio: Option<Track<'a>>,
    #[serde(borrow, default)]
    sounds: Vec<Track<'a>>,
}

impl<'a> Tracks<'a> {
    fn ids(self) -> Result<Ids<'a>, &'static str> {
        if self.sounds.len() > 16 || self.audio.is_some() && !self.sounds.is_empty() {
            return Err(BAD);
        }
        let mut ids = Ids::new();
        for track in self.audio.into_iter().chain(self.sounds) {
            if track.packed {
                if !is_digest(track.id) {
                    return Err(BAD);
                }
                ids.insert(track.id);
            }
        }
        Ok(ids)
    }
}

// Skip unrelated animation data, including baked skeletons and waveform peaks.
pub(crate) fn from_clip(clip: Option<&RawValue>) -> Result<Ids<'_>, &'static str> {
    match clip {
        Some(c) if c.get() != "null" => serde_json::from_str::<Tracks>(c.get())
            .map_err(|_| BAD)?
            .ids(),
        _ => Ok(Ids::new()),
    }
}

pub(crate) fn from_paint(paint: Option<&RawValue>) -> Result<Ids<'_>, &'static str> {
    #[derive(Deserialize)]
    struct Paint<'a> {
        #[serde(borrow)]
        animation: Option<&'a RawValue>,
    }
    match paint {
        Some(p) => from_clip(
            serde_json::from_str::<Paint>(p.get())
                .map_err(|_| BAD)?
                .animation,
        ),
        None => Ok(Ids::new()),
    }
}

pub(crate) fn references<'a>(manifest: &'a Value, report: &Value) -> Result<Ids<'a>, &'static str> {
    let clip = &manifest["paint"]["animation"];
    let ids = if clip.is_null() {
        Ids::new()
    } else {
        Tracks::deserialize(clip).map_err(|_| BAD)?.ids()?
    };
    if (report["editable"]["environment"]["schema"] == SCHEMA) == ids.is_empty() {
        return Err(BAD);
    }
    Ok(ids)
}

pub(crate) fn member(id: &str) -> String {
    format!("editable/audio/{id}")
}

pub(crate) fn file(id: &str) -> String {
    format!("audio-{id}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, value::to_raw_value};

    #[test]
    fn portable_audio_is_unique_and_never_sourced_from_local_only_tracks() {
        let id = "1".repeat(64);
        let other = "2".repeat(64);
        let track = json!({"id":id,"packed":true});
        let paint = json!({"animation":{"sounds":[track,track,{"id":other}]}});
        let raw = to_raw_value(&paint).unwrap();
        let expected = BTreeSet::from([id.as_str()]);
        assert_eq!(from_paint(Some(&raw)).unwrap(), expected);
        let doc = json!({"paint":paint});
        let report = json!({"editable":{"environment":{"schema":SCHEMA}}});
        assert_eq!(references(&doc, &report).unwrap(), expected);
        assert!(references(&doc, &Value::Null).is_err());
        let local = json!({"paint":{"animation":{"audio":{"id":id}}}});
        assert!(references(&local, &Value::Null).unwrap().is_empty());
        assert!(references(&local, &report).is_err());
    }

    #[test]
    fn clips_cannot_supply_audio_paths_or_an_unbounded_asset_list() {
        let entry = json!({"id":"3".repeat(64),"packed":true});
        for clip in [
            json!({"audio":{"id":"../sound.wav","packed":true}}),
            json!({"audio":{"id":"A".repeat(64),"packed":true}}),
            json!({"audio":entry,"sounds":[entry]}),
            json!({"sounds":vec![&entry;17]}),
            json!({"sounds":[{"id":"1".repeat(64),"packed":"yes"}]}),
        ] {
            assert!(from_clip(Some(&to_raw_value(&clip).unwrap())).is_err());
        }
    }
}
