//! Ask ag-psd for the standard layer records, Unicode names, group markers,
//! masks and blending metadata. Its convenience writer expands RGBA8 to
//! wider samples and clones large pixel arrays. Instead pass tiny channel
//! range IDs through its raw-data API and stream the actual encoded bytes
//! in the same order as the resulting records.
use super::{
    encoded::Channels, resources, Layer, LayerAdditionalInfo, PixelData, Psd, Result, Source,
    Stack, WriteOptions, BLENDS,
};
use ag_psd::psd::{ColorMode, LayerMaskData, LayerRawData};
use std::{
    fs::File,
    io::{BufWriter, Write},
    path::Path,
};

struct Encoder<'a> {
    dir: &'a Path,
    channels: Channels,
    hints: Vec<resources::Hint>,
    wide: bool,
}

impl Encoder<'_> {
    fn record(&mut self, l: &Layer) -> Result<Source> {
        let mode = BLENDS
            .iter()
            .find(|(key, _)| *key == l.blend)
            .ok_or("PSD 不支持此图层混合模式")?
            .1;
        self.hints.push(resources::Hint {
            opacity: l.opacity,
            base: l.mask.as_ref().map_or(1., |mask| mask.base),
            density: l.mask.as_ref().map_or(1., |mask| mask.density),
            linear: !l.srgb_blend,
            position: l.editing.locked && l.editing.position_locked,
            unlinked: l.mask.as_ref().is_some_and(|mask| mask.unlinked),
        });
        let mut record = Source {
            additional_info: LayerAdditionalInfo {
                name: Some(l.name.clone()),
                protected_info: l.editing.protection(),
                layer_color: l.editing.label(),
                id: Some(self.hints.len() as f64),
                ..Default::default()
            },
            hidden: Some(!l.visible),
            transparency_protected: Some(l.editing.locked || l.editing.alpha_locked),
            opacity: Some(l.opacity),
            clipping: Some(l.clipped),
            blend_mode: Some(mode),
            ..Default::default()
        };
        let mut channels = vec![];
        if let Some(children) = &l.children {
            record.children = Some(
                children
                    .iter()
                    .map(|item| self.record(item))
                    .collect::<Result<_>>()?,
            );
            record.opened = Some(true);
        } else {
            let path = self.dir.join(l.file.as_deref().ok_or("找不到图层文件")?);
            let [x, y, w, h] =
                self.channels
                    .layer(&path, self.wide, false, l.keep_extent, &mut channels)?;
            record.left = Some(f64::from(l.x + x));
            record.top = Some(f64::from(l.y + y));
            record.right = Some(f64::from(l.x + x + w));
            record.bottom = Some(f64::from(l.y + y + h));
        }
        if let Some(mask) = &l.mask {
            let [_, _, w, h] = self.channels.layer(
                &self.dir.join(&mask.file),
                self.wide,
                true,
                true,
                &mut channels,
            )?;
            record.additional_info.mask = Some(LayerMaskData {
                top: Some(f64::from(mask.y)),
                left: Some(f64::from(mask.x)),
                bottom: Some(f64::from(mask.y + h)),
                right: Some(f64::from(mask.x + w)),
                disabled: Some(!mask.enabled),
                default_color: Some(if mask.base < 0.5 { 0. } else { 255. }),
                user_mask_density: (mask.density != 1.).then_some(mask.density),
                user_mask_feather: (mask.feather != 0.).then_some(mask.feather),
                ..Default::default()
            });
        }
        if !channels.is_empty() {
            record.raw_data = Some(LayerRawData {
                large: false,
                channels,
                color_mode: ColorMode::Rgb,
                bits_per_channel: if self.wide { 16. } else { 8. },
            });
        }
        Ok(record)
    }
}

const INVALID: &str = "PSD 图层记录与通道不匹配";
fn take<'a>(bytes: &mut &'a [u8], size: usize) -> Result<&'a [u8]> {
    let (part, rest) = bytes.split_at_checked(size).ok_or(INVALID)?;
    *bytes = rest;
    Ok(part)
}

