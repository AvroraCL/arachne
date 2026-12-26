//! ag-psd handles the document, layer and channel records. Preserve a
//! color-managed exchange via Adobe image resource 1039, which is not
//! exposed by the library. All offsets are local to the two outer sections.
use super::Result;
use crate::icc;
use std::io::Write;

const MALFORMED: &str = "PSD 图像资源不完整";
const PROFILE: u16 = 1039;

fn take<'a>(bytes: &mut &'a [u8], n: usize) -> Result<&'a [u8]> {
    let (value, rest) = bytes.split_at_checked(n).ok_or(MALFORMED)?;
    *bytes = rest;
    Ok(value)
}

fn section<'a>(bytes: &mut &'a [u8]) -> Result<&'a [u8]> {
    let size = u32::from_be_bytes(take(bytes, 4)?.try_into()?) as usize;
    take(bytes, size)
}

fn sections(bytes: &[u8]) -> Result<(&[u8], &[u8], &[u8])> {
    let mut rest = bytes.get(26..).ok_or(MALFORMED)?;
    section(&mut rest)?;
    let prefix = &bytes[..bytes.len() - rest.len()];
    let resources = section(&mut rest)?;
    Ok((prefix, resources, rest))
}

pub(super) fn profile(bytes: &[u8]) -> Result<Option<&[u8]>> {
    let (_, mut records, _) = sections(bytes)?;
    let mut profile = None;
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
            if data.is_empty() || data.len() > crate::icc_upload::UPLOAD_LIMIT || profile.is_some()
            {
                return Err("PSD 颜色配置文件无效或重复".into());
            }
            if data.get(16..20) != Some(b"RGB ") {
                return Err("PSD 不是 RGB 颜色配置文件".into());
            }
            icc::profile(data)?;
            profile = Some(data);
        }
    }
    Ok(profile)
}

/// Strict ag-psd does not skip unknown resources (including ICC). After
/// checking their framing and taking the ICC profile ourselves, expose only
/// the layer records and composite. Slide the short header, not the image.
pub(super) fn prepare(bytes: &mut [u8]) -> Result<(&[u8], Option<Vec<u8>>)> {
    let icc = profile(bytes)?.map(<[u8]>::to_vec);
    let (prefix, metadata, _) = sections(bytes)?;
    let (count, offset) = (prefix.len(), metadata.len());
    bytes.copy_within(0..count, offset);
    let shifted = &mut bytes[offset..];
    shifted[count..count + 4].fill(0);
    Ok((shifted, icc))
}

pub(super) fn with_profile(bytes: &[u8], mut writer: impl Write) -> Result<()> {
    let (before, resources, after) = sections(bytes)?;
    let icc = icc::profile_bytes("srgb")?;
    if profile(bytes)?.is_some() {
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
