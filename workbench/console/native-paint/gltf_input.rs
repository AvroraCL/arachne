//! Shared glTF inspection and sidecar resolution for the browser and importer.

use serde_json::Value;
use std::collections::HashMap;
#[cfg(target_arch = "wasm32")]
use std::collections::HashSet;
use unicode_normalization::UnicodeNormalization;

#[cfg(not(target_arch = "wasm32"))]
pub(crate) const MAX_MODEL_BYTES: usize = crate::capacity::MODEL_MIB * 1024 * 1024;
pub(crate) const SIZE_CHANGED: &str = "glTF 缓冲区大小与描述不一致";
const INVALID_VIEW: &str = "glTF 缓冲区引用超出范围";

pub(crate) fn parse(data: &[u8], glb: bool) -> Result<Value, String> {
    let clean = data.strip_prefix(b"\xef\xbb\xbf").unwrap_or(data);
    let model: Value = serde_json::from_slice(clean).map_err(|_| {
        if glb {
            "GLB 场景描述无效"
        } else {
            "glTF 场景描述无效"
        }
    })?;
    if !glb {
        if model["asset"]["version"].as_str() != Some("2.0") {
            return Err("请选择有效的 glTF 2.0 模型".into());
        }
        if model["buffers"].as_array().is_none_or(Vec::is_empty)
            || !model["bufferViews"].is_array()
            || model.get("images").is_some_and(|images| !images.is_array())
        {
            return Err("glTF 缺少有效的缓冲区或图像列表".into());
        }
    }
    Ok(model)
}

pub(crate) fn index(value: &Value) -> Option<usize> {
    let number = value.as_f64()?;
    (number >= 0.0
        && number <= (usize::MAX as u64).min(9_007_199_254_740_991) as f64
        && number.fract() == 0.0)
        .then_some(number as usize)
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) enum Source<'a> {
    File(usize),
    Inline(&'a str, usize),
}

pub(crate) fn filename_key(value: &str) -> String {
    value.nfc().collect::<String>().to_lowercase()
}

fn decode(component: &str) -> Result<String, &'static str> {
    const INVALID: &str = "glTF 配套文件路径无效";
    let mut result = Vec::with_capacity(component.len());
    let mut bytes = component.bytes();
    while let Some(byte) = bytes.next() {
        if byte == b'%' {
            let a = char::from(bytes.next().ok_or(INVALID)?)
                .to_digit(16)
                .ok_or(INVALID)?;
            let b = char::from(bytes.next().ok_or(INVALID)?)
                .to_digit(16)
                .ok_or(INVALID)?;
            result.push((a * 16 + b) as u8);
        } else {
            result.push(byte);
        }
    }
    String::from_utf8(result).map_err(|_| INVALID)
}

fn inline(uri: &str) -> Result<Source<'_>, String> {
    let (kind, data) = uri.split_once(',').ok_or("glTF 内嵌数据格式无效")?;
    let kind = kind.to_ascii_lowercase();
    let unpadded = data.trim_end_matches('=');
    if !matches!(
        kind.as_str(),
        "data:image/png;base64"
            | "data:image/jpeg;base64"
            | "data:image/webp;base64"
            | "data:application/octet-stream;base64"
            | "data:application/gltf-buffer;base64"
    ) || unpadded.is_empty()
        || data.len() - unpadded.len() > 2
        || unpadded.len() % 4 == 1
        || !unpadded
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'+' | b'/'))
    {
        return Err("glTF 内嵌数据格式无效".into());
    }
    let length = unpadded.len() / 4 * 3 + unpadded.len() % 4 * 3 / 4;
    Ok(Source::Inline(uri, length))
}

#[cfg_attr(target_arch = "wasm32", allow(dead_code))]
pub(crate) struct Sources<'a> {
    pub(crate) buffers: Vec<(Source<'a>, usize)>,
    pub(crate) views: Vec<(usize, usize)>,
    pub(crate) images: Vec<Option<Source<'a>>>,
}

