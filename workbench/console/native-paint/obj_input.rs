// Adapted from Chromove by HAREKAZE-467 (38580bf), GPL-3.0-only. See THIRD_PARTY.md.
//! Incremental OBJ/MTL text and face references shared by native import and the browser.

use encoding_rs::{Decoder, DecoderResult, GB18030, UTF_8};
use std::collections::HashSet;

pub(crate) type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
pub(crate) const DEFAULT_MATERIAL: &str = "默认材质";
pub(crate) const INPUT_CHUNK: usize = 256 * 1024;

fn without_comment(line: &str) -> &str {
    // Most lines are numeric vertex or face records. Skip quote tracking
    // entirely unless there is a possible comment.
    if !line.as_bytes().contains(&b'#') {
        return line;
    }
    // A literal "#" belongs to a mesh name or a quoted texture path.
    let (mut quote, mut previous) = (None, ' ');
    for (index, ch) in line.char_indices() {
        if let Some(delimiter) = quote {
            if ch == delimiter && previous != '\\' {
                quote = None;
            }
        } else if ch == '"' || (ch == '\'' && (previous.is_whitespace() || matches!(previous, '/' | '\\'))) {
            // A Windows directory separator may precede a quoted basename.
            // An apostrophe inside O'Neil, on the other hand, is literal.
            quote = Some(ch);
        } else if ch == '#' && previous.is_whitespace() {
            return &line[..index];
        }
        previous = ch;
    }
    line
}

#[derive(Default)]
struct Lines {
    pending: String,
    continued: String,
    number: usize,
    after_cr: bool,
}

impl Lines {
    fn statement(
        &mut self,
        line: &str,
        apply: &mut impl FnMut(&str, &str) -> Result<()>,
    ) -> Result<()> {
        self.number += 1;
        let joined;
        let line = if self.pending.is_empty() && self.continued.is_empty() {
            line
        } else {
            joined = std::mem::take(&mut self.continued) + &self.pending + line;
            self.pending.clear();
            &joined
        };
        let line = without_comment(line).trim();
        if line.len() > 65536 && line.chars().count() > 65536 {
            return Err(format!("OBJ／MTL 第 {} 行过长", self.number).into());
        }
        if let Some(next) = line.strip_suffix('\\') {
            self.continued.clear();
            self.continued.push_str(next);
            self.continued.push(' ');
        } else if !line.is_empty() {
            let (kind, text) = line.split_once(char::is_whitespace).unwrap_or((line, ""));
            apply(kind, text.trim())
                .map_err(|error| format!("OBJ／MTL 第 {} 行：{error}", self.number))?;
        }
        Ok(())
    }

    fn push(
        &mut self,
        decoded: &str,
        last: bool,
        apply: &mut impl FnMut(&str, &str) -> Result<()>,
    ) -> Result<()> {
        let mut start = 0;
        for (end, separator) in decoded.match_indices(['\r', '\n']) {
            if !(self.after_cr && end == start && separator == "\n") {
                self.statement(&decoded[start..end], apply)?;
            }
            self.after_cr = separator == "\r";
            start = end + 1;
        }
        let tail = &decoded[start..];
        if !tail.is_empty() {
            self.after_cr = false;
        }
        if last {
            if !tail.is_empty() || !self.pending.is_empty() {
                self.statement(tail, apply)?;
            }
            if !self.continued.is_empty() {
                return Err("OBJ／MTL 的续行不完整".into());
            }
        } else {
            self.pending.push_str(tail);
        }
        Ok(())
    }
}

#[derive(Default)]
pub(crate) struct ObjText {
    decoder: Option<Decoder>,
    lines: Lines,
    decoded: String,
}

impl ObjText {
    /// Feed an initial chunk of up to INPUT_CHUNK followed by more chunks.
    /// The initial chunk determines UTF-8 or legacy GB18030 for the entire file.
    pub(crate) fn push(
        &mut self,
        mut bytes: &[u8],
        last: bool,
        mut apply: impl FnMut(&str, &str) -> Result<()>,
    ) -> Result<()> {
        let decoder = self.decoder.get_or_insert_with(|| {
            bytes = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes);
            let legacy =
                std::str::from_utf8(bytes).is_err_and(|error| last || error.error_len().is_some());
            if legacy { GB18030 } else { UTF_8 }.new_decoder_without_bom_handling()
        });
        self.decoded.clear();
        let space = decoder
            .max_utf8_buffer_length_without_replacement(bytes.len())
            .ok_or("OBJ／MTL 文本过大")?;
        self.decoded.reserve(space);
        let (result, _) =
            decoder.decode_to_string_without_replacement(bytes, &mut self.decoded, last);
        match result {
            DecoderResult::InputEmpty => self.lines.push(&self.decoded, last, &mut apply),
            DecoderResult::Malformed(_, _) => Err(if decoder.encoding() == GB18030 {
                "OBJ／MTL 不是有效的 GB18030 文本"
            } else {
                "OBJ／MTL 不是有效的 UTF-8 文本"
            }
            .into()),
            DecoderResult::OutputFull => Err("OBJ／MTL 文本过大".into()),
        }
    }
}

