//! Data masks ignore ICC and gamma. PNG stores 16-bit codes big-endian;
//! retain that representation through PSD handoff and mask-only export.
use super::{Channel, Result};
use crate::document_png::RasterReader;

#[inline]
pub(super) fn coverage(p: &[u8], channel: Channel, key: Option<&[u8]>) -> u32 {
    let channels = p.len() / 2;
    let read = |i: usize| u32::from(u16::from_be_bytes([p[2 * i], p[2 * i + 1]]));
    let a = if channels % 2 == 0 {
        read(channels - 1)
    } else if key == Some(p) {
        0
    } else {
        65535
    };
    match channel {
        Channel::Alpha => a,
        Channel::Gray => {
            let gray = if channels < 3 {
                read(0)
            } else {
                (19595 * read(0) + 38470 * read(1) + 7471 * read(2) + 32768) >> 16
            };
            (gray * a + 32767) / 65535
        }
    }
}

pub(super) fn read<const N: usize>(
    reader: &mut RasterReader,
    channel: Channel,
    inverted: bool,
) -> Result<Vec<[u8; N]>> {
    debug_assert_eq!(N, 2);
    let info = reader.info();
    let [w, h] = [info.width as usize, info.height as usize];
    let channels = reader.output_color_type().0.samples();
    let bytes = 2 * channels;
    let key = info.trns.as_deref().map(ToOwned::to_owned);
    let mut samples = Vec::new();
    samples.try_reserve_exact(w * h)?;
    let mut append = |row: &[u8]| {
        for p in row.chunks_exact(bytes) {
            let value = coverage(p, channel, key.as_deref());
            let shade = if inverted { 65535 - value } else { value } as u16;
            let mut out = [0; N];
            out.copy_from_slice(&shade.to_be_bytes());
            samples.push(out);
        }
    };
    if info.interlaced {
        let mut frame = Vec::new();
        frame.try_reserve_exact(w * h * bytes)?;
        frame.resize(w * h * bytes, 0);
        reader.next_frame(&mut frame)?;
        append(&frame);
    } else {
        for _ in 0..h {
            append(reader.next_row()?.ok_or("16 位蒙版缺少像素行")?.data());
        }
    }
    reader.finish()?;
    if samples.len() != w * h {
        return Err("16 位蒙版像素数不正确".into());
    }
    Ok(samples)
}
