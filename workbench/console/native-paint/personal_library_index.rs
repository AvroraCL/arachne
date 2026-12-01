//! Versioned personal library index and metadata edits.
use crate::personal_library_files::{
    checked_asset_path, copy_resources, prepare_import, raw, write_index, Asset, Fields, Kind,
    TextFile,
};
use indexmap::IndexMap;
use serde::{de, Deserialize, Deserializer, Serialize};
use serde_json::{value::RawValue, Value};
use std::collections::HashSet;
use std::fmt;
use std::fs;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use unicode_normalization::UnicodeNormalization;

type Result<T> = std::result::Result<T, LibraryError>;
const INVALID_INDEX: &str = "个人库索引损坏";
const INVALID_NAME: &str = "资源名称须为 1–100 个字符";
const INVALID_TAG: &str = "标签须为 1–24 个字符";
const INVALID_PATCH: &str = "个人资源属性无效";
const LIMIT: usize = 1000;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LibraryError {
    error: String,
    status: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    current_revision: Option<f64>,
}

impl LibraryError {
    fn at(status: u16, error: impl Into<String>) -> Self {
        Self {
            error: error.into(),
            status,
            current_revision: None,
        }
    }

    fn invalid_index() -> Self {
        Self::at(500, INVALID_INDEX)
    }
}

impl From<&str> for LibraryError {
    fn from(error: &str) -> Self {
        Self::at(400, error)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", rename_all_fields = "camelCase")]
enum Request {
    Read {
        path: PathBuf,
    },
    CheckSave {
        path: PathBuf,
        #[serde(default)]
        revision: Value,
    },
    Import {
        path: PathBuf,
        id: Value,
        #[serde(default)]
        revision: Value,
        existing: Fields,
        placement: bool,
        placement_is_object: bool,
        presets: PathBuf,
    },
    Save {
        path: PathBuf,
        #[serde(default)]
        revision: Value,
        capture: Capture,
        source: PathBuf,
        destination: PathBuf,
        presets: PathBuf,
        preset: Option<Box<RawValue>>,
    },
    Update {
        path: PathBuf,
        #[serde(default)]
        revision: Value,
        id: Value,
        patch: Box<RawValue>,
        updated: String,
    },
    Remove {
        path: PathBuf,
        id: Value,
        #[serde(default)]
        revision: Value,
    },
    Asset {
        path: PathBuf,
        directory: PathBuf,
        id: Value,
        asset_id: Value,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Capture {
    kind: Value,
    resource_id: Value,
    name: Option<Box<RawValue>>,
    source_record: Option<Box<RawValue>>,
    assets: Fields,
    dependencies: Vec<String>,
    updated: String,
}

#[derive(Deserialize)]
struct Recipe<'a> {
    #[serde(borrow)]
    layers: Vec<&'a RawValue>,
}

#[derive(Deserialize)]
struct LayerSummary {
    kind: String,
    visible: Option<bool>,
    values: Option<LayerValues>,
}

#[derive(Deserialize)]
struct LayerValues {
    color: Option<String>,
}

struct Index {
    header: Fields,
    items: Fields,
    revision: f64,
}

fn field<'a>(fields: &'a Fields, key: &str) -> Option<&'a str> {
    fields.get(key).map(|value| value.get())
}

impl Index {
    fn open(path: &Path) -> Result<Self> {
        let bytes = match fs::read(path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                br#"{"schemaVersion":1,"revision":0,"items":{}}"#.to_vec()
            }
            Err(error) => return Err(LibraryError::at(500, format!("无法读取个人库：{error}"))),
        };
        let header: Fields =
            serde_json::from_slice(&bytes).map_err(|_| LibraryError::invalid_index())?;
        let number =
            |key| field(&header, key).and_then(|value| serde_json::from_str::<f64>(value).ok());
        if number("schemaVersion") != Some(1.0) {
            return Err(LibraryError::invalid_index());
        }
        let revision = number("revision")
            .filter(|n| n.fract() == 0.0)
            .ok_or_else(LibraryError::invalid_index)?;
        let items: Fields = serde_json::from_str(field(&header, "items").unwrap_or_default())
            .map_err(|_| LibraryError::invalid_index())?;
        Ok(Self {
            header,
            items,
            revision,
        })
    }

