//! Only display names from the local language archive. Never infer names
//! from a texture filename, a description, or a partial match.
use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::Path,
};

pub type Titles = BTreeMap<String, [String; 2]>;

#[derive(Default, Deserialize, Serialize)]
pub struct Names {
    pub units: Titles,
    pub artwork: Titles,
}

#[derive(Clone, Copy)]
enum Table {
    Units,
    Decals,
    Skins,
}

fn read(table: Table, bytes: &[u8]) -> Result<Titles> {
    let mut csv = csv::ReaderBuilder::new()
        .delimiter(b';')
        .flexible(true)
        .from_reader(bytes);
    let header = csv.headers()?;
    let column = |name: &str| header.iter().position(|c| c.contains(name));
    let en = column("<English>").context("缺少英文列")?;
    let zh = column("<Chinese>");
    let mut names = Titles::new();
    let mut ambiguous = BTreeSet::new();
    for row in csv.records().flatten() {
        let Some(key) = row.get(0) else { continue };
        let key = key.trim().to_ascii_lowercase();
        let id = match table {
            Table::Units => key.strip_suffix("_shop"),
            Table::Decals | Table::Skins => {
                let Some((scope, name)) = key.split_once('/') else {
                    continue;
                };
                if scope.is_empty()
                    || name.is_empty()
                    || name.contains('/')
                    || name == "desc"
                    || (scope == "decals") != matches!(table, Table::Decals)
                {
                    continue;
                }
                Some(key.as_str())
            }
        };
        let Some(id) = id else { continue };
        let clean = |value: &str| value.trim().replace('\u{200b}', "");
        let title = [
            clean(row.get(en).unwrap_or_default()),
            clean(zh.and_then(|i| row.get(i)).unwrap_or_default()),
        ];
        if title.iter().all(String::is_empty) {
            continue;
        }
        if !matches!(table, Table::Units) {
            if title
                .iter()
                .any(|s| s.chars().count() > 160 || s.contains(char::is_control))
            {
                continue;
            }
            if names.get(id).is_some_and(|t| t != &title) {
                ambiguous.insert(id.to_owned());
            }
        }
        names.insert(id.to_owned(), title);
    }
    for key in ambiguous {
        names.remove(&key);
    }
    Ok(names)
}

pub fn labels(root: &Path) -> Result<Names> {
    let vfs = wt_unpack::vromfs::Vromfs::parse(&fs::read(root.join("lang.vromfs.bin"))?)?;
    let units = read(
        Table::Units,
        &vfs.get("lang/units.csv").context("缺少载具名称表")?.data,
    )?;
    let mut artwork = Titles::new();
    for (table, file) in [
        (Table::Decals, "lang/unlocks_decals.csv"),
        (Table::Skins, "lang/unlocks_skins.csv"),
    ] {
        if let Some(data) = vfs.get(file) {
            artwork.extend(read(table, &data.data).unwrap_or_default());
        }
    }
    Ok(Names { units, artwork })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn names_only_and_no_ambiguous_keys() {
        let csv = r#"id;<Chinese>;<English>
"decals/rose";"花;花";"A ""rose"""
decals/rose/desc;说明;Description
decals/group/events;活动;Events
decals/repeat;甲;A
decals/repeat;乙;B
sample/snow;雪;Snow
sample/snow/desc;说明;Description
skin/blue;蓝;Blue
skin/blank;;
"#;
        let decals = read(Table::Decals, csv.as_bytes()).unwrap();
        assert_eq!(decals.len(), 1);
        assert_eq!(decals["decals/rose"], ["A \"rose\"", "花;花"]);
        let skins = read(Table::Skins, csv.as_bytes()).unwrap();
        assert_eq!(skins.len(), 2);
        assert_eq!(skins["sample/snow"], ["Snow", "雪"]);
        assert_eq!(skins["skin/blue"], ["Blue", "蓝"]);
    }
    #[test]
    fn english_fallback_without_chinese_column() {
        let rows = read(
            Table::Units,
            b"id;<English>\nexample_shop;Example\nexample_desc;Description",
        )
        .unwrap();
        assert_eq!(rows["example"], ["Example", ""]);
    }
}
