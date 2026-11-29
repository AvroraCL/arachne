//! Read the OpenType tables used for the workbench's project font picker.

use encoding_rs::{BIG5, EUC_KR, GBK, MACINTOSH, SHIFT_JIS, X_MAC_CYRILLIC};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap};
use std::ffi::{c_char, CStr};
use std::fs;
use std::io::Write;
use std::path::Path;
use std::ptr::slice_from_raw_parts_mut;
use std::slice::{from_raw_parts, from_raw_parts_mut};
use ttf_parser::{cmap, PlatformId};

const INVALID: &str = "无法读取该字体的家族、字形或字重";
type FontResult<T> = Result<T, Box<dyn std::error::Error>>;

fn u16_at(data: &[u8], offset: usize) -> Option<u16> {
    Some(u16::from_be_bytes(
        data.get(offset..offset + 2)?.try_into().ok()?,
    ))
}

fn u32_at(data: &[u8], offset: usize) -> Option<u32> {
    Some(u32::from_be_bytes(
        data.get(offset..offset + 4)?.try_into().ok()?,
    ))
}

struct Font<'a> {
    bytes: &'a [u8],
    directory: &'a [[u8; 16]],
}

impl<'a> Font<'a> {
    fn read(bytes: &'a [u8]) -> Option<Self> {
        if !matches!(bytes.get(..4), Some(b"\x00\x01\x00\x00" | b"OTTO")) {
            return None;
        }
        let count = u16_at(bytes, 4)? as usize;
        let directory = bytes.get(12..12 + count * 16)?.as_chunks::<16>().0;
        Some(Self { bytes, directory })
    }

    fn table(&self, tag: &[u8; 4]) -> Result<Option<&'a [u8]>, &'static str> {
        let Some(entry) = self.directory.iter().find(|entry| &entry[..4] == tag) else {
            return Ok(None);
        };
        let offset = u32_at(entry, 8).unwrap() as usize;
        let length = u32_at(entry, 12).unwrap() as usize;
        let end = offset.checked_add(length).ok_or(INVALID)?;
        self.bytes.get(offset..end).map(Some).ok_or(INVALID)
    }

    fn required(&self, tag: &[u8; 4]) -> Result<&'a [u8], &'static str> {
        self.table(tag)?.ok_or(INVALID)
    }

    fn variations(&self) -> Result<Option<Variations<'a>>, &'static str> {
        self.table(b"fvar")?
            .map(|data| Variations::read(data).ok_or(INVALID))
            .transpose()
    }

    fn preferred_cmap(&self) -> Result<Option<cmap::Subtable<'a>>, &'static str> {
        let table = cmap::Table::parse(self.required(b"cmap")?).ok_or(INVALID)?;
        use PlatformId::{Unicode, Windows};
        // Retain the previous Unicode cmap preference for glyph checks.
        const ORDER: [(PlatformId, u16); 8] = [
            (Windows, 10),
            (Unicode, 6),
            (Unicode, 4),
            (Windows, 1),
            (Unicode, 3),
            (Unicode, 2),
            (Unicode, 1),
            (Unicode, 0),
        ];
        let mut selected = None;
        for subtable in (0..table.subtables.len()).filter_map(|i| table.subtables.get(i)) {
            if let Some(priority) = ORDER
                .iter()
                .position(|&key| key == (subtable.platform_id, subtable.encoding_id))
            {
                if selected.as_ref().is_none_or(|&(best, _)| priority < best) {
                    selected = Some((priority, subtable));
                }
            }
        }
        Ok(selected.map(|(_, subtable)| subtable))
    }
}

struct Name<'a> {
    platform: u16,
    encoding: u16,
    language: u16,
    data: &'a [u8],
}

impl Name<'_> {
    fn english(&self) -> bool {
        matches!((self.platform, self.language), (1, 0) | (3, 0x0409))
    }

    fn decode(&self) -> Option<String> {
        let data = self.data;
        let decoded = match (self.platform, self.encoding) {
            (0, 0..=6) | (2, 1) | (3, 0 | 1 | 10) => utf16_name(data)?,
            (2, 2) => data.iter().map(|&byte| char::from(byte)).collect(),
            (1, 0) => MACINTOSH
                .decode_without_bom_handling_and_without_replacement(data)?
                .into_owned(),
            (1, 7) => X_MAC_CYRILLIC
                .decode_without_bom_handling_and_without_replacement(data)?
                .into_owned(),
            (1, 1) | (3, 2) => SHIFT_JIS
                .decode_without_bom_handling_and_without_replacement(data)?
                .into_owned(),
            (1, 2) | (3, 4) => BIG5
                .decode_without_bom_handling_and_without_replacement(data)?
                .into_owned(),
            (1, 3) | (3, 5) => EUC_KR
                .decode_without_bom_handling_and_without_replacement(data)?
                .into_owned(),
            (1, 25) | (3, 3) => GBK
                .decode_without_bom_handling_and_without_replacement(data)?
                .into_owned(),
            _ if data.is_ascii() => std::str::from_utf8(data).ok()?.to_owned(),
            _ => return None,
        };
        // A legacy record may contain ASCII encoded as UTF-16 twice, or
        // be tagged with a legacy platform while storing UTF-16 ASCII.
        let bytes = decoded.as_bytes();
        if !bytes.is_empty()
            && bytes.len() % 2 == 0
            && bytes
                .chunks_exact(2)
                .all(|pair| pair[0] == 0 && name_ascii(pair[1]))
        {
            return Some(
                bytes
                    .iter()
                    .skip(1)
                    .step_by(2)
                    .map(|&byte| char::from(byte))
                    .collect(),
            );
        }
        Some(decoded)
    }
}