    fn expected(path: &Path, revision: &Value) -> Result<Self> {
        let index = Self::open(path)?;
        if revision.as_f64() != Some(index.revision) {
            return Err(LibraryError {
                error: "个人库已被其他窗口修改，请刷新后重试".into(),
                status: 409,
                current_revision: Some(index.revision),
            });
        }
        Ok(index)
    }

    fn entry(&self, id: &str) -> Result<&RawValue> {
        self.items
            .get(id)
            .map(Box::as_ref)
            .ok_or_else(|| LibraryError::at(404, "个人资源不存在"))
    }

    fn slots(&self) -> Result<()> {
        if self.items.len() >= LIMIT {
            return Err("个人库最多 1000 项".into());
        }
        Ok(())
    }

    fn save(mut self, path: PathBuf) -> Result<Self> {
        self.revision += 1.0;
        let revision =
            RawValue::from_string(format!("{:.0}", self.revision)).expect("finite integer");
        self.header.insert("revision".into(), revision);
        self.header.insert("items".into(), raw(&self.items));
        let text = serde_json::to_string_pretty(&self.header).expect("index is JSON") + "\n";
        write_index(path, text).map_err(|error| LibraryError::at(400, error.to_string()))?;
        Ok(self)
    }
}

fn key(value: &Value) -> Result<&str> {
    value
        .as_str()
        .filter(|id| {
            (1..=100).contains(&id.len())
                && id
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
        })
        .ok_or_else(|| "资源编号无效".into())
}

impl Capture {
    fn entry(self, preset: Option<&RawValue>) -> Result<(String, Fields)> {
        let kind: Kind = serde_json::from_value(self.kind).map_err(|_| "资源类型无效")?;
        let resource = key(&self.resource_id)?;
        let recipe: Option<Recipe<'_>> = preset
            .map(|raw| serde_json::from_str(raw.get()).map_err(|_| "智能材质格式无效"))
            .transpose()?;
        let source = match kind {
            Kind::Images => self.assets.get(resource).map(Box::as_ref),
            Kind::SmartMaterials => recipe
                .as_ref()
                .and_then(|recipe| recipe.layers.first().copied()),
            _ => self.source_record.as_deref(),
        };
        let source: Fields = serde_json::from_str(
            source
                .ok_or_else(|| LibraryError::at(404, "项目资源不存在"))?
                .get(),
        )
        .map_err(|_| "个人资源属性无效")?;
        let id = uuid::Uuid::new_v4().to_string();
        let name = name(
            self.name
                .as_deref()
                .map(RawValue::get)
                .or_else(|| field(&source, "name")),
        )?;
        let mut entry = Fields::from([
            ("id".into(), raw(&id)),
            ("kind".into(), raw(&kind)),
            ("name".into(), text(&name)),
            ("updated".into(), raw(&self.updated)),
        ]);
        let mut dependencies = self.dependencies;
        match kind {
            Kind::Images => {
                entry.insert("image".into(), raw(&resource));
                dependencies.push(resource.to_owned());
            }
            Kind::SmartMaterials => {
                let layers = recipe.ok_or("智能材质格式无效")?.layers;
                let summaries = layers
                    .iter()
                    .map(|layer| serde_json::from_str::<LayerSummary>(layer.get()))
                    .collect::<std::result::Result<Vec<_>, _>>()
                    .map_err(|_| "智能材质格式无效")?;
                let color = summaries
                    .iter()
                    .find(|layer| layer.kind == "fill" && layer.visible == Some(true))
                    .and_then(|layer| layer.values.as_ref()?.color.as_deref())
                    .filter(|color| !color.is_empty())
                    .unwrap_or("#808080");
                entry.insert("layerCount".into(), raw(&layers.len().saturating_sub(1)));
                entry.insert("color".into(), raw(&color));
            }
            _ => {
                let graph = source.get("graph").ok_or("个人资源属性无效")?;
                entry.insert("graph".into(), graph.clone());
            }
        }
        let mut assets = Fields::new();
        for id in dependencies {
            if let Some(asset) = self.assets.get(&id) {
                assets.insert(id, asset.clone());
            } else {
                return Err("材质图片依赖不存在".into());
            }
        }
        entry.insert("assets".into(), raw(&assets));
        Ok((id, entry))
    }
}

