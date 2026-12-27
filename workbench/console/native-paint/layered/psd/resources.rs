//! ag-psd handles the document, layer and channel records. Preserve a
//! color-managed exchange via Adobe image resource 1039, which is not
//! exposed by the library. All offsets are local to the two outer sections.
mod fractions;
use super::Result;
use crate::icc;
use std::io::Write;

const MALFORMED: &str = "PSD 图像资源不完整";
const PROFILE: u16 = 1039;
const XMP: u16 = 1060;

#[derive(Default)]
pub(super) struct Metadata {
    pub(super) profile: Option<Vec<u8>>,
    pub(super) linear: std::collections::BTreeSet<u32>,
    pub(super) unlinked: std::collections::BTreeSet<u32>,
    pub(super) position: std::collections::BTreeSet<u32>,
    pub(super) no_preview: bool,
    opacity: fractions::Fractions,
    density: fractions::Fractions,
    base: fractions::Fractions<1>,
}

impl Metadata {
    pub(super) fn mask_base(&self, id: Option<f64>, value: Option<f64>) -> f64 {
        self.base.get(id, value.map(|v| v / 255.))
    }
    pub(super) fn opacity(&self, id: Option<f64>, value: Option<f64>) -> f64 {
        self.opacity.get(id, value)
    }
    pub(super) fn density(&self, id: Option<f64>, value: Option<f64>) -> f64 {
        self.density.get(id, value)
    }
}

pub(super) struct Hint {
    pub(super) opacity: f64,
    pub(super) density: f64,
    pub(super) base: f64,
    pub(super) linear: bool,
    pub(super) unlinked: bool,
    pub(super) position: bool,
}

// XMP is an optional hint associated with Photoshop layer IDs. Unknown
// applications may reorder layers or drop the packet entirely. In that
// case keep ordinary encoded RGB and linked masks. Never guess by
// position or name, and do not change the PSD mask coordinate flags.
pub(super) fn layer_xmp(hints: &[Hint]) -> Option<String> {
    let mut attrs = String::new();
    let mut list = |name: &str, selected: fn(&Hint) -> bool| {
        let ids = hints
            .iter()
            .enumerate()
            .filter(|(_, hint)| selected(hint))
            .map(|(i, _)| (i + 1).to_string())
            .collect::<Vec<_>>()
            .join(" ");
        if !ids.is_empty() {
            attrs.push_str(&format!(r#" ara:{name}="{ids}""#));
        }
    };
    list("linearLayers", |hint| hint.linear);
    list("unlinkedMasks", |hint| hint.unlinked);
    // PSD full locks include the position bit. Retain an independent lock after unlocking.
    list("separatePositionLocks", |hint| hint.position);
    fractions::append::<255>(&mut attrs, "opacity", hints, |hint| hint.opacity);
    fractions::append::<255>(&mut attrs, "maskDensity", hints, |hint| hint.density);
    fractions::append::<1>(&mut attrs, "maskBases", hints, |hint| hint.base);
    if attrs.is_empty() {
        return None;
    }
    let ns = crate::layered::BLEND_NS;
    Some(format!(
        r#"<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:ara="{ns}"{attrs}/></rdf:RDF></x:xmpmeta>"#
    ))
}

fn hints(xmp: &[u8]) -> Option<roxmltree::Document<'_>> {
    if xmp.len() > 1024 * 1024 {
        return None;
    }
    let xml = std::str::from_utf8(xmp).ok()?;
    if !xml.contains(crate::layered::BLEND_NS) {
        return None;
    }
    roxmltree::Document::parse_with_options(
        xml,
        roxmltree::ParsingOptions {
            allow_dtd: false,
            nodes_limit: 4096,
            ..Default::default()
        },
    )
    .ok()
}

fn layer_ids(doc: &roxmltree::Document<'_>, attr: &str) -> Option<std::collections::BTreeSet<u32>> {
    let list = doc
        .descendants()
        .find_map(|node| node.attribute((crate::layered::BLEND_NS, attr)))?;
    let mut ids = std::collections::BTreeSet::new();
    for item in list.split_ascii_whitespace() {
        let id = item.parse::<u32>().ok()?;
        if id == 0 || !ids.insert(id) || ids.len() > super::MAX_LAYERS {
            return None;
        }
    }
    Some(ids)
}

fn take<'a>(bytes: &mut &'a [u8], n: usize) -> Result<&'a [u8]> {
    let (value, rest) = bytes.split_at_checked(n).ok_or(MALFORMED)?;
    *bytes = rest;
    Ok(value)
}

