//! Keep large validated fields in private staging between restore steps.
//! Project files and the legacy tool response remain self-contained.
use super::{archive_panorama, digest_hex, require, Result, INVALID, MIB};
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::{
    value::{to_raw_value, RawValue},
    Value,
};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::Path,
};

const CHECKED_SKY: &str = "checked-sky.rgbe";
const CHANGED: &str = "恢复期间动画或全景图数据发生变化，请重新打开工程包";
const CHECKED_ANIMATION: &str = "checked-animation.json";
const CLIP_LIMIT: u64 = 64 * MIB;

fn stage_animation(folder: &Path, raw: &RawValue) -> Result<Option<String>> {
    if raw.get().len() < 512 * 1024 {
        return Ok(None);
    }
    let Some(clip) = crate::animation::Clip::prepare_archive(raw) else {
        return Ok(None);
    };
    let bytes = clip.get().as_bytes();
    if bytes.len() as u64 > CLIP_LIMIT {
        return Ok(None);
    }
    File::create_new(folder.join(CHECKED_ANIMATION))?.write_all(bytes)?;
    Ok(Some(digest_hex(Sha256::digest(bytes))))
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct CheckedMedia {
    #[serde(skip_serializing_if = "Option::is_none")]
    animation: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    panorama: Option<String>,
}

pub(super) fn stage(
    folder: &Path,
    paint: &mut IndexMap<String, &RawValue>,
    sky: Option<&[u8]>,
) -> Result<Option<CheckedMedia>> {
    // An undecodable legacy clip stays in the manifest for editor validation.
    let animation = match paint.get("animation") {
        Some(raw) => stage_animation(folder, raw)?,
        None => None,
    };
    if animation.is_some() {
        paint.shift_remove("animation");
    }
    // check_archive has already verified both RGBE values and the ZIP digest.
    let panorama = if let Some(bytes) = sky {
        File::create_new(folder.join(CHECKED_SKY))?.write_all(bytes)?;
        Some(digest_hex(Sha256::digest(bytes)))
    } else {
        None
    };
    Ok(
        (animation.is_some() || panorama.is_some()).then_some(CheckedMedia {
            animation,
            panorama,
        }),
    )
}

// The filename is always fixed here, never supplied by a project.
fn read_checked(dir: &Path, name: &str, expected: &str, limit: u64) -> Result<Vec<u8>> {
    let path = dir.join(name);
    let meta = fs::symlink_metadata(&path)?;
    require(meta.is_file() && meta.len() <= limit, CHANGED)?;
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    File::open(path)?.take(limit + 1).read_to_end(&mut bytes)?;
    require(
        bytes.len() as u64 == meta.len() && digest_hex(Sha256::digest(&bytes)) == expected,
        CHANGED,
    )?;
    Ok(bytes)
}

impl CheckedMedia {
    pub(super) fn attach(&self, paint: &mut Box<RawValue>, dir: &Path) -> Result<()> {
        let mut fields: IndexMap<String, &RawValue> = serde_json::from_str(paint.get())?;
        let animation;
        if let Some(hash) = &self.animation {
            animation = read_checked(dir, CHECKED_ANIMATION, hash, CLIP_LIMIT)?;
            let clip = serde_json::from_slice(&animation)?;
            require(fields.insert("animation".into(), clip).is_none(), CHANGED)?;
        }
        let lighting;
        if let Some(hash) = &self.panorama {
            let raw = fields.get("renderLighting").ok_or(INVALID)?;
            let value: Value = serde_json::from_str(raw.get())?;
            require(
                value["world"]["hdr"] == serde_json::json!({"rgbe":hash}),
                CHANGED,
            )?;
            let bytes = read_checked(dir, CHECKED_SKY, hash, archive_panorama::SIZE as u64)?;
            require(archive_panorama::valid(&bytes), CHANGED)?;
            lighting = archive_panorama::embed(raw, &bytes)?;
            fields.insert("renderLighting".into(), &lighting);
        }
        *paint = to_raw_value(&fields)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::super::restore_manifest;
    use super::*;
    use serde_json::json;
    use std::collections::BTreeMap;
    #[test]
    fn dense_clip_roundtrip_matches_editor_and_refuses_tampered_data() {
        let stage = std::env::temp_dir().join(format!("clip-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&stage).unwrap();
        let clip = json!({
            "start":1,"end":25,"fps":24,"tracks":[
                {"kind":"opacity","target":"a","keys":[{"frame":1,"values":[0.5],"interpolation":"linear"}]}
            ],
            "toon":{"enabled":true,"bands":3,"shadow":0.33,"lightAngle":15,"outline":0.3,
                "distanceFade":0.25,"face":0.8,"hair":1,"eye":1,"rim":1,"bloom":0.3,"aperture":0.1,
                "focus":1,"fringe":0.1,"head":"head","materials":{}}
        });
        let expected = json!(crate::animation::Clip::read(clip.clone()).unwrap());
        let input = |value: &Value| {
            // Keep this fixture cheap while forcing the large-payload path.
            let padded =
                value
                    .to_string()
                    .replacen('{', &format!("{{{}", " ".repeat(512 * 1024)), 1);
            [r#"{"paint":{"assets":{},"animation":"#, &padded, "}}"].concat()
        };
        let original = input(&clip);
        let legacy = restore_manifest(original.as_bytes(), None, &BTreeMap::new(), None).unwrap();
        assert!(legacy.checked_media.is_none() && legacy.manifest.get().contains("animation"));
        let restore =
            |s: &str| restore_manifest(s.as_bytes(), None, &BTreeMap::new(), Some(&stage)).unwrap();
        let invalid = restore(&input(&json!({"start":0})));
        assert!(invalid.checked_media.is_none() && invalid.manifest.get().contains("animation"));
        let prepared = restore(&original);
        assert!(!prepared.manifest.get().contains("animation"));
        let media = prepared.checked_media.unwrap();
        let mut paint = to_raw_value(&json!({"layers":[]})).unwrap();
        media.attach(&mut paint, &stage).unwrap();
        let view: Value = serde_json::from_str(paint.get()).unwrap();
        assert_eq!(view, json!({"layers":[],"animation":expected}));
        assert!(media.attach(&mut paint, &stage).is_err());
        fs::write(stage.join(CHECKED_ANIMATION), b"{}").unwrap();
        let mut empty = to_raw_value(&json!({})).unwrap();
        assert!(media.attach(&mut empty, &stage).is_err());
        assert_eq!(empty.get(), "{}");
        fs::remove_dir_all(stage).unwrap();
    }

    #[test]
    fn verified_sky_roundtrip_rejects_wrong_reference_or_payload() {
        let stage = std::env::temp_dir().join(format!("sky-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&stage).unwrap();
        let pixels = vec![107; archive_panorama::SIZE];
        let hash = digest_hex(Sha256::digest(&pixels));
        let view = |id: &str| {
            json!({
                "assets":{},
                "renderLighting":{"world":{"sky":"hdr","hdr":{"rgbe":id}}}
            })
        };
        let raw = serde_json::to_vec(&json!({"paint":view(&hash)})).unwrap();
        let projected =
            restore_manifest(&raw, Some(&pixels), &BTreeMap::new(), Some(&stage)).unwrap();
        assert_eq!(projected.manifest.get(), std::str::from_utf8(&raw).unwrap());
        let media = projected.checked_media.unwrap();
        let mut wrong = to_raw_value(&view(&"0".repeat(64))).unwrap();
        assert!(media.attach(&mut wrong, &stage).is_err());
        let mut paint = to_raw_value(&view(&hash)).unwrap();
        media.attach(&mut paint, &stage).unwrap();
        assert!(paint.get().contains(r#""hdr":"a2tra2tr"#));
        assert!(paint.get().len() > pixels.len());
        fs::write(stage.join(CHECKED_SKY), b"broken").unwrap();
        let mut original = to_raw_value(&view(&hash)).unwrap();
        assert!(media.attach(&mut original, &stage).is_err());
        assert_eq!(original.get(), view(&hash).to_string());
        fs::remove_dir_all(stage).unwrap();
    }
}