fn name_ascii(byte: u8) -> bool {
    matches!(byte, b' '..=b'~' | b'\t' | b'\r' | b'\n')
}

fn utf16_name(mut data: &[u8]) -> Option<String> {
    // Some older name records store the high byte of only part of an ASCII name.
    if data.len() % 2 != 0 {
        if let Some(shorter) = data.strip_suffix(&[0]) {
            data = shorter;
        } else if data.iter().step_by(2).copied().all(name_ascii)
            && data.iter().skip(1).step_by(2).all(|&byte| byte == 0)
        {
            return Some(
                data.iter()
                    .step_by(2)
                    .map(|&byte| char::from(byte))
                    .collect(),
            );
        } else if let Some(ascii) = data
            .strip_prefix(&[0])
            .filter(|text| text.iter().copied().all(name_ascii))
        {
            return Some(std::str::from_utf8(ascii).ok()?.to_owned());
        } else {
            return None;
        }
    }
    char::decode_utf16(
        data.as_chunks::<2>()
            .0
            .iter()
            .copied()
            .map(u16::from_be_bytes),
    )
    .collect::<Result<String, _>>()
    .ok()
}

struct Names<'a>(HashMap<u16, Vec<Name<'a>>>);

impl<'a> Names<'a> {
    fn read(data: &'a [u8]) -> Option<Self> {
        let size = u16_at(data, 2)? as usize;
        let storage = data.get(u16_at(data, 4)? as usize..)?;
        // Format 1 appends language tags after the same name record array.
        let records = data.get(6..6 + size * 12)?.as_chunks::<12>().0;
        let mut names: HashMap<u16, Vec<Name<'a>>> = HashMap::new();
        for record in records {
            let offset = u16_at(record, 10)? as usize;
            let length = u16_at(record, 8)? as usize;
            if let Some(data) = storage.get(offset..offset + length) {
                names.entry(u16_at(record, 6)?).or_default().push(Name {
                    platform: u16_at(record, 0)?,
                    encoding: u16_at(record, 2)?,
                    language: u16_at(record, 4)?,
                    data,
                });
            }
        }
        Some(Self(names))
    }

    fn get(&self, id: u16) -> Option<String> {
        let mut label = None;
        for entry in self.0.get(&id)? {
            if let Some(value) = entry.decode() {
                label = Some(value);
                if entry.english() {
                    break;
                }
            }
        }
        label.filter(|value| !value.is_empty())
    }
}

#[derive(Serialize)]
struct FontMetadata {
    family: String,
    style: String,
    weight: i32,
    italic: bool,
    weights: Vec<(i32, String)>,
}

fn coordinate(fixed: u32) -> f64 {
    f64::from(fixed as i32) / 65536.0
}

fn rounded_weight(fixed: u32) -> i32 {
    coordinate(fixed).round_ties_even() as i32
}

struct Variations<'a> {
    axes: std::slice::ChunksExact<'a, u8>,
    instances: std::slice::ChunksExact<'a, u8>,
}

impl<'a> Variations<'a> {
    fn read(data: &'a [u8]) -> Option<Self> {
        let start = u16_at(data, 4)? as usize;
        let axis_count = u16_at(data, 8)? as usize;
        let axis_size = u16_at(data, 10)? as usize;
        let instances = u16_at(data, 12)? as usize;
        let instance_size = u16_at(data, 14)? as usize;
        if u16_at(data, 0)? != 1 || axis_size < 20 || instance_size < 4 + axis_count * 4 {
            return None;
        }
        let axes_end = start.checked_add(axis_count.checked_mul(axis_size)?)?;
        let instances_end = axes_end.checked_add(instances.checked_mul(instance_size)?)?;
        Some(Self {
            axes: data.get(start..axes_end)?.chunks_exact(axis_size),
            instances: data
                .get(axes_end..instances_end)?
                .chunks_exact(instance_size),
        })
    }

