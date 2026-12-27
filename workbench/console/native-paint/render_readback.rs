//! Plan bounded readbacks from a bottom-up GPU framebuffer to top-down files.

use crate::render_region::output_size;
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
pub(crate) struct Region {
    frame: [u32; 2],
    pixels: [u32; 4],
    output: [u32; 2],
    crop: bool,
}

struct Frame {
    height: u32,
    pixels: [u32; 4],
    output: [u32; 2],
    crop: bool,
}

impl Frame {
    fn checked(size: [u32; 2], region: Option<Region>) -> Result<Self, &'static str> {
        const ERROR: &str = "渲染裁切与当前帧尺寸不一致";
        let [width, height] = size;
        if size
            .iter()
            .any(|&extent| extent == 0 || extent > i32::MAX as u32)
        {
            return Err(ERROR);
        }
        let Some(region) = region else {
            return Ok(Self {
                height,
                pixels: [0, 0, width, height],
                output: size,
                crop: false,
            });
        };
        let [left, top, right, bottom] = region.pixels;
        if region.frame != size
            || left >= right
            || right > width
            || top >= bottom
            || bottom > height
        {
            return Err(ERROR);
        }
        let output = output_size(size, region.pixels, region.crop);
        if output != region.output {
            return Err(ERROR);
        }
        Ok(Self {
            height,
            pixels: region.pixels,
            output,
            crop: region.crop,
        })
    }
}

// Keep one GPU allocation across all strips. Crop coordinates always live
// in the original camera frame, including the denoiser's guard pixels.
#[derive(Serialize)]
pub(crate) struct TraceWindow {
    left: u32,
    span: u32,
    y: u32,
    rows: u32,
    step: u32,
    size: u32,
    pad: u32,
}

pub(crate) fn trace_window(
    size: [u32; 2],
    region: Option<Region>,
    oidn: bool,
) -> Result<TraceWindow, &'static str> {
    let frame = Frame::checked(size, region)?;
    let [width, height] = size;
    let [x, y] = if frame.crop {
        [frame.pixels[0], frame.pixels[1]]
    } else {
        [0, 0]
    };
    let [columns, rows] = frame.output;
    let pad = if oidn { 128 } else { 0 };
    // Three also allocates a quarter-scale draft target, even for stills.
    let span = (columns + 2 * pad).max(4).min(width);
    let left = x.saturating_sub(pad).min(width - span);
    let padded_rows = (rows + 2 * pad).min(height);
    // All PNG/EXR strip sizes divide 128. Align internal cuts to both.
    let step = if span.max(padded_rows) <= 4096 {
        rows
    } else {
        ((4 * 1024 * 1024 / span / 128).max(1) * 128).min(rows)
    };
    Ok(TraceWindow {
        left,
        span,
        y,
        rows,
        step,
        size: (step + 2 * pad).max(4).min(height),
        pad,
    })
}

#[derive(Serialize)]
pub(crate) struct PngStrip {
    read: [u32; 4],
    bounds: [i32; 4],
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PngReadback {
    buffer_pixels: u64,
    strips: Vec<PngStrip>,
}

pub(crate) fn png(size: [u32; 2], region: Option<Region>) -> Result<PngReadback, &'static str> {
    let frame = Frame::checked(size, region)?;
    let [left, top, right, bottom] = frame.pixels;
    let [out_width, out_height] = frame.output;
    let [x, y] = if frame.crop { [left, top] } else { [0, 0] };
    let strip_height = out_height.min(64);
    let strips = (0..out_height)
        .step_by(strip_height as usize)
        .map(|row| {
            let rows = strip_height.min(out_height - row);
            let y0 = (y + row) as i32;
            PngStrip {
                read: [x, frame.height - y - row - rows, out_width, rows],
                bounds: [
                    (left - x) as i32,
                    top as i32 - y0,
                    (right - x) as i32,
                    bottom as i32 - y0,
                ],
            }
        })
        .collect();
    Ok(PngReadback {
        buffer_pixels: u64::from(out_width) * u64::from(strip_height),
        strips,
    })
}