pub(crate) fn run(
    input: impl Read,
    mut output: impl Write,
) -> std::result::Result<(), Box<dyn std::error::Error>> {
    match serde_json::from_reader(input)
        .map_err(|_| LibraryError::at(400, "个人库命令无效"))
        .and_then(execute)
    {
        Ok(value) => {
            #[derive(Serialize)]
            struct Reply {
                value: Box<RawValue>,
            }
            serde_json::to_writer(&mut output, &Reply { value })?;
        }
        Err(error) => serde_json::to_writer(&mut output, &error)?,
    }
    Ok(())
}

fn execute(request: Request) -> Result<Box<RawValue>> {
    match request {
        Request::Read { path } => Ok(raw(&Index::open(&path)?.header)),
        Request::CheckSave { path, revision } => {
            Index::expected(&path, &revision)?.slots()?;
            Ok(raw(&()))
        }
        Request::Import {
            path,
            id,
            revision,
            existing,
            placement,
            placement_is_object,
            presets,
        } => {
            let state = Index::expected(&path, &revision)?;
            let id = key(&id)?;
            let entry = state.entry(id)?;
            let plan = prepare_import(
                entry,
                existing,
                placement,
                placement_is_object,
                uuid::Uuid::new_v4().to_string(),
                presets.join(format!("{id}.json")),
            )
            .map_err(|error| LibraryError::at(400, error.to_string()))?;
            Ok(raw(&plan))
        }
        Request::Save {
            path,
            revision,
            capture,
            source,
            destination,
            presets,
            preset,
        } => {
            let mut state = Index::expected(&path, &revision)?;
            state.slots()?;
            let (id, mut entry) = capture.entry(preset.as_deref())?;
            let assets: IndexMap<String, Asset> =
                serde_json::from_str(field(&entry, "assets").unwrap_or_default())
                    .map_err(|_| "图片素材记录无效")?;
            let preset = preset.map(|recipe| TextFile {
                path: presets.join(format!("{id}.json")),
                text: recipe.get().to_owned(),
            });
            if !assets.is_empty() || preset.is_some() {
                let assets: Vec<_> = assets.into_values().collect();
                let digest = copy_resources(&source, &destination, &assets, preset)
                    .map_err(|error| LibraryError::at(400, error.to_string()))?;
                if let Some(digest) = digest {
                    entry.insert("presetSha256".into(), raw(&digest));
                }
            }
            let entry = raw(&entry);
            state.items.insert(id, entry.clone());
            let state = state.save(path)?.header;
            #[derive(Serialize)]
            struct Saved {
                state: Fields,
                item: Box<RawValue>,
            }
            Ok(raw(&Saved { state, item: entry }))
        }
        Request::Update {
            path,
            revision,
            id,
            patch,
            updated,
        } => {
            let mut state = Index::expected(&path, &revision)?;
            let id = key(&id)?;
            let original = state.entry(id)?;
            let mut entry: Fields =
                serde_json::from_str(original.get()).map_err(|_| LibraryError::invalid_index())?;
            if update(&mut entry, &patch)? {
                entry.insert("updated".into(), raw(&updated));
                state.items.insert(id.to_owned(), raw(&entry));
                state = state.save(path)?;
            }
            Ok(raw(&state.header))
        }
        Request::Remove { path, revision, id } => {
            let mut state = Index::expected(&path, &revision)?;
            let id = key(&id)?;
            state.entry(id)?;
            state.items.shift_remove(id);
            Ok(raw(&state.save(path)?.header))
        }
        Request::Asset {
            path,
            directory,
            id,
            asset_id,
        } => {
            let state = Index::open(&path)?;
            let entry: Fields = serde_json::from_str(state.entry(key(&id)?)?.get())
                .map_err(|_| LibraryError::invalid_index())?;
            let asset_id = key(&asset_id)?;
            let assets: Fields = serde_json::from_str(field(&entry, "assets").unwrap_or_default())
                .map_err(|_| LibraryError::invalid_index())?;
            let asset: Asset = serde_json::from_str(
                field(&assets, asset_id).ok_or_else(|| LibraryError::at(404, "资源图片不存在"))?,
            )
            .map_err(|_| "图片素材记录无效")?;
            match checked_asset_path(&directory, &asset) {
                Ok(path) => Ok(raw(&path)),
                Err(error) => {
                    let status = if error
                        .downcast_ref::<io::Error>()
                        .is_some_and(|e| e.kind() == io::ErrorKind::NotFound)
                    {
                        404
                    } else {
                        400
                    };
                    Err(LibraryError::at(status, error.to_string()))
                }
            }
        }
    }
}

