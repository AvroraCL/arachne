//! Load a single placed image's transparency without allocating the source
//! and the entire destination as working-color float RGBA frames.
use super::{embedded, prepare_layers, Document, Placement, Result};
use crate::document_png::strips::Source;
use crate::sampling::{affine_axis, affine_channel, arachne_plan_image_placement_v1};
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::Value;
use std::path::PathBuf;

/// Emit visible samples in monotone row order (decreasing for Y flips).
/// Return false when this layer needs the regular compositor instead.
pub(crate) fn single_image_alpha(
    document: &Value,
    assets: &IndexMap<String, PathBuf>,
    side: usize,
    [left, top, right, bottom]: [usize; 4],
    mut put: impl FnMut(usize, usize, f32),
) -> Result<bool> {
    let layers = embedded::layers(document)?;
    let [raw] = layers else { return Ok(false) };
    if raw["kind"] != "image"
        || !raw["embedded"].is_null()
        || !raw["warp"].is_null()
        || !raw["writeChannel"].is_null()
        || !raw["parentId"].is_null()
        || raw["clipped"] == true
        || raw["blend"] != "normal"
    {
        return Ok(false);
    }
    let space = Document::deserialize(document)?.color_space;
    let layer = &prepare_layers(layers, space)?[0];
    if !layer.active()
        || layer.opacity != 1.
        || layer.mask_enabled
        || layer.styles.is_some()
        || layer.blend_if.is_some()
    {
        return Ok(false);
    }
    let placement = Placement::deserialize(raw)?.values();
    let path = raw["asset"]
        .as_str()
        .and_then(|id| assets.get(id))
        .ok_or("图像素材缺失")?;
    // A zero span asks the PNG reader for forward-only storage. Even the
    // largest legal RGBA16 input needs at most 192 KiB for three rows.
    let Some(mut source) = Source::open(path, space, !raw["text"].is_null(), Some(0.), 192 * 1024)?
    else {
        return Ok(false);
    };
    let [w, h] = source.size;
    let mut matrix = [0.; 6];
    arachne_plan_image_placement_v1(
        &source.size,
        &[side; 2],
        side,
        &placement,
        &[0; 4],
        false,
        &mut matrix,
        &mut [0; 2],
    );
    let [sx, _, ox, _, sy, oy] = matrix;
    if !matrix.iter().all(|v| v.is_finite()) {
        return Ok(false);
    }
    if placement[3] != 0. {
        rotated(&mut source, matrix, side, [left, top, right, bottom], put)?;
        return Ok(true);
    }
    if sy == 0. || sx == 0. {
        return Ok(false);
    }
    // At integer placement centers interpolation is the source texel itself.
    // An uncropped board and a full-sized PNG are a frequent combination.
    if [sx, ox, sy, oy] == [1., 0., 1., 0.] && [w, h] == [side; 2] {
        let mut row = vec![0.; w];
        for y in top..bottom {
            source.alpha_row(y, &mut row)?;
            for (x, &alpha) in (left..right).zip(&row[left..right]) {
                put(x, y, alpha);
            }
        }
        source.finish()?;
        return Ok(true);
    }
    let xs: Vec<_> = (left..right)
        .filter_map(|x| {
            let u = sx * (x as f64 + 0.5) + ox;
            (0.0..w as f64).contains(&u).then(|| (x, affine_axis(u, w)))
        })
        .collect();
    let mut rows = [vec![0.; w], vec![0.; w]];
    let mut next = 0;
    for line in top..bottom {
        let y = if sy > 0. {
            line
        } else {
            bottom - 1 - (line - top)
        };
        let v = sy * (y as f64 + 0.5) + oy;
        if !(0.0..h as f64).contains(&v) {
            continue;
        }
        let (first, last, dy) = affine_axis(v, h);
        // Source rows are monotonic. Decode only the two needed, leaving
        // any skipped PNG scanlines to the reader's normal validation.
        for index in next.max(first)..=last {
            source.alpha_row(index, &mut rows[index % 2])?;
        }
        next = last + 1;
        let (a, b) = (&rows[first % 2], &rows[last % 2]);
        for &(x, (i, j, dx)) in &xs {
            put(x, y, affine_channel([a[i], a[j], b[i], b[j]], dx, dy));
        }
    }
    source.finish()?;
    Ok(true)
}