pub(crate) fn resolve<'a>(
    model: &'a Value,
    attachments: impl IntoIterator<Item = &'a str>,
) -> Result<Sources<'a>, String> {
    // Resolve against explicit upload names only. Older callers pass flat
    // names, which can only identify a file if its basename is unique.
    let mut files = HashMap::new();
    let mut by_leaf = HashMap::new();
    for (i, name) in attachments.into_iter().enumerate() {
        let key = filename_key(name);
        let leaf = key.rsplit('/').next().unwrap().to_owned();
        by_leaf
            .entry(leaf)
            .and_modify(|slot| *slot = None)
            .or_insert(Some(i));
        if files.insert(key, i).is_some() {
            return Err(format!("配套文件中有重名项：{name}"));
        }
    }
    let mut references = HashMap::new();
    let mut resolve_uri = |uri: &'a Value| {
        let uri = uri
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or("glTF 引用缺少文件名")?;
        if uri
            .get(..5)
            .is_some_and(|prefix| prefix.eq_ignore_ascii_case("data:"))
        {
            return inline(uri);
        }
        let parts: Vec<_> = uri.split('/').map(decode).collect::<Result<_, _>>()?;
        let name = parts.last().unwrap();
        if name == "."
            || uri.contains(['?', '#'])
            || parts.iter().any(|part| {
                part.is_empty()
                    || part == ".."
                    || part
                        .chars()
                        .any(|ch| matches!(ch, '\\' | '/' | ':' | '\0'..='\u{1f}'))
            })
        {
            return Err("glTF 只接受相对于模型的配套文件".into());
        }
        let key = filename_key(name);
        let relative = filename_key(
            &parts
                .iter()
                .map(String::as_str)
                .filter(|part| *part != ".")
                .collect::<Vec<_>>()
                .join("/"),
        );
        let index = match files.get(&relative) {
            Some(&index) => index,
            None => match by_leaf.get(&key) {
                Some(Some(index)) => *index,
                Some(None) => return Err(format!("glTF 引用了不同目录下的同名文件：{name}")),
                None => return Err(format!("缺少 glTF 配套文件：{name}")),
            },
        };
        if references
            .insert(index, relative.clone())
            .is_some_and(|previous| previous != relative)
        {
            return Err(format!("glTF 引用了不同目录下的同名文件：{name}"));
        }
        Ok(Source::File(index))
    };
    let buffers: Vec<_> = model["buffers"]
        .as_array()
        .unwrap()
        .iter()
        .map(|buffer| {
            let source = resolve_uri(&buffer["uri"])?;
            let length = index(&buffer["byteLength"])
                .filter(|&n| n > 0)
                .ok_or(SIZE_CHANGED)?;
            if matches!(source, Source::Inline(_, n) if n != length) {
                return Err(SIZE_CHANGED.to_string());
            }
            Ok((source, length))
        })
        .collect::<Result<_, String>>()?;
    let views = model["bufferViews"].as_array().unwrap();
    // Reject bad ranges before uploading sidecars or decoding inline payloads.
    let mut ranges = Vec::with_capacity(views.len());
    for view in views {
        let id = index(&view["buffer"]).ok_or(INVALID_VIEW)?;
        let (_, length) = buffers.get(id).ok_or(INVALID_VIEW)?;
        let offset = if view["byteOffset"].is_null() {
            0
        } else {
            index(&view["byteOffset"]).ok_or(INVALID_VIEW)?
        };
        let size = index(&view["byteLength"])
            .filter(|&n| n > 0)
            .ok_or(INVALID_VIEW)?;
        if offset.checked_add(size).is_none_or(|end| end > *length) {
            return Err(INVALID_VIEW.into());
        }
        if ["EXT_meshopt_compression", "KHR_meshopt_compression"]
            .iter()
            .any(|key| view["extensions"][key].is_object())
        {
            return Err("请先解压 glTF 的 Meshopt 网格".into());
        }
        ranges.push((id, offset));
    }
    let images = model["images"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|image| {
            if let Some(uri) = image.get("uri") {
                if image.get("bufferView").is_some() {
                    return Err("glTF 图像只能引用一个数据来源".into());
                }
                return resolve_uri(uri).map(Some);
            }
            if index(&image["bufferView"])
                .and_then(|id| views.get(id))
                .is_none()
            {
                return Err("glTF 图像引用无效".into());
            }
            Ok(None)
        })
        .collect::<Result<_, _>>()?;
    Ok(Sources {
        buffers,
        views: ranges,
        images,
    })
}