pub(super) fn section<'a>(bytes: &mut &'a [u8]) -> Result<&'a [u8]> {
    let size = u32::from_be_bytes(take(bytes, 4)?.try_into()?) as usize;
    take(bytes, size)
}

pub(super) fn sections(bytes: &[u8]) -> Result<(&[u8], &[u8], &[u8])> {
    let mut rest = bytes.get(26..).ok_or(MALFORMED)?;
    section(&mut rest)?;
    let prefix = &bytes[..bytes.len() - rest.len()];
    let resources = section(&mut rest)?;
    Ok((prefix, resources, rest))
}

pub(super) fn metadata(bytes: &[u8]) -> Result<Metadata> {
    let (_, mut records, _) = sections(bytes)?;
    let mut result = Metadata::default();
    while !records.is_empty() {
        if !matches!(
            take(&mut records, 4)?,
            b"8BIM" | b"MeSa" | b"AgHg" | b"PHUT" | b"DCSR"
        ) {
            return Err(MALFORMED.into());
        }
        let id = u16::from_be_bytes(take(&mut records, 2)?.try_into()?);
        let n = usize::from(take(&mut records, 1)?[0]);
        take(&mut records, n + ((n + 1) % 2))?;
        let data = section(&mut records)?;
        take(&mut records, data.len() % 2)?;
        if id == PROFILE {
            if data.is_empty()
                || data.len() > crate::icc_upload::UPLOAD_LIMIT
                || result.profile.is_some()
            {
                return Err("PSD 颜色配置文件无效或重复".into());
            }
            if data.get(16..20) != Some(b"RGB ") {
                return Err("PSD 不是 RGB 颜色配置文件".into());
            }
            icc::profile(data)?;
            result.profile = Some(data.to_vec());
        } else if id == 1057 && data.get(4) == Some(&0) {
            // Photoshop Version Info: hasRealMergedData is false for
            // compatibility-disabled files containing a placeholder preview.
            result.no_preview = true;
        } else if id == XMP {
            if let Some(doc) = hints(data) {
                result.opacity = fractions::Fractions::parse(&doc, "opacity").unwrap_or_default();
                result.density =
                    fractions::Fractions::parse(&doc, "maskDensity").unwrap_or_default();
                result.base = fractions::Fractions::parse(&doc, "maskBases").unwrap_or_default();
                if let Some(ids) = layer_ids(&doc, "linearLayers") {
                    result.linear = ids;
                }
                if let Some(ids) = layer_ids(&doc, "unlinkedMasks") {
                    result.unlinked = ids;
                }
                if let Some(ids) = layer_ids(&doc, "separatePositionLocks") {
                    result.position = ids;
                }
            }
        }
    }
    Ok(result)
}

/// Strict ag-psd does not skip unknown resources (including ICC). After
/// checking their framing and taking the ICC profile ourselves, expose only
/// the layer records and composite. Slide the short header, not the image.
pub(super) fn prepare(bytes: &mut [u8]) -> Result<(&[u8], Metadata)> {
    let info = metadata(bytes)?;
    let (prefix, metadata, _) = sections(bytes)?;
    let (count, offset) = (prefix.len(), metadata.len());
    bytes.copy_within(0..count, offset);
    let shifted = &mut bytes[offset..];
    shifted[count..count + 4].fill(0);
    Ok((shifted, info))
}

pub(super) fn with_profile(bytes: &[u8], icc: &[u8], mut writer: impl Write) -> Result<()> {
    let (before, resources, after) = sections(bytes)?;
    if metadata(bytes)?.profile.is_some() {
        return Err("PSD 已包含颜色配置文件".into());
    }
    writer.write_all(before)?;
    let n = u32::try_from(resources.len() + 12 + icc.len() + icc.len() % 2)?;
    writer.write_all(&n.to_be_bytes())?;
    writer.write_all(resources)?;
    writer.write_all(b"8BIM")?;
    writer.write_all(&PROFILE.to_be_bytes())?;
    writer.write_all(&[0; 2])?; // empty Pascal string, padded to an even length
    writer.write_all(&u32::try_from(icc.len())?.to_be_bytes())?;
    writer.write_all(icc)?;
    if icc.len() % 2 != 0 {
        writer.write_all(&[0])?;
    }
    writer.write_all(after)?;
    writer.flush()?;
    Ok(())
}
