//! Execute drawing selections that do not require a composed image.

use crate::{
    byte_mask, document_png, filters, morphology, path_selection, pen_geometry, sampling,
    selection_masks, uv_selection::SelectionFrame,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    io::{Read, Write},
    path::PathBuf,
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const DOCUMENT_SIZE: usize = 4096;
const INVALID: &str = "选区修改参数无效";

#[derive(Deserialize)]
struct Request {
    size: usize,
    frame: [f64; 4],
    assets: BTreeMap<String, PathBuf>,
    selection: Selection,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Selection {
    source: Source,
    operation: Operation,
    previous: Option<Shape>,
    candidate: Option<Shape>,
    transform: Option<Affine>,
    path: Option<PenPath>,
    pixels: Option<usize>,
    #[serde(default)]
    feather: u16,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Source {
    Path,
    Refine,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Operation {
    Replace,
    Invert,
    Add,
    Subtract,
    Intersect,
    Expand,
    Contract,
    Smooth,
    Reshape,
}

type Point = [f64; 2];
type Ring = Vec<Point>;

#[derive(Deserialize)]
struct PenPath {
    closed: bool,
    anchors: Vec<Anchor>,
}

#[derive(Deserialize)]
struct Anchor {
    point: Point,
    #[serde(default)]
    incoming: Point,
    #[serde(default)]
    outgoing: Point,
}

#[derive(Deserialize)]
struct Shape {
    rect: [f64; 4],
    coverage: Option<String>,
    polygon: Option<Ring>,
    regions: Option<Vec<Vec<Ring>>>,
    #[serde(default)]
    feather: u16,
}

#[derive(Deserialize)]
struct Affine {
    offset: Point,
    scale: Point,
    angle: f64,
    pivot: Point,
}

struct Tile {
    left: usize,
    top: usize,
    width: usize,
    height: usize,
    bytes: Vec<u8>,
}

fn normalized(value: f64) -> bool {
    (0.0..=1.0).contains(&value)
}

impl Request {
    fn clip(&self, pixels: &mut [u8]) {
        let [x, y, w, h] = self.frame;
        let [left, top, right, bottom] = [x, y, x + w, y + h].map(|value| {
            (value * self.size as f64 / DOCUMENT_SIZE as f64 - 0.5)
                .ceil()
                .clamp(0.0, self.size as f64) as usize
        });
        pixels[..top * self.size].fill(0);
        pixels[bottom * self.size..].fill(0);
        for row in pixels[top * self.size..bottom * self.size].chunks_exact_mut(self.size) {
            row[..left].fill(0);
            row[right..].fill(0);
        }
    }

    fn render_tile(&self, shape: &Shape) -> Result<Tile> {
        if !shape.rect.iter().copied().all(normalized)
            || shape.rect[0] >= shape.rect[2]
            || shape.rect[1] >= shape.rect[3]
            || shape.feather > 256
        {
            return Err(INVALID.into());
        }
        let size = self.size;
        let [x0, y0, x1, y1] = shape
            .rect
            .map(|edge| (edge * size as f64 - 0.5).ceil() as usize);
        let (width, height) = (x1 - x0, y1 - y0);
        let mut bytes = vec![0; width * height];
        if width == 0 || height == 0 {
            return Ok(Tile {
                left: x0,
                top: y0,
                width,
                height,
                bytes,
            });
        }
        let polygon = shape
            .polygon
            .as_ref()
            .map(|ring| std::slice::from_ref(ring));
        if let Some(asset) = &shape.coverage {
            let path = self.assets.get(asset).ok_or("找不到选区覆盖图")?;
            let crop = [x0, y0, width, height].map(|value| value as u32);
            let valid = if size == DOCUMENT_SIZE {
                document_png::decode_selection(
                    &fs::read(path)?,
                    DOCUMENT_SIZE as u32,
                    crop,
                    0,
                    &mut bytes,
                )?
            } else {
                let mut scaled = vec![0; size * size];
                let valid = document_png::decode_selection(
                    &fs::read(path)?,
                    DOCUMENT_SIZE as u32,
                    [0, 0, DOCUMENT_SIZE as u32, DOCUMENT_SIZE as u32],
                    size as u32,
                    &mut scaled,
                )?;
                for (y, row) in bytes.chunks_exact_mut(width).enumerate() {
                    row.copy_from_slice(&scaled[(y0 + y) * size + x0..(y0 + y) * size + x1]);
                }
                valid
            };
            if !valid {
                return Err("选区覆盖图格式无效".into());
            }
        } else if polygon.is_some() || shape.regions.is_some() {
            let mut points = Vec::new();
            let mut rings = vec![0];
            let mut regions = vec![0];
            let mut add_region = |contours: &[Ring]| -> Result<()> {
                if contours.is_empty() {
                    return Err(INVALID.into());
                }
                for ring in contours {
                    if ring.len() < 3 || !ring.iter().flatten().copied().all(normalized) {
                        return Err(INVALID.into());
                    }
                    points.extend_from_slice(ring);
                    rings.push(points.len());
                }
                regions.push(rings.len() - 1);
                Ok(())
            };
            if let Some(region) = polygon {
                add_region(region)?;
            }
            if let Some(items) = &shape.regions {
                for item in items {
                    add_region(item)?;
                }
            }
            SelectionFrame {
                raster: size,
                origin_x: 0,
                origin_y: 0,
                left: x0,
                right: x1,
                top: size - y1,
                bottom: size - y0,
            }
            .fill_regions(&points, &rings, &regions, &mut bytes);
            for row in 0..height / 2 {
                let lower = height - row - 1;
                let (top, bottom) = bytes.split_at_mut(lower * width);
                top[row * width..(row + 1) * width].swap_with_slice(&mut bottom[..width]);
            }
            for value in &mut bytes {
                *value *= 255;
            }
        } else {
            bytes.fill(255);
        }
        if shape.feather == 0 {
            return Ok(Tile {
                left: x0,
                top: y0,
                width,
                height,
                bytes,
            });
        }
        let radius = f64::from(shape.feather) * size as f64 / DOCUMENT_SIZE as f64;
        let pad = (3.0 * radius).ceil() as usize + 1;
        let (left, top) = (x0.saturating_sub(pad), y0.saturating_sub(pad));
        let width_padded = (x1 + pad).min(size) - left;
        let height_padded = (y1 + pad).min(size) - top;
        let mut expanded = vec![0; width_padded * height_padded];
        for (row, values) in bytes.chunks_exact(width).enumerate() {
            let start = (y0 - top + row) * width_padded + x0 - left;
            expanded[start..start + width].copy_from_slice(values);
        }
        let mut softened = vec![0; expanded.len()];
        byte_mask::shifted_blur(
            &expanded,
            &mut softened,
            [width_padded, height_padded],
            [0, 0],
            radius as f32,
        );
        Ok(Tile {
            left,
            top,
            width: width_padded,
            height: height_padded,
            bytes: softened,
        })
    }

    fn mask(&self, shape: Option<&Shape>) -> Result<Vec<u8>> {
        let mut pixels = vec![0; self.size * self.size];
        if let Some(shape) = shape {
            let tile = self.render_tile(shape)?;
            if tile.width != 0 {
                for (y, row) in tile.bytes.chunks_exact(tile.width).enumerate() {
                    let start = (tile.top + y) * self.size + tile.left;
                    pixels[start..start + tile.width].copy_from_slice(row);
                }
            }
        }
        Ok(pixels)
    }

    fn reshape(&self) -> Result<Vec<u8>> {
        let spec = self.selection.transform.as_ref().ok_or(INVALID)?;
        if !spec.pivot.iter().copied().all(normalized) || spec.scale.iter().any(|&n| n == 0.0) {
            return Err(INVALID.into());
        }
        let mut pixels: Vec<u8> = vec![0; self.size * self.size];
        let Some(shape) = &self.selection.previous else {
            return Ok(pixels);
        };
        let src = self.render_tile(shape)?;
        let size = self.size as f64;
        let [dx, dy] = spec.offset.map(|axis| axis * size);
        let [cx, cy] = spec.pivot.map(|axis| axis * size);
        let [sx, sy] = spec.scale;
        let angle = spec.angle.to_radians();
        let (s, c) = (angle.sin(), angle.cos());
        let (a, b, d, e) = (c / sx, s / sx, -s / sy, c / sy);
        let inverse = [
            a,
            b,
            cx - a * (cx + dx) - b * (cy + dy),
            d,
            e,
            cy - d * (cx + dx) - e * (cy + dy),
        ];
        if !inverse.iter().all(|n| n.is_finite()) {
            return Err(INVALID.into());
        }
        // The initialized output and structurally bounded tile are disjoint.
        unsafe {
            sampling::arachne_sample_affine_mask_v3(
                src.bytes.as_ptr(),
                src.width as isize,
                &[src.left, src.top, src.width, src.height],
                &[self.size, self.size],
                &inverse,
                self.size,
                self.size,
                pixels.as_mut_ptr().cast(),
            );
        }
        Ok(pixels)
    }

    fn path(&self) -> Result<Vec<u8>> {
        let path = self.selection.path.as_ref().ok_or(INVALID)?;
        if !path.closed
            || !(2..=256).contains(&path.anchors.len())
            || !path.anchors.iter().all(|anchor| {
                anchor.point.into_iter().all(normalized)
                    && anchor
                        .incoming
                        .into_iter()
                        .chain(anchor.outgoing)
                        .all(|n| n.abs() <= 2.0)
            })
            || self.selection.feather > 256
        {
            return Err(INVALID.into());
        }
        let anchors: Vec<_> = path
            .anchors
            .iter()
            .map(|a| [a.point, a.incoming, a.outgoing])
            .collect();
        let mut points = Vec::new();
        pen_geometry::flatten(&anchors, true, |point| points.push(point));
        let mut pixels = vec![0; self.size * self.size];
        path_selection::fill_path(&points, self.size, &mut pixels);
        if self.selection.feather == 0 {
            return Ok(pixels);
        }
        let mut soft = vec![0; pixels.len()];
        byte_mask::shifted_blur(
            &pixels,
            &mut soft,
            [self.size, self.size],
            [0, 0],
            f32::from(self.selection.feather),
        );
        Ok(soft)
    }

    fn render(&self) -> Result<Vec<u8>> {
        let selection = &self.selection;
        let previous = || self.mask(selection.previous.as_ref());
        match (selection.source, selection.operation) {
            (Source::Path, Operation::Replace) => self.path(),
            (Source::Refine, Operation::Replace) => previous(),
            (Source::Refine, Operation::Reshape) => self.reshape(),
            (Source::Refine, Operation::Expand | Operation::Contract | Operation::Smooth) => {
                let radius = selection
                    .pixels
                    .filter(|&n| (1..=256).contains(&n))
                    .ok_or(INVALID)?;
                let mut pixels = previous()?;
                if matches!(selection.operation, Operation::Smooth) {
                    byte_mask::smooth_selection(&mut pixels, self.size, radius as f32);
                    return Ok(pixels);
                }
                let mut output = vec![0; pixels.len()];
                let row = |y: usize| &pixels[y * self.size..(y + 1) * self.size];
                if matches!(selection.operation, Operation::Expand) {
                    morphology::morph::<true>(row, &mut output, [self.size, self.size], radius);
                } else {
                    morphology::morph::<false>(row, &mut output, [self.size, self.size], radius);
                }
                Ok(output)
            }
            (source, Operation::Add | Operation::Subtract | Operation::Intersect) => {
                let base = previous()?;
                let other = match source {
                    Source::Path => self.path()?,
                    Source::Refine => {
                        self.mask(Some(selection.candidate.as_ref().ok_or(INVALID)?))?
                    }
                };
                let mode = match selection.operation {
                    Operation::Add => 0,
                    Operation::Subtract => 1,
                    _ => 2,
                };
                let mut output = vec![0; base.len()];
                selection_masks::combine(&base, &other, mode, &mut output);
                Ok(output)
            }
            (Source::Refine, Operation::Invert) => {
                let mut pixels = previous()?;
                pixels.iter_mut().for_each(|byte| *byte = 255 - *byte);
                Ok(pixels)
            }
            _ => Err(INVALID.into()),
        }
    }
}

#[derive(Serialize)]
struct Outline {
    size: usize,
    path: String,
}

#[derive(Serialize)]
struct Coverage {
    rect: [f64; 4],
    outline: Outline,
}

pub fn write_selection_reply(input: impl Read, mut output: impl Write) -> Result<()> {
    let config: Request = serde_json::from_reader(input)?;
    let size = config.size;
    if !(1..=DOCUMENT_SIZE).contains(&size) || config.frame[2] <= 0.0 || config.frame[3] <= 0.0 {
        return Err(INVALID.into());
    }
    let mut pixels = config.render()?;
    config.clip(&mut pixels);
    let [top, bottom, left, right] =
        filters::alpha_bounds_from_rows(pixels.chunks_exact(size), size, size, 1);
    if bottom == 0 {
        output.write_all(b"\0\0\0\x04null")?;
        return Ok(output.flush()?);
    }
    let mut path = Vec::new();
    selection_masks::write_outline(&pixels, size, top, left, &mut path)?;
    let meta = serde_json::to_vec(&Coverage {
        rect: [left, top, right, bottom].map(|edge| edge as f64 / size as f64),
        outline: Outline {
            size: selection_masks::PROXY,
            path: String::from_utf8(path)?,
        },
    })?;
    output.write_all(&(meta.len() as u32).to_be_bytes())?;
    output.write_all(&meta)?;
    let mut info = png::Info::with_size(size as u32, size as u32);
    info.color_type = png::ColorType::Grayscale;
    document_png::encode_scanlines(info, &mut output, |writer| writer.write_all(&pixels))?;
    Ok(output.flush()?)
}