pub(crate) fn material_name(name: &str) -> Result<&str> {
    let name = name.trim_matches('"');
    if name.chars().count() > 250 {
        return Err("材质名称超过 250 字".into());
    }
    Ok(if name.is_empty() {
        DEFAULT_MATERIAL
    } else {
        name
    })
}

fn obj_index(text: &str, count: usize) -> Result<usize> {
    let index: i64 = text.parse().map_err(|_| "顶点、UV 或法线编号无效")?;
    let index = if index > 0 {
        index - 1
    } else if index < 0 {
        count as i64 + index
    } else {
        -1
    };
    if !(0..count as i64).contains(&index) {
        return Err("顶点、UV 或法线编号超出范围".into());
    }
    Ok(index as usize)
}

#[derive(Clone, Copy, PartialEq)]
#[cfg_attr(target_arch = "wasm32", allow(dead_code))]
pub(crate) struct Corner {
    pub(crate) vertex: usize,
    pub(crate) uv: Option<usize>,
    pub(crate) normal: Option<usize>,
}

pub(crate) fn corners(text: &str, counts: [usize; 3]) -> Result<Option<Vec<Corner>>> {
    let mut vertices = HashSet::new();
    let mut repeated = false;
    let mut raw = 0;
    let mut corners = Vec::new();
    for entry in text.split_whitespace() {
        let mut fields = entry.split('/');
        let vertex = obj_index(fields.next().unwrap(), counts[0])?;
        let optional = |text: Option<&str>, count| {
            text.filter(|s| !s.is_empty())
                .map(|s| obj_index(s, count))
                .transpose()
        };
        let uv = optional(fields.next(), counts[1])?;
        let normal = optional(fields.next(), counts[2])?;
        if fields.next().is_some() {
            return Err("面角引用格式无效".into());
        }
        // Validate every index even if an earlier corner repeats.
        raw += 1;
        if raw > 257 { return Err("每个面最多支持 256 个顶点".into()); }
        let corner = Corner { vertex, uv, normal };
        if corners.last() == Some(&corner) { continue; }
        corners.push(corner);
    }
    if corners.len() > 1 && corners.first() == corners.last() { corners.pop(); }
    if corners.len() > 256 { return Err("每个面最多支持 256 个顶点".into()); }
    for corner in &corners { repeated |= !vertices.insert(corner.vertex); }
    if corners
        .iter()
        .any(|corner| corner.uv.is_some() != corners[0].uv.is_some())
    {
        return Err("同一个面的 UV 引用不完整".into());
    }
    if corners.len() < 3 || repeated { return Ok(None); }
    Ok(Some(corners))
}

#[cfg(any(test, target_arch = "wasm32"))]
#[derive(Default)]
pub(crate) struct ObjInspection {
    text: ObjText,
    counts: [usize; 3],
    material: String,
    materials: indexmap::IndexSet<String>,
    has_faces: bool,
}

#[cfg(any(test, target_arch = "wasm32"))]
impl ObjInspection {
    pub(crate) fn push(
        &mut self,
        bytes: &[u8],
        last: bool,
    ) -> Result<Option<Vec<(String, String)>>> {
        let Self {
            text,
            counts,
            material,
            materials,
            has_faces,
        } = self;
        text.push(bytes, last, |kind, data| {
            match kind {
                "v" => counts[0] += 1,
                "vt" => counts[1] += 1,
                "vn" => counts[2] += 1,
                "usemtl" => {
                    let name = material_name(data)?;
                    material.clear();
                    material.push_str(name);
                }
                "f" => {
                    let Some(face) = corners(data, *counts)? else { return Ok(()) };
                    *has_faces = true;
                    // An empty material list signals that import will unwrap the mesh.
                    if face[0].uv.is_none() { return Ok(()); }
                    let name = if material.is_empty() {
                        DEFAULT_MATERIAL
                    } else {
                        material.as_str()
                    };
                    if !materials.contains(name) {
                        materials.insert(name.into());
                    }
                }
                _ => {}
            }
            Ok(())
        })?;
        if !last {
            return Ok(None);
        }
        if !*has_faces {
            return Err("OBJ 中没有网格面".into());
        }
        Ok(Some(
            materials
                .iter()
                .map(|name| (name.clone(), name.clone()))
                .collect(),
        ))
    }
}
