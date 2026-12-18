// Resolve aliases before the MMD runtime registers keys. Never merge two
// independently animated source tracks, even if their spellings normalize alike.
use super::format::vmd::VmdParsedBoneFrame;
use mmd_anim::runtime::BoneIndex;
use std::collections::{BTreeMap, HashMap, HashSet};
use unicode_normalization::UnicodeNormalization;

fn normalized(name: &str) -> String {
    name.trim()
        .nfkc()
        .collect::<String>()
        .to_ascii_lowercase()
        .replace("人差し指", "人指")
        .replace("人差指", "人指")
}

fn neutral(frame: &VmdParsedBoneFrame) -> bool {
    let [x, y, z, w] = frame.rotation;
    frame
        .translation
        .into_iter()
        .chain([x, y, z])
        .all(|v| v.abs() <= 1e-6)
        && (w.abs() - 1.).abs() <= 1e-6
}

#[derive(Default)]
pub(super) struct Matches<'a> {
    pub aliases: usize,
    pub neutral: usize,
    pub missing: Vec<&'a str>,
}

pub(super) fn register<'a, 'b>(
    names: impl Iterator<Item = (&'b str, &'b str)>,
    frames: &'a [VmdParsedBoneFrame],
    bindings: &mut HashMap<Vec<u8>, BoneIndex>,
    ik: &mut HashMap<Vec<u8>, usize>,
) -> Matches<'a> {
    let mut targets = HashMap::new();
    let mut solvers = HashMap::new();
    for (i, (name, english)) in names.enumerate() {
        if let Some(&solver) = ik.get(name.as_bytes()) {
            solvers.insert(i, solver);
        }
        for label in [name, english] {
            let key = normalized(label);
            if !key.is_empty() && !key.contains(char::REPLACEMENT_CHARACTER) {
                let target = targets.entry(key).or_insert(Some(i));
                if *target != Some(i) {
                    *target = None;
                }
            }
        }
    }
    let mut pending = BTreeMap::new();
    let mut occupied = HashSet::new();
    for frame in frames {
        let name = frame.bone_name.split('\n').next().unwrap_or_default();
        if let Some(id) = bindings.get(name.as_bytes()) {
            occupied.insert(id.0 as usize);
        } else {
            *pending.entry(name).or_insert(true) &= neutral(frame);
        }
    }
    let mut result = Matches::default();
    let mut candidates = Vec::new();
    let mut claimed = HashSet::new();
    for (name, idle) in pending {
        if idle {
            result.neutral += 1;
            continue;
        }
        let id = targets.get(&normalized(name)).copied().flatten();
        if let Some(i) = id {
            if !claimed.insert(i) {
                occupied.insert(i);
            }
        }
        candidates.push((name, id));
    }
    for (name, id) in candidates {
        if let Some(i) = id.filter(|i| !occupied.contains(i)) {
            bindings.insert(name.as_bytes().to_vec(), BoneIndex(i as u32));
            if let Some(&solver) = solvers.get(&i) {
                ik.entry(name.as_bytes().to_vec()).or_insert(solver);
            }
            result.aliases += 1;
        } else {
            result.missing.push(name);
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    fn key(name: &str, x: f32) -> VmdParsedBoneFrame {
        VmdParsedBoneFrame {
            bone_name: name.into(),
            bone_name_bytes: vec![],
            frame: 0,
            translation: [x, 0., 0.],
            rotation: [0., 0., 0., -1.],
            interpolation: vec![],
        }
    }
    #[test]
    fn registers_unique_width_and_english_aliases_and_counts_real_motion() {
        let mut map = HashMap::from([("左足ＩＫ".as_bytes().to_vec(), BoneIndex(0))]);
        let mut ik = HashMap::from([("左足ＩＫ".as_bytes().to_vec(), 3)]);
        let keys = [
            key("左足ik", 1.),
            key("LHand", 1.),
            key("左人差し指1", 1.),
            key("髪先", 0.),
            key("左袖", 0.),
            key("左袖", 0.1),
        ];
        let r = register(
            [("左足ＩＫ", ""), ("左手首", "LHand"), ("左人指１", "")].into_iter(),
            &keys,
            &mut map,
            &mut ik,
        );
        assert_eq!((r.aliases, r.neutral, r.missing), (3, 1, vec!["左袖"]));
        assert_eq!(ik["左足ik".as_bytes()], 3);
        assert_eq!(map[b"LHand".as_slice()].0, 1);
        assert_eq!(map["左人差し指1".as_bytes()].0, 2);
    }
    #[test]
    fn exact_matches_win_and_ambiguous_tracks_are_never_merged() {
        let mut map = HashMap::from([(b"Arm".to_vec(), BoneIndex(0))]);
        let keys = ["ARM", "Arm", "eye", "Hand", "HAND"].map(|s| key(s, 1.));
        let r = register(
            [("Arm", ""), ("目", "Eye"), ("左目", "Eye"), ("手", "hand")].into_iter(),
            &keys,
            &mut map,
            &mut HashMap::new(),
        );
        assert_eq!(r.missing.len(), 4);
        assert_eq!(map.len(), 1);
    }
}