#[derive(Serialize)]
pub(crate) struct ExrStrip {
    first: u32,
    rows: u32,
    read: Option<[u32; 4]>,
    top: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ExrReadback {
    output: [u32; 2],
    source_width: u32,
    buffer_pixels: u64,
    left: u32,
    strips: Vec<ExrStrip>,
}

pub(crate) fn exr(size: [u32; 2], region: Option<Region>) -> Result<ExrReadback, &'static str> {
    let frame = Frame::checked(size, region)?;
    let [left, top, right, bottom] = frame.pixels;
    let width = right - left;
    let height = bottom - top;
    let [placed_x, placed_y] = if frame.crop { [0, 0] } else { [left, top] };
    let out_height = frame.output[1];
    let strips = (0..out_height)
        .step_by(128)
        .map(|row| {
            let rows = 128.min(out_height - row);
            let start = row.max(placed_y);
            let end = (row + rows).min(placed_y + height);
            let read = (start < end).then(|| {
                [
                    left,
                    frame.height - (top + (end - placed_y)),
                    width,
                    end - start,
                ]
            });
            ExrStrip {
                first: row,
                rows,
                read,
                top: start,
            }
        })
        .collect();
    Ok(ExrReadback {
        output: frame.output,
        source_width: width,
        buffer_pixels: u64::from(width) * u64::from(height.min(128)),
        left: placed_x,
        strips,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detail_render_uses_only_the_crop_and_neighbouring_filter_samples() {
        let size = [8192, 4320];
        let area = || {
            Some(Region {
                frame: size,
                pixels: [1200, 513, 1391, 677],
                output: [191, 164],
                crop: true,
            })
        };
        let exact = trace_window(size, area(), false).unwrap();
        assert_eq!(
            [exact.left, exact.y, exact.span, exact.size],
            [1200, 513, 191, 164]
        );
        assert_eq!(exact.step, exact.rows);
        let padded = trace_window(size, area(), true).unwrap();
        assert_eq!(
            [padded.left, padded.span, padded.size, padded.pad],
            [1072, 447, 420, 128]
        );
        let full = trace_window(size, None, true).unwrap();
        assert_eq!([full.left, full.step, full.size], [0, 512, 768]);
    }

    #[test]
    fn near_edge_detail_stays_in_frame_and_invalid_extents_are_rejected() {
        let size = [200, 137];
        let last = Some(Region {
            frame: size,
            pixels: [199, 136, 200, 137],
            output: [1, 1],
            crop: true,
        });
        let w = trace_window(size, last, false).unwrap();
        assert_eq!([w.left, w.span, w.size, w.step], [196, 4, 4, 1]);
        assert!(trace_window([0, 20], None, true).is_err());
    }

    #[test]
    fn png_strip_coordinates_keep_crop_and_bottom_up_readback_aligned() {
        let frame = [155, 147];
        let cropped = Region {
            frame,
            pixels: [7, 6, 132, 135],
            output: [125, 129],
            crop: true,
        };
        let plan = png(frame, Some(cropped)).unwrap();
        assert_eq!(plan.buffer_pixels, 125 * 64);
        assert_eq!(
            plan.strips
                .iter()
                .map(|strip| strip.read)
                .collect::<Vec<_>>(),
            [[7, 77, 125, 64], [7, 13, 125, 64], [7, 12, 125, 1],]
        );
        assert_eq!(plan.strips[1].bounds, [0, -64, 125, 65]);
    }

    #[test]
    fn exr_region_keeps_empty_strip_and_places_intersecting_rows() {
        let frame = [149, 321];
        let region = Region {
            frame,
            pixels: [7, 140, 111, 299],
            output: frame,
            crop: false,
        };
        let plan = exr(frame, Some(region)).unwrap();
        assert_eq!(plan.left, 7);
        assert_eq!(plan.buffer_pixels, 104 * 128);
        assert!(plan.strips[0].read.is_none());
        assert_eq!(plan.strips[1].read, Some([7, 65, 104, 116]));
        assert_eq!(plan.strips[1].top, 140);
        assert_eq!(plan.strips[2].read, Some([7, 22, 104, 43]));
        assert_eq!(plan.strips[2].rows, 65);
        let bad_output = Region {
            frame,
            pixels: [2, 2, 3, 3],
            output: [3, 3],
            crop: true,
        };
        assert!(png(frame, Some(bad_output)).is_err());
    }
}