    fn weights(&self, names: &Names, style: &str) -> Option<(i32, BTreeMap<i32, String>)> {
        let mut indexed = self.axes.clone().enumerate();
        let (weight_index, axis) = indexed.find(|(_, axis)| &axis[..4] == b"wght")?;
        let defaults: Vec<_> = self
            .axes
            .clone()
            .map(|axis| u32_at(axis, 8).unwrap())
            .collect();
        let weight = rounded_weight(defaults[weight_index]);
        let mut labels = BTreeMap::from([(weight, style.to_owned())]);
        for record in self.instances.clone() {
            if defaults.iter().enumerate().any(|(i, &default)| {
                i != weight_index && u32_at(record, 4 + i * 4) != Some(default)
            }) {
                continue;
            }
            if let Some(label) = names.get(u16_at(record, 0).unwrap()) {
                labels.insert(
                    rounded_weight(u32_at(record, 4 + weight_index * 4).unwrap()),
                    label,
                );
            }
        }
        if labels.len() == 1 {
            for index in [4, 12] {
                let boundary = rounded_weight(u32_at(axis, index).unwrap());
                labels
                    .entry(boundary)
                    .or_insert_with(|| boundary.to_string());
            }
        }
        Some((weight, labels))
    }

    fn coordinates(&self, weight: f64) -> Vec<f64> {
        self.axes
            .clone()
            .map(|axis| {
                if &axis[..4] == b"wght" {
                    weight
                } else {
                    coordinate(u32_at(axis, 8).unwrap())
                }
            })
            .collect()
    }
}

fn inspect_font(bytes: &[u8]) -> FontResult<FontMetadata> {
    let font = Font::read(bytes).ok_or(INVALID)?;
    let names = Names::read(font.required(b"name")?).ok_or(INVALID)?;
    let family = [21, 16, 1]
        .into_iter()
        .find_map(|id| names.get(id))
        .ok_or(INVALID)?;
    let style = [22, 17, 2]
        .into_iter()
        .find_map(|id| names.get(id))
        .ok_or(INVALID)?;
    let metrics = font.required(b"OS/2")?;
    let italic = u16_at(metrics, 62).ok_or(INVALID)? & 1 != 0
        || u32_at(font.required(b"post")?, 4).ok_or(INVALID)? != 0;
    let weight = i32::from(u16_at(metrics, 4).ok_or(INVALID)?);
    let variable = font
        .variations()?
        .and_then(|axes| axes.weights(&names, &style));
    let (weight, weights) =
        variable.unwrap_or_else(|| (weight, BTreeMap::from([(weight, style.clone())])));
    Ok(FontMetadata {
        family,
        style,
        weight,
        italic,
        weights: weights.into_iter().collect(),
    })
}

pub fn write_font_metadata(file: &Path, output: impl Write) -> FontResult<()> {
    serde_json::to_writer(output, &inspect_font(&fs::read(file)?)?)?;
    Ok(())
}

/// Check the requested Unicode characters and provide the font's axis order.
///
/// # Safety
/// Path is null-terminated UTF-8. Codepoints and coverage are disjoint
/// buffers of count entries. Axes and axis_count are writable result slots,
/// and a non-null result must be released with arachne_free_font_axes_v1.
#[no_mangle]
pub unsafe extern "C" fn arachne_font_layout_v1(
    path: *const c_char,
    codepoints: *const u32,
    count: usize,
    coverage: *mut u8,
    weight: f64,
    axes: &mut *mut f64,
    axis_count: &mut usize,
) -> bool {
    (|| -> FontResult<()> {
        let path = unsafe { CStr::from_ptr(path) }.to_str()?;
        let bytes = fs::read(Path::new(path))?;
        let font = Font::read(&bytes).ok_or(INVALID)?;
        let subtable = font.preferred_cmap()?;
        let coords = font
            .variations()?
            .map_or_else(Vec::new, |variations| variations.coordinates(weight));
        let codes = unsafe { from_raw_parts(codepoints, count) };
        let coverage = unsafe { from_raw_parts_mut(coverage, count) };
        for (&code, present) in codes.iter().zip(coverage) {
            *present = u8::from(subtable.is_some_and(|table| table.glyph_index(code).is_some()));
        }
        *axis_count = coords.len();
        *axes = if coords.is_empty() {
            std::ptr::null_mut()
        } else {
            Box::into_raw(coords.into_boxed_slice()).cast()
        };
        Ok(())
    })()
    .is_ok()
}

/// # Safety
/// Axes must be the non-null result of arachne_font_layout_v1 with its original length.
#[no_mangle]
pub unsafe extern "C" fn arachne_free_font_axes_v1(axes: *mut f64, count: usize) {
    drop(unsafe { Box::from_raw(slice_from_raw_parts_mut(axes, count)) });
}
