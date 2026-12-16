//! Disposable, single-mount directory index. Always enumerate the live packs;
//! cached names are never an authority for opening or importing a model.
use super::{exterior, labels, list_pack, RES, TYPES};
use anyhow::{ensure, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    time::SystemTime,
};

use super::language::Names;

#[derive(Deserialize, Serialize, PartialEq, Eq)]
struct Stamp {
    length: u64,
    modified: SystemTime,
    patched: bool,
}

fn stamp(meta: &fs::Metadata, patched: bool) -> Option<Stamp> {
    Some(Stamp {
        length: meta.len(),
        modified: meta.modified().ok()?,
        patched,
    })
}

#[derive(Deserialize, Serialize)]
struct Entry {
    stamp: Option<Stamp>,
    names: Vec<String>,
}

#[derive(Deserialize, Serialize)]
struct Index {
    root: PathBuf,
    language: Option<Stamp>,
    labels: Names,
    packs: BTreeMap<String, Entry>,
}

struct Pack {
    path: PathBuf,
    stamp: Option<Stamp>,
}

fn packs(root: &Path) -> BTreeMap<String, Pack> {
    let mut files = BTreeMap::new();
    for prefix in RES {
        for kind in TYPES {
            for entry in fs::read_dir(root.join(prefix).join(kind))
                .into_iter()
                .flatten()
                .flatten()
            {
                let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
                    continue;
                };
                if !name.ends_with(".grp")
                    || name.contains("_xray")
                    || !entry.file_type().is_ok_and(|f| f.is_file())
                {
                    continue;
                }
                let stamp = entry
                    .metadata()
                    .ok()
                    .and_then(|m| stamp(&m, prefix == RES[1]));
                // Patch packs shadow base packs even at identical size and mtime.
                files.insert(
                    format!("{kind}/{name}"),
                    Pack {
                        path: entry.path(),
                        stamp,
                    },
                );
            }
        }
    }
    files
}

// Read the selected pack afresh, even when an older catalogue is on screen.
pub fn lookup(root: &Path, key: &str) -> Option<PathBuf> {
    let (kind, file) = key.split_once('/')?;
    if !TYPES.contains(&kind)
        || !file.ends_with(".grp")
        || file.contains("_xray")
        || file.contains(['\\', '/', ':'])
    {
        return None;
    }
    for prefix in RES.iter().rev() {
        let path = root.join(prefix).join(kind).join(file);
        if fs::symlink_metadata(&path).is_ok_and(|m| m.is_file()) {
            return Some(path);
        }
    }
    None
}

pub fn catalog(root: &Path, previous: Option<Value>) -> Result<Value> {
    let persist = previous.is_some();
    scan(
        root,
        previous.unwrap_or(Value::Null),
        persist,
        list_pack,
        labels,
    )
}