// Only inspect the trusted, just-generated ag-psd records. A different
// channel layout in a future library version must fail before publication.
fn records(body: &[u8], wide: bool, channels: &mut Channels, out: &mut impl Write) -> Result<()> {
    let mut rest = body;
    let count = i16::from_be_bytes(take(&mut rest, 2)?.try_into()?).unsigned_abs();
    let mut lengths = Vec::new();
    for _ in 0..count {
        take(&mut rest, 16)?; // layer rectangle
        let n = u16::from_be_bytes(take(&mut rest, 2)?.try_into()?);
        for _ in 0..n {
            take(&mut rest, 2)?; // channel ID
            let at = body.len() - rest.len();
            let size = u32::from_be_bytes(take(&mut rest, 4)?.try_into()?);
            lengths.push((at, size));
        }
        let blend = take(&mut rest, 12)?;
        if &blend[..4] != b"8BIM" {
            return Err(INVALID.into());
        }
        resources::section(&mut rest)?; // variable mask, name and tagged blocks
    }
    let mut header = body[..body.len() - rest.len()].to_vec();
    let mut size = header.len() as u64;
    let mut blocks = Vec::with_capacity(lengths.len());
    for (at, n) in lengths {
        let code = take(&mut rest, 2)?;
        let block = match n {
            2 => None, // empty channels on folder dividers
            6 if code == [0, 2] => {
                let id = u32::from_be_bytes(take(&mut rest, 4)?.try_into()?);
                let length = channels.length(id)?.checked_add(2).ok_or(INVALID)?;
                header[at..at + 4].copy_from_slice(&length.to_be_bytes());
                size += u64::from(length - 2);
                Some(id)
            }
            _ => return Err(INVALID.into()),
        };
        size += 2;
        blocks.push((code, block));
    }
    if rest.len() > 3 || rest.iter().any(|&b| b != 0) {
        return Err(INVALID.into());
    }
    let padded = u32::try_from(size.next_multiple_of(4)).map_err(|_| "PSD 图层数据过大")?;
    let overhead = if wide { 20 } else { 8 };
    out.write_all(&padded.checked_add(overhead).ok_or(INVALID)?.to_be_bytes())?;
    if wide {
        out.write_all(&[0; 8])?; // empty regular layer section and global mask
        out.write_all(b"8BIMLr16")?;
    }
    out.write_all(&padded.to_be_bytes())?;
    out.write_all(&header)?;
    for (code, block) in blocks {
        out.write_all(code)?;
        if let Some(id) = block {
            channels.copy(id, out)?;
        }
    }
    out.write_all(&[0; 3][..padded as usize - size as usize])?;
    if !wide {
        out.write_all(&[0; 4])?;
    }
    Ok(())
}

pub(in crate::layered) fn write(
    stack: &Stack,
    dir: &Path,
    output: &Path,
    profile: &[u8],
) -> Result<()> {
    super::check_size(stack.width, stack.height)?;
    if !matches!(stack.bit_depth, 8 | 16) || stack.layers.is_empty() {
        return Err(INVALID.into());
    }
    let wide = stack.bit_depth == 16;
    let mut encoder = Encoder {
        dir,
        channels: Channels::new(dir)?,
        hints: vec![],
        wide,
    };
    let children = stack
        .layers
        .iter()
        .map(|l| encoder.record(l))
        .collect::<Result<Vec<_>>>()?;
    let preview =
        encoder
            .channels
            .preview(&dir.join("merged.png"), stack.width, stack.height, wide)?;
    // A one-pixel descriptor selects the correct alpha flag and signed
    // layer count without allocating a canvas. The dimensions and preview
    // below always come from the real full-resolution PNG.
    let layout = Psd {
        width: 1.,
        height: 1.,
        bits_per_channel: Some(f64::from(stack.bit_depth)),
        image_data: Some(PixelData {
            width: 1,
            height: 1,
            data: vec![0, 0, 0, if preview.alpha { 0 } else { 255 }],
        }),
        children: Some(children),
        image_resources: Some(ag_psd::psd::ImageResources {
            xmp_metadata: resources::layer_xmp(&encoder.hints),
            ..Default::default()
        }),
        ..Default::default()
    };
    let mut bytes = ag_psd::write_psd(
        &layout,
        &WriteOptions {
            no_background: Some(true),
            ..Default::default()
        },
    );
    bytes[14..18].copy_from_slice(&stack.height.to_be_bytes());
    bytes[18..22].copy_from_slice(&stack.width.to_be_bytes());
    let (_, _, mut tail) = resources::sections(&bytes)?;
    let header = &bytes[..bytes.len() - tail.len()];
    let mut section = resources::section(&mut tail)?;
    let normal = resources::section(&mut section)?;
    let body = if wide {
        if !normal.is_empty()
            || !resources::section(&mut section)?.is_empty()
            || take(&mut section, 8)? != b"8BIMLr16"
        {
            return Err(INVALID.into());
        }
        resources::section(&mut section)?
    } else {
        if !resources::section(&mut section)?.is_empty() {
            return Err(INVALID.into());
        }
        normal
    };
    if !section.is_empty() {
        return Err(INVALID.into());
    }
    let mut out = BufWriter::new(File::create_new(output)?);
    resources::with_profile(header, profile, &mut out)?;
    records(body, wide, &mut encoder.channels, &mut out)?;
    preview.write(&mut encoder.channels, &mut out)?;
    out.flush()?;
    Ok(())
}
