//! Compose immutable bitmap selections at their actual pixel positions.
//! Only the 4K interaction proxy or the final 16-bit mask is persisted.
//! Replay one source at a time so memory does not scale with click count.
use super::{
    drawing_canvas, native_coverage, with_layer_mask, DocumentInput, Result, SelectionRaster,
    SelectionRows, DOCUMENT_SIZE, INVALID,
};
use serde::Deserialize;
use std::io::{Cursor, Read, Seek, SeekFrom, Write};

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct NativeStack {
    native_mask_ops: Vec<Step>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Step {
    operation: Operation,
    invert: bool,
    #[serde(default)]
    offset: [i16; 2],
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Operation {
    Replace,
    Add,
    Subtract,
    Intersect,
}

impl Step {
    fn combine(&self, a: u16, b: u16) -> u16 {
        // Same fuzzy-set rules as selection_masks::combined_coverage.
        let v = match self.operation {
            Operation::Replace => b,
            Operation::Add => a.max(b),
            Operation::Subtract => a.min(!b),
            Operation::Intersect => a.min(b),
        };
        if self.invert {
            !v
        } else {
            v
        }
    }
}

// Translation is applied after each union, intersection or subtraction.
// Sample in the original grid. Clipping before translation ensures that
// artwork outside the board can never reappear when moving the selection.
fn overlap(start: usize, end: usize, extent: usize, delta: i64) -> std::ops::Range<usize> {
    let a = start.max(delta.max(0) as usize);
    let b = end.min((extent as i64 + delta).max(0) as usize);
    a.min(b)..b
}

fn sample_shifted(
    mask: &crate::feather_mask::DrawingMask,
    frame: &SelectionRows,
    step: &Step,
    [dx, dy]: [i64; 2],
    row: usize,
    tile: &mut [[u8; 2]],
    scratch: &mut Vec<[u8; 2]>,
) {
    let w = frame.width();
    let h = tile.len() / w;
    let [left, top, ..] = frame.bounds;
    let sample = |origin, shape, target: &mut [[u8; 2]]| {
        crate::framed_document::sample_mask(mask, frame.size, shape, origin, target, |p, v| {
            let b = (f64::from(v.clamp(0., 1.)) * 65535.).round() as u16;
            *p = step.combine(u16::from_be_bytes(*p), b).to_be_bytes();
        });
    };
    if [dx, dy] == [0, 0] {
        sample([left, top + row], [w, h], tile);
        return;
    }
    let cols = overlap(0, w, w, dx);
    let rows = overlap(row, row + h, frame.height(), dy);
    let outside = if step.invert { [255; 2] } else { [0; 2] };
    if cols.is_empty() || rows.is_empty() {
        tile.fill(outside);
        return;
    }
    let start = [
        left + (cols.start as i64 - dx) as usize,
        top + (rows.start as i64 - dy) as usize,
    ];
    let span = |y: usize| {
        let x = (y - row) * w + cols.start;
        x..x + cols.len()
    };
    scratch.clear();
    for y in rows.clone() {
        scratch.extend_from_slice(&tile[span(y)]);
    }
    sample(start, [cols.len(), rows.len()], scratch);
    tile.fill(outside);
    for (y, values) in rows.zip(scratch.chunks_exact(cols.len())) {
        tile[span(y)].copy_from_slice(values);
    }
}

trait Scratch: Read + Write + Seek {}
impl<T: Read + Write + Seek> Scratch for T {}

impl NativeStack {
    fn compose(
        &self,
        drawing: &DocumentInput,
        frame: &SelectionRows,
        mut emit: impl FnMut(usize, &[u8]) -> std::io::Result<()>,
    ) -> Result<()> {
        let document = drawing
            .embedded_documents
            .get(&drawing.image_document_id)
            .ok_or(INVALID)?;
        let layers = document["layers"].as_array().ok_or(INVALID)?;
        let ops = &self.native_mask_ops;
        let [w, h] = [frame.width(), frame.height()];
        let (dimensions, bounds) = drawing_canvas(document)?;
        if frame.size != DOCUMENT_SIZE * 2
            || dimensions != [w, h]
            || w == 0
            || h == 0
            || bounds.into_iter().any(|v| (v * 2.).fract() != 0.)
            || ops.len() != layers.len()
            || ops.is_empty()
        {
            return Err(INVALID.into());
        }
        // Store only the accumulated grayscale plane in board coordinates.
        // Large boards spill to a private delete-on-close file.
        let length = if ops.len() == 1 { 0 } else { w * h * 2 };
        let mut scratch: Box<dyn Scratch> = if length <= 16 << 20 {
            Box::new(Cursor::new(Vec::with_capacity(length)))
        } else {
            Box::new(crate::drawing_scratch::temporary_file(
                &std::env::temp_dir(),
            )?)
        };
        let rows = (65536 / w).min(h);
        let mut strip = vec![[0u8; 2]; w * rows];
        // Accumulate directly at the final destination. A move of an
        // earlier result must not move layers added later.
        let mut shift = [0i64; 2];
        for step in ops {
            for axis in 0..2 {
                shift[axis] += i64::from(step.offset[axis]);
            }
        }
        let mut translated = Vec::new();
        for (index, (step, layer)) in ops.iter().zip(layers).enumerate() {
            if (index == 0) != (step.operation == Operation::Replace)
                || !layer["maskRaster"].is_object()
            {
                return Err(INVALID.into());
            }
            with_layer_mask(layer, &drawing.assets, frame.size, |mask| {
                let mask = mask.ok_or(INVALID)?;
                for row in (0..h).step_by(rows) {
                    let n = (h - row).min(rows);
                    let tile = &mut strip[..w * n];
                    let offset = (row * w * 2) as u64;
                    if index != 0 {
                        scratch.seek(SeekFrom::Start(offset))?;
                        scratch.read_exact(tile.as_flattened_mut())?;
                    }
                    sample_shifted(mask, frame, step, shift, row, tile, &mut translated);
                    if index + 1 == ops.len() {
                        emit(row, tile.as_flattened())?;
                    } else {
                        scratch.seek(SeekFrom::Start(offset))?;
                        scratch.write_all(tile.as_flattened())?;
                    }
                }
                Ok(())
            })?;
            for axis in 0..2 {
                shift[axis] -= i64::from(step.offset[axis]);
            }
        }
        Ok(())
    }

    pub(super) fn preview(&self, drawing: &DocumentInput, size: usize) -> Result<SelectionRaster> {
        let image = drawing
            .embedded_documents
            .get(&drawing.image_document_id)
            .ok_or(INVALID)?;
        let (_, bounds) = drawing_canvas(image)?;
        native_coverage(size, bounds, |frame, put| {
            let [left, top, ..] = frame.bounds;
            self.compose(drawing, &frame, |first, strip| {
                for (row, line) in strip.chunks_exact(2 * frame.width()).enumerate() {
                    for (x, v) in line.chunks_exact(2).enumerate() {
                        put(
                            left + x,
                            top + first + row,
                            u16::from_be_bytes([v[0], v[1]]) as f32 / 65535.,
                        );
                    }
                }
                Ok(())
            })?;
            Ok(true)
        })?
        .ok_or_else(|| INVALID.into())
    }

    pub(crate) fn write_png(&self, drawing: &DocumentInput, out: impl Write) -> Result<()> {
        let image = drawing
            .embedded_documents
            .get(&drawing.image_document_id)
            .ok_or(INVALID)?;
        let ([w, h], bounds) = drawing_canvas(image)?;
        let frame = SelectionRows::new(DOCUMENT_SIZE * 2, bounds);
        let mut png = png::Encoder::new(out, w as u32, h as u32);
        png.set_color(png::ColorType::Grayscale);
        png.set_depth(png::BitDepth::Sixteen);
        png.set_filter(png::Filter::Up);
        let mut writer = png.write_header()?;
        let mut stream = writer.stream_writer()?;
        self.compose(drawing, &frame, |_, strip| stream.write_all(strip))?;
        stream.finish()?;
        writer.finish()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn translated_strips_intersect_the_original_board() {
        assert_eq!(overlap(0, 8, 8, 1), 1..8);
        assert_eq!(overlap(0, 8, 8, -1), 0..7);
        assert_eq!(overlap(8, 16, 32, 11), 11..16);
        assert_eq!(overlap(8, 16, 32, -17), 8..15);
        assert!(overlap(0, 8, 8, -20).is_empty());
        assert!(overlap(8, 16, 32, 19).is_empty());
    }

    #[test]
    fn native_alpha_rules_preserve_low_bytes_and_invert_after_composition() {
        for (operation, expected) in [
            (Operation::Replace, 27900),
            (Operation::Add, 42001),
            (Operation::Subtract, 37635),
            (Operation::Intersect, 27900),
        ] {
            let mut step = Step {
                operation,
                invert: false,
                offset: [0; 2],
            };
            assert_eq!(step.combine(42001, 27900), expected);
            step.invert = true;
            assert_eq!(step.combine(42001, 27900), !expected);
        }
    }
}