fn update(entry: &mut Fields, patch: &RawValue) -> Result<bool> {
    let patch: Fields = serde_json::from_str(patch.get()).map_err(|_| INVALID_PATCH)?;
    if patch.is_empty()
        || patch
            .keys()
            .any(|key| !matches!(key.as_str(), "name" | "tags" | "favorite"))
    {
        return Err(INVALID_PATCH.into());
    }
    let mut changed = false;
    if let Some(value) = field(&patch, "name") {
        let replacement = name(Some(value))?;
        if field(entry, "name").and_then(units).as_ref() != Some(&replacement) {
            entry.insert("name".into(), text(&replacement));
            changed = true;
        }
    }
    if let Some(value) = field(&patch, "tags") {
        let replacement = tags(value)?;
        if replacement.is_empty() {
            changed |= entry.shift_remove("tags").is_some();
        } else if field(entry, "tags").and_then(tag_units).as_ref() != Some(&replacement) {
            entry.insert(
                "tags".into(),
                raw(&replacement.iter().map(|tag| text(tag)).collect::<Vec<_>>()),
            );
            changed = true;
        }
    }
    if let Some(value) = field(&patch, "favorite") {
        match value {
            "true" if field(entry, "favorite") != Some("true") => {
                entry.insert("favorite".into(), raw(&true));
                changed = true;
            }
            "true" => {}
            "false" => changed |= entry.shift_remove("favorite").is_some(),
            _ => return Err("收藏状态无效".into()),
        }
    }
    Ok(changed)
}

fn name(value: Option<&str>) -> Result<Vec<u16>> {
    let value = value
        .and_then(units)
        .filter(|value| value.len() <= 100)
        .ok_or(INVALID_NAME)?;
    let trimmed = trim(&value);
    if trimmed.is_empty() {
        return Err(INVALID_NAME.into());
    }
    Ok(trimmed.to_vec())
}

fn tag_units(value: &str) -> Option<Vec<Vec<u16>>> {
    serde_json::from_str::<Vec<&RawValue>>(value)
        .ok()?
        .into_iter()
        .map(|tag| units(tag.get()))
        .collect()
}