// Unlike an axis-aligned placement a rotated image is not monotone in Y.
// Scan the source once, then match the full compositor's coordinates, row
// bounds and interpolation exactly without materializing either RGBA frame.
fn rotated(
    source: &mut Source,
    matrix @ [a, b, c, d, e, f]: [f64; 6],
    side: usize,
    frame @ [left, top, right, bottom]: [usize; 4],
    mut put: impl FnMut(usize, usize, f32),
) -> Result<()> {
    use crate::sampling::{affine_multiply_add, affine_row_span, affine_window_footprint};
    let [width, height] = source.size;
    let footprint = affine_window_footprint(source.size, matrix, frame);
    let alpha = source.alpha_crop(footprint)?;
    for row in top..bottom {
        let y = row as f64 + 0.5;
        let u = |x: usize| affine_multiply_add(a, x as f64 + 0.5, b * y) + c;
        let v = |x: usize| affine_multiply_add(d, x as f64 + 0.5, e * y) + f;
        let horizontal = affine_row_span(side, 0.0..width as f64, u);
        let vertical = affine_row_span(side, 0.0..height as f64, v);
        let start = left.max(horizontal.start).max(vertical.start);
        let end = right.min(horizontal.end).min(vertical.end);
        for x in start..end {
            let (x0, x1, dx) = affine_axis(u(x), width);
            let (y0, y1, dy) = affine_axis(v(x), height);
            let taps = [alpha(x0, y0), alpha(x1, y0), alpha(x0, y1), alpha(x1, y1)];
            put(x, row, affine_channel(taps, dx, dy));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::color_pixels::unit_byte;
    use crate::document_raster::{render_document, OutputFrame};
    use png::{BitDepth, ColorType, Encoder};
    use serde_json::json;
    use std::collections::HashMap;
    use std::fs;

    #[test]
    fn streamed_layer_alpha_matches_the_full_compositor() -> Result<()> {
        let path = std::env::temp_dir().join(format!("arachne-alpha-{}.png", uuid::Uuid::new_v4()));
        let mut assets = IndexMap::new();
        assets.insert("a".to_string(), path.clone());
        let mut board = json!({
            "width":4096,"height":4096,"colorSpace":"srgb",
            "layers":[{"id":"i","kind":"image","visible":true,"opacity":1,"blend":"normal",
                "maskEnabled":false,"rotation":0,"x":0.5,"y":0.5,"scale":1,"stretch":[1,1],"asset":"a"}]
        });
        const SIDE: usize = 64;
        for format in [
            ColorType::Rgba,
            ColorType::GrayscaleAlpha,
            ColorType::Rgb,
            ColorType::Grayscale,
        ] {
            for depth in [BitDepth::Eight, BitDepth::Sixteen] {
                for (w, h, x, y, scale, stretch, angle) in [
                    (64, 64, 0.5, 0.5, 1., [1., 1.], 0.),
                    (128, 128, 0.5, 0.5, 1., [1., 1.], 0.),
                    (53, 71, 0.329, 0.63, 1.1, [-0.75, 1.42], 0.),
                    (73, 43, 0.87, 0.41, 0.42, [1.6, -1.3], 0.),
                    (77, 130, 0.4, 0.27, 0.52, [1., -1.5], 90.),
                    (98, 45, 0.75, 0.84, 1.4, [-1.3, 0.43], 32.8),
                    (129, 67, 0.2, 0.1, 0.93, [1., 1.], -180.),
                    (610, 32, 0.43, 0.7, 7.3, [1., 1.], -45.),
                ] {
                    let mut png = Encoder::new(fs::File::create(&path)?, w, h);
                    png.set_color(format);
                    png.set_depth(depth);
                    let length = (w * h) as usize
                        * format.samples()
                        * if depth == BitDepth::Sixteen { 2 } else { 1 };
                    let pixels = (0..length)
                        .map(|i| (i * 73 + i / 25) as u8)
                        .collect::<Vec<_>>();
                    png.write_header()?.write_image_data(&pixels)?;
                    let raw = &mut board["layers"][0];
                    raw["x"] = json!(x);
                    raw["y"] = json!(y);
                    raw["scale"] = json!(scale);
                    raw["stretch"] = json!(stretch);
                    raw["rotation"] = json!(angle);
                    let mut got = vec![0; SIDE * SIDE];
                    assert!(single_image_alpha(
                        &board,
                        &assets,
                        SIDE,
                        [2, 3, 61, 60],
                        |x, y, value| got[y * SIDE + x] = unit_byte(value)
                    )?);
                    let docs = HashMap::from([("board".to_string(), board.clone())]);
                    render_document(
                        "board",
                        &docs,
                        &assets,
                        OutputFrame::Grid(SIDE),
                        |source, side, _, _| {
                            for y in 0..side {
                                for x in 0..side {
                                    let expected = if (2..61).contains(&x) && (3..60).contains(&y) {
                                        unit_byte(source[(side - 1 - y) * side + x][3])
                                    } else {
                                        0
                                    };
                                    assert_eq!(
                                        got[y * side + x],
                                        expected,
                                        "{w}×{h} at {x},{y} {format:?} {depth:?}"
                                    );
                                }
                            }
                            Ok(())
                        },
                    )?;
                }
            }
        }
        for (key, value) in [
            ("maskEnabled", json!(true)),
            ("opacity", json!(0.8)),
            ("warp", json!({})),
            ("clipped", json!(true)),
            ("parentId", json!("g")),
            (
                "styles",
                json!({"shadow":{"enabled":true,"color":"#123456","opacity":30,"x":1,"y":2,"blur":2}}),
            ),
        ] {
            let mut styled = board.clone();
            styled["layers"][0][key] = value;
            assert!(
                !single_image_alpha(
                    &styled,
                    &assets,
                    SIDE,
                    [0, 0, SIDE, SIDE],
                    |_, _, _| unreachable!()
                )?,
                "{key}"
            );
        }
        // Rows below the document frame still have to pass the PNG checks.
        let bytes = fs::read(&path)?;
        fs::write(&path, &bytes[..bytes.len() - 16])?;
        assert!(single_image_alpha(&board, &assets, SIDE, [1, 1, 2, 2], |_, _, _| {}).is_err());
        fs::remove_file(path)?;
        Ok(())
    }
}