fn scan(
    root: &Path,
    previous: Value,
    persist: bool,
    read_names: impl Fn(&Path) -> Result<Vec<String>>,
    read_labels: impl Fn(&Path) -> Result<Names>,
) -> Result<Value> {
    let prior = serde_json::from_value::<Index>(previous)
        .ok()
        .filter(|i| i.root == root);
    let cold = prior.is_none();
    let mut index = prior.unwrap_or_else(|| Index {
        root: root.to_owned(),
        language: None,
        labels: Names::default(),
        packs: BTreeMap::new(),
    });
    let language = fs::metadata(root.join("lang.vromfs.bin"))
        .ok()
        .and_then(|m| stamp(&m, false));
    let relabel = cold || index.language != language;
    if relabel {
        let table = read_labels(root);
        index.language = if table.is_ok() { language } else { None };
        index.labels = table.unwrap_or_default();
    }
    let mut old = std::mem::take(&mut index.packs);
    let mut items = Vec::new();
    let (mut reused, mut scanned, mut skipped) = (0, 0, 0);
    for (key, pack) in packs(root) {
        let entry = match old.remove(&key) {
            Some(e) if pack.stamp.is_some() && e.stamp == pack.stamp => {
                reused += 1;
                e
            }
            _ => {
                scanned += 1;
                let Ok(names) = read_names(&pack.path) else {
                    skipped += 1;
                    continue;
                };
                Entry {
                    stamp: pack.stamp,
                    names,
                }
            }
        };
        items.extend(exterior(&key, &entry.names, &index.labels.units));
        index.packs.insert(key, entry);
    }
    ensure!(
        !items.is_empty(),
        "未找到可读取的载具资源，请检查游戏文件是否完整"
    );
    let removed = old.len();
    let mut result = json!({"root":root,"items":items,"skipped":skipped,"translated":!index.labels.units.is_empty(),"artwork":index.labels.artwork,
        "stats":{"cold":cold,"scanned":scanned,"reused":reused,"removed":removed,"relabel":relabel}});
    if persist && (cold || relabel || scanned > 0 || removed > 0) {
        result["cache"] = serde_json::to_value(index)?;
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    struct TempRoot(PathBuf);
    impl TempRoot {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!(
                "arachne-index-{}-{}",
                std::process::id(),
                SystemTime::now()
                    .duration_since(SystemTime::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            fs::create_dir(&dir).unwrap();
            let root = Self(dir);
            for prefix in RES {
                fs::create_dir_all(root.0.join(prefix).join("aircrafts")).unwrap();
            }
            fs::write(root.0.join("lang.vromfs.bin"), "first").unwrap();
            root
        }
    }
    impl Drop for TempRoot {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn titles(root: &Path) -> Result<Names> {
        let zh = fs::read_to_string(root.join("lang.vromfs.bin"))?;
        Ok(Names {
            units: [("demo".to_owned(), ["Demo".to_owned(), zh.clone()])].into(),
            artwork: [("skin/art".to_owned(), ["Art".to_owned(), zh])].into(),
        })
    }
    fn read(path: &Path) -> Result<Vec<String>> {
        Ok(vec![fs::read_to_string(path)?])
    }

    #[test]
    fn incremental_refresh_reads_only_changed_packs() {
        let root = TempRoot::new();
        let base = root.0.join(RES[0]).join("aircrafts");
        let one = base.join("one.grp");
        let two = base.join("two.grp");
        fs::write(&one, "demo").unwrap();
        let initial = scan(&root.0, Value::Null, true, read, titles).unwrap();
        let warm = scan(
            &root.0,
            initial["cache"].clone(),
            true,
            |_| panic!("reread pack"),
            |_| panic!("reread table"),
        )
        .unwrap();
        assert_eq!(warm["items"], initial["items"]);
        assert_eq!(warm["artwork"]["skin/art"][1], "first");
        assert!(warm.get("cache").is_none());
        fs::write(&two, "demo").unwrap();
        let plus = scan(
            &root.0,
            initial["cache"].clone(),
            true,
            |p| {
                assert_eq!(p, two);
                read(p)
            },
            titles,
        )
        .unwrap();
        assert_eq!(plus["items"].as_array().unwrap().len(), 2);
        fs::write(&one, "changed").unwrap();
        let changed = scan(
            &root.0,
            plus["cache"].clone(),
            true,
            |p| {
                assert_eq!(p, one);
                read(p)
            },
            titles,
        )
        .unwrap();
        assert_eq!(changed["stats"]["scanned"], 1);
        assert_eq!(changed["items"][0]["pack"], "aircrafts/two.grp");
        fs::remove_file(&one).unwrap();
        fs::write(root.0.join("lang.vromfs.bin"), "second").unwrap();
        let removed = scan(
            &root.0,
            changed["cache"].clone(),
            true,
            |_| panic!("reread on deletion"),
            titles,
        )
        .unwrap();
        assert_eq!(removed["stats"]["removed"], 1);
        assert_eq!(removed["artwork"]["skin/art"][1], "second");
        assert_eq!(removed["items"][0]["label"][1], "second");
    }

    #[test]
    fn patch_precedence_and_mount_boundaries() {
        let root = TempRoot::new();
        let key = "aircrafts/same.grp";
        let base = root.0.join(RES[0]).join(key);
        let patch = root.0.join(RES[1]).join(key);
        fs::write(&base, "demo").unwrap();
        let original = scan(&root.0, Value::Null, true, read, titles).unwrap();
        fs::copy(&base, &patch).unwrap();
        fs::File::options()
            .write(true)
            .open(&patch)
            .unwrap()
            .set_modified(fs::metadata(&base).unwrap().modified().unwrap())
            .unwrap();
        let updated = scan(&root.0, original["cache"].clone(), true, read, titles).unwrap();
        assert_eq!(updated["stats"]["scanned"], 1);
        assert_eq!(lookup(&root.0, key), Some(patch.clone()));
        fs::remove_file(&patch).unwrap();
        assert_eq!(lookup(&root.0, key), Some(base.clone()));
        assert!(lookup(&root.0, "aircrafts/../aircrafts/same.grp").is_none());
        assert!(lookup(&root.0, r"aircrafts/..\aircrafts\same.grp").is_none());
        let other = TempRoot::new();
        fs::copy(&base, other.0.join(RES[0]).join(key)).unwrap();
        let mounted = scan(&other.0, original["cache"].clone(), true, read, titles).unwrap();
        assert_eq!(mounted["stats"]["cold"], true);
        assert_eq!(mounted["stats"]["scanned"], 1);
    }

    #[test]
    fn unreadable_entries_are_retried() {
        let root = TempRoot::new();
        let base = root.0.join(RES[0]).join("aircrafts");
        for file in ["one.grp", "two.grp"] {
            fs::write(base.join(file), "demo").unwrap();
        }
        let attempts = Cell::new(0);
        let partial = scan(
            &root.0,
            json!({"broken":true}),
            true,
            |p| {
                attempts.set(attempts.get() + 1);
                if attempts.get() == 1 {
                    anyhow::bail!("busy")
                }
                read(p)
            },
            titles,
        )
        .unwrap();
        assert_eq!(partial["skipped"], 1);
        let ok = scan(&root.0, partial["cache"].clone(), true, read, titles).unwrap();
        assert_eq!(ok["stats"]["reused"], 1);
        assert_eq!(ok["stats"]["scanned"], 1);
        assert_eq!(ok["items"].as_array().unwrap().len(), 2);
    }
}