fn tags(value: &str) -> Result<Vec<Vec<u16>>> {
    let tags: Vec<&RawValue> = serde_json::from_str(value).map_err(|_| "每项资源最多 12 个标签")?;
    if tags.len() > 12 {
        return Err("每项资源最多 12 个标签".into());
    }
    let (mut seen, mut output) = (HashSet::new(), Vec::new());
    for tag in tags {
        let tag = units(tag.get()).ok_or(INVALID_TAG)?;
        let tag = trim(&tag);
        if tag.is_empty()
            || tag.len() > 24
            || tag
                .iter()
                .any(|&u| matches!(u, 0..=31 | 127 | 44 | 59 | 0xff0c | 0x3001 | 0xff1b))
        {
            return Err(INVALID_TAG.into());
        }
        let mut canonical = Vec::new();
        for_utf16_parts(tag, |part| match part {
            Ok(text) => canonical.extend(
                text.nfkc()
                    .collect::<String>()
                    .to_lowercase()
                    .encode_utf16(),
            ),
            Err(surrogate) => canonical.push(surrogate),
        });
        if seen.insert(canonical) {
            output.push(tag.to_vec());
        }
    }
    Ok(output)
}

fn trim(value: &[u16]) -> &[u16] {
    // ECMAScript trim includes the BOM and excludes the Unicode NEL character.
    let white = |&u: &u16| {
        u == 0xfeff || u != 0x85 && char::from_u32(u32::from(u)).is_some_and(char::is_whitespace)
    };
    let Some(start) = value.iter().position(|u| !white(u)) else {
        return &[];
    };
    let end = value.iter().rposition(|u| !white(u)).unwrap() + 1;
    &value[start..end]
}

// The browser counts names in UTF-16. A legacy saved name can end in a lone
// surrogate after truncation, so keep its code units through unrelated edits.
fn units(value: &str) -> Option<Vec<u16>> {
    struct Units(Vec<u16>);
    impl<'de> Deserialize<'de> for Units {
        fn deserialize<D: Deserializer<'de>>(input: D) -> std::result::Result<Self, D::Error> {
            struct Bytes;
            impl de::Visitor<'_> for Bytes {
                type Value = Units;
                fn expecting(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
                    out.write_str("a JSON string")
                }
                fn visit_bytes<E: de::Error>(self, bytes: &[u8]) -> std::result::Result<Units, E> {
                    let (mut output, mut start, mut i) = (Vec::new(), 0, 0);
                    while i + 2 < bytes.len() {
                        if bytes[i] == 0xed && (0xa0..=0xbf).contains(&bytes[i + 1]) {
                            output.extend(
                                std::str::from_utf8(&bytes[start..i])
                                    .map_err(E::custom)?
                                    .encode_utf16(),
                            );
                            output.push(
                                0xd000
                                    | (u16::from(bytes[i + 1] & 63) << 6)
                                    | u16::from(bytes[i + 2] & 63),
                            );
                            i += 3;
                            start = i;
                        } else {
                            i += 1;
                        }
                    }
                    output.extend(
                        std::str::from_utf8(&bytes[start..])
                            .map_err(E::custom)?
                            .encode_utf16(),
                    );
                    Ok(Units(output))
                }
            }
            input.deserialize_bytes(Bytes)
        }
    }
    if !value.starts_with('"') {
        return None;
    }
    serde_json::from_str::<Units>(value)
        .ok()
        .map(|value| value.0)
}

fn for_utf16_parts(value: &[u16], mut visit: impl FnMut(std::result::Result<&str, u16>)) {
    let mut text = String::new();
    for item in char::decode_utf16(value.iter().copied()) {
        match item {
            Ok(c) => text.push(c),
            Err(error) => {
                visit(Ok(&text));
                text.clear();
                visit(Err(error.unpaired_surrogate()));
            }
        }
    }
    visit(Ok(&text));
}

fn text(value: &[u16]) -> Box<RawValue> {
    use std::fmt::Write as _;
    let mut json = String::from("\"");
    for_utf16_parts(value, |part| match part {
        Ok(part) => {
            let encoded = serde_json::to_string(part).unwrap();
            json.push_str(&encoded[1..encoded.len() - 1]);
        }
        Err(surrogate) => write!(json, "\\u{surrogate:04x}").unwrap(),
    });
    json.push('"');
    RawValue::from_string(json).expect("escaped UTF-16 JSON string")
}
