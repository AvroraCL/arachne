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
            || ops.len() < 2
        {
            return Err(INVALID.into());
        }
        // Store only the accumulated grayscale plane in board coordinates.
        // Large boards spill to a private delete-on-close file.
        let length = w * h * 2;
        let mut scratch: Box<dyn Scratch> = if length <= 16 << 20 {
            Box::new(Cursor::new(Vec::with_capacity(length)))
        } else {
            Box::new(crate::drawing_scratch::temporary_file(
                &std::env::temp_dir(),
            )?)
        };
        let rows = (65536 / w).min(h);
        let mut strip = vec![[0u8; 2]; w * rows];
        let [left, top, ..] = frame.bounds;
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
                    crate::framed_document::sample_mask(
                        mask,
                        frame.size,
                        [w, n],
                        [left, top + row],
                        tile,
                        |p, v| {
                            let b = (f64::from(v.clamp(0., 1.)) * 65535.).round() as u16;
                            *p = step.combine(u16::from_be_bytes(*p), b).to_be_bytes();
                        },
                    );
                    if index + 1 == ops.len() {
                        emit(row, tile.as_flattened())?;
                    } else {
                        scratch.seek(SeekFrom::Start(offset))?;
                        scratch.write_all(tile.as_flattened())?;
                    }
                }
                Ok(())
            })?;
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
            };
            assert_eq!(step.combine(42001, 27900), expected);
            step.invert = true;
            assert_eq!(step.combine(42001, 27900), !expected);
        }
    }
}