#[cfg(target_arch = "wasm32")]
#[derive(serde::Deserialize)]
#[serde(untagged)]
pub(crate) enum Attachment {
    Name(String),
    File { name: String, size: u64 },
}

#[cfg(target_arch = "wasm32")]
pub(crate) fn inspect(
    json: &[u8],
    names: Option<&[Attachment]>,
) -> Result<Vec<(String, String)>, String> {
    let model = parse(json, names.is_none())?;
    let materials = paintable_materials(&model);
    if materials.is_empty() {
        return Err("模型中没有使用 TEXCOORD_0 的三角网格".into());
    }
    if let Some(names) = names {
        let sources = resolve(
            &model,
            names.iter().map(|entry| match entry {
                Attachment::Name(name) | Attachment::File { name, .. } => name.as_str(),
            }),
        )?;
        for (source, length) in sources.buffers {
            if let Source::File(id) = source {
                if matches!(names[id], Attachment::File { size, .. } if size != length as u64) {
                    return Err(SIZE_CHANGED.into());
                }
            }
        }
    }
    Ok(materials)
}

#[cfg(target_arch = "wasm32")]
fn paintable_materials(model: &Value) -> Vec<(String, String)> {
    let scene = if model["scene"].is_null() {
        Some(0)
    } else {
        index(&model["scene"])
    };
    let roots = scene.and_then(|id| model["scenes"][id]["nodes"].as_array());
    let mut pending: Vec<&Value> = roots.into_iter().flatten().rev().collect();
    let mut visited = HashSet::new();
    let mut listed = HashSet::new();
    let mut entries = Vec::new();
    while let Some(node_id) = pending.pop() {
        let Some(id) = index(node_id) else { continue };
        let node = &model["nodes"][id];
        if node.is_null() || !visited.insert(id) {
            continue;
        }
        pending.extend(node["children"].as_array().into_iter().flatten().rev());
        let Some(mesh) = index(&node["mesh"]) else {
            continue;
        };
        for primitive in model["meshes"][mesh]["primitives"]
            .as_array()
            .into_iter()
            .flatten()
        {
            let uv = index(&primitive["attributes"]["TEXCOORD_0"]);
            if (!primitive["mode"].is_null() && index(&primitive["mode"]) != Some(4))
                || !uv.is_some_and(|id| model["accessors"][id]["type"].as_str() == Some("VEC2"))
            {
                continue;
            }
            let Some(slot) = primitive.get("material") else {
                if listed.insert(None) {
                    entries.push((None, "默认材质".to_string()));
                }
                continue;
            };
            let Some(id) = index(slot) else { continue };
            let material = &model["materials"][id];
            if material.is_null() || !listed.insert(Some(id)) {
                continue;
            }
            let label = material["name"]
                .as_str()
                .unwrap_or("")
                .trim_matches(|ch: char| ch.is_whitespace() || ch == '\u{feff}');
            let mut units = 0;
            let label: String = label
                .chars()
                .take_while(|ch| {
                    units += ch.len_utf16();
                    units <= 100
                })
                .collect();
            entries.push((
                Some(id),
                if label.is_empty() {
                    format!("材质 {}", id + 1)
                } else {
                    label
                },
            ));
        }
    }
    let mut counts = HashMap::new();
    for (_, label) in &entries {
        *counts.entry(label.clone()).or_insert(0) += 1;
    }
    entries
        .into_iter()
        .map(|(id, label)| {
            if let Some(id) = id {
                let label = if counts[&label] > 1 {
                    format!("{label} · {}", id + 1)
                } else {
                    label
                };
                (id.to_string(), label)
            } else {
                ("default".to_string(), label)
            }
        })
        .collect()
}
