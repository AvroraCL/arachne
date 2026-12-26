//! Decode only the embedded, full-resolution compatibility image. Do not
//! evaluate adjustment layers or follow links to smart-object source files.
use super::{plane, resources, samples::Samples, Result};

const MISSING: &str = "PSD 未保存兼容合成图，请在原软件中启用兼容性后另存副本";

pub(super) struct Preview<'a> {
    samples: &'a [u8],
    compression: u16,
    channels: usize,
    transparent: bool,
    wide: bool,
}

// A negative signed layer count declares merged transparency. A fourth
// channel on its own is often a saved selection or spot ink. High-depth
// documents may put the count in a tagged Lr16 block instead.
fn has_alpha(mut layers: &[u8], wide: bool) -> Result<bool> {
    if layers.is_empty() {
        return Ok(false);
    }
    let records = resources::section(&mut layers)?;
    let negative = |records: &[u8]| records.len() >= 2 && records[0] & 0x80 != 0;
    if !wide || layers.is_empty() {
        return Ok(negative(records));
    }
    resources::section(&mut layers)?; // global layer mask
    while let Some((header, mut rest)) = layers.split_at_checked(8) {
        if !matches!(&header[..4], b"8BIM" | b"8B64") {
            break;
        }
        let data = resources::section(&mut rest)?;
        if &header[4..] == b"Lr16" {
            return Ok(negative(data));
        }
        let padding = (4 - data.len() % 4) % 4;
        layers = rest.get(padding..).unwrap_or_default();
    }
    Ok(negative(records))
}

impl<'a> Preview<'a> {
    pub(super) fn locate(document: &'a [u8], meta: &resources::Metadata) -> Result<Self> {
        if meta.no_preview {
            return Err(MISSING.into());
        }
        let channels = usize::from(u16::from_be_bytes(document[12..14].try_into()?));
        let wide = document[23] == 16;
        let (_, _, mut tail) = resources::sections(document)?;
        let transparent = has_alpha(resources::section(&mut tail)?, wide)?;
        if !(3..=56).contains(&channels) || transparent && channels == 3 {
            return Err("PSD 合成图通道数无效".into());
        }
        let (kind, samples) = tail.split_at_checked(2).ok_or(MISSING)?;
        let compression = u16::from_be_bytes(kind.try_into()?);
        if samples.is_empty() || compression > 3 {
            return Err(MISSING.into());
        }
        Ok(Self {
            samples,
            compression,
            channels,
            transparent,
            wide,
        })
    }

    pub(super) fn decode(self, width: u32, height: u32) -> Result<Samples<'a>> {
        let planes = plane::split(
            self.samples,
            self.compression,
            width as usize,
            height as usize,
            self.wide,
            self.channels,
        )?;
        Samples::merged([width, height], self.wide, planes, self.transparent)
    }
}
