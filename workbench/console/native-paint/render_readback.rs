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
    // Crop determines the file canvas, not the amount of light to trace.
    let [x, y, right, bottom] = frame.pixels;
    let [columns, rows] = [right - x, bottom - y];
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
pub(crate) struct Strip {
    first: u32,
    rows: u32,
    read: Option<[u32; 4]>,
    top: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Readback {
    output: [u32; 2],
    source_width: u32,
    buffer_pixels: u64,
    left: u32,
    strips: Vec<Strip>,
}

// Both encoders stream whole output rows. Start a new strip at each
// edge of the traced area so no strip straddles a band boundary. Empty
// rows consume no GPU bandwidth, even for a full-frame output canvas.
fn readback(size: [u32; 2], region: Option<Region>, limit: u32) -> Result<Readback, &'static str> {
    let frame = Frame::checked(size, region)?;
    let [left, top, right, bottom] = frame.pixels;
    let width = right - left;
    let height = bottom - top;
    let [placed_x, placed_y] = if frame.crop { [0, 0] } else { [left, top] };
    let mut strips = Vec::new();
    for (range, inside) in [
        (0..placed_y, false),
        (placed_y..placed_y + height, true),
        (placed_y + height..frame.output[1], false),
    ] {
        let end = range.end;
        for first in range.step_by(limit as usize) {
            let rows = limit.min(end - first);
            let read = inside.then(|| {
                [
                    left,
                    frame.height - top - (first - placed_y) - rows,
                    width,
                    rows,
                ]
            });
            strips.push(Strip {
                first,
                rows,
                read,
                top: first,
            });
        }
    }
    Ok(Readback {
        output: frame.output,
        source_width: width,
        buffer_pixels: u64::from(width) * u64::from(height.min(limit)),
        left: placed_x,
        strips,
    })
}

pub(crate) fn exr(size: [u32; 2], region: Option<Region>) -> Result<Readback, &'static str> {
    readback(size, region, 128)
}

pub(crate) fn png(size: [u32; 2], region: Option<Region>) -> Result<Readback, &'static str> {
    readback(size, region, 64)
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
    fn preserving_the_canvas_does_not_allocate_or_read_its_margins() {
        let frame = [8192, 4320];
        let area = || {
            Some(Region {
                frame,
                pixels: [1234, 173, 1241, 180],
                output: frame,
                crop: false,
            })
        };
        let w = trace_window(frame, area(), false).unwrap();
        assert_eq!([w.left, w.y, w.span, w.size], [1234, 173, 7, 7]);
        for plan in [exr(frame, area()).unwrap(), png(frame, area()).unwrap()] {
            assert_eq!(plan.output, frame);
            assert_eq!(plan.buffer_pixels, 49);
            assert_eq!(plan.left, 1234);
            let mut cursor = 0;
            let mut inside = 0;
            for strip in plan.strips {
                assert_eq!(strip.first, cursor);
                if let Some(read) = strip.read {
                    assert_eq!(read, [1234, 4140, 7, 7]);
                    inside += 1;
                }
                cursor += strip.rows;
            }
            assert_eq!(cursor, frame[1]);
            assert_eq!(inside, 1);
        }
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
                .map(|strip| strip.read.unwrap())
                .collect::<Vec<_>>(),
            [[7, 77, 125, 64], [7, 13, 125, 64], [7, 12, 125, 1],]
        );
        assert_eq!([plan.strips[1].first, plan.strips[1].rows], [64, 64]);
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
        assert!(plan.strips[1].read.is_none());
        assert_eq!(plan.strips[2].read, Some([7, 53, 104, 128]));
        assert_eq!(plan.strips[2].top, 140);
        assert_eq!(plan.strips[3].read, Some([7, 22, 104, 31]));
        assert_eq!(plan.strips[4].rows, 22);
        assert!(plan.strips[4].read.is_none());
        let bad_output = Region {
            frame,
            pixels: [2, 2, 3, 3],
            output: [3, 3],
            crop: true,
        };
        assert!(png(frame, Some(bad_output)).is_err());
    }
}
