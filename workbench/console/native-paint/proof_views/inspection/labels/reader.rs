//! Offline, bounded template matching for horizontal serials. Shape only:
//! the reader has no access to project, layer, object or material names.
use super::{delta, Frame, Glyph};
use crate::text_glyphs::GlyphFont;
use std::sync::OnceLock;

const ALPHABET: &[u8] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
// A 5x7 industrial stencil alphabet. Round zero and O share the same outline.
const STENCIL: [[u8; 7]; 36] = [
    [14, 17, 17, 17, 17, 17, 14],
    [4, 12, 28, 4, 4, 4, 31],
    [30, 1, 1, 14, 16, 16, 31],
    [30, 1, 1, 14, 1, 1, 30],
    [2, 6, 10, 18, 31, 2, 2],
    [31, 16, 16, 30, 1, 1, 30],
    [14, 16, 16, 30, 17, 17, 14],
    [31, 1, 2, 4, 8, 8, 8],
    [14, 17, 17, 14, 17, 17, 14],
    [14, 17, 17, 15, 1, 1, 14],
    [14, 17, 17, 31, 17, 17, 17],
    [30, 17, 17, 30, 17, 17, 30],
    [15, 16, 16, 16, 16, 16, 15],
    [30, 17, 17, 17, 17, 17, 30],
    [31, 16, 16, 30, 16, 16, 31],
    [31, 16, 16, 30, 16, 16, 16],
    [15, 16, 16, 23, 17, 17, 15],
    [17, 17, 17, 31, 17, 17, 17],
    [31, 4, 4, 4, 4, 4, 31],
    [7, 2, 2, 2, 2, 18, 12],
    [17, 18, 20, 24, 20, 18, 17],
    [16, 16, 16, 16, 16, 16, 31],
    [17, 27, 31, 21, 17, 17, 17],
    [17, 25, 25, 21, 19, 19, 17],
    [14, 17, 17, 17, 17, 17, 14],
    [30, 17, 17, 30, 16, 16, 16],
    [14, 17, 17, 17, 21, 18, 13],
    [30, 17, 17, 30, 20, 18, 17],
    [15, 16, 16, 14, 1, 1, 30],
    [31, 4, 4, 4, 4, 4, 4],
    [17, 17, 17, 17, 17, 17, 14],
    [17, 17, 17, 17, 17, 10, 4],
    [17, 17, 17, 21, 21, 21, 10],
    [17, 17, 10, 4, 10, 17, 17],
    [17, 17, 10, 4, 4, 4, 4],
    [31, 1, 2, 4, 8, 16, 31],
];

type Shape = [u16; 21];
fn normalize(w: usize, h: usize, pixel: impl Fn(usize, usize) -> bool) -> Shape {
    let mut rows = [0; 21];
    for (y, row) in rows.iter_mut().enumerate() {
        for x in 0..15 {
            if pixel((2 * x + 1) * w / 30, (2 * y + 1) * h / 42) {
                *row |= 1 << x;
            }
        }
    }
    rows
}

fn font_shapes(data: &[u8]) -> Option<Vec<Shape>> {
    let lib = freetype::Library::init().ok()?;
    let font = GlyphFont::new(&lib, data.to_vec(), 64, &[]).ok()?;
    ALPHABET
        .iter()
        .map(|&letter| {
            let run = font.layout(&(letter as char).to_string()).ok()?;
            let image = font.bitmap(&lib, &run, false, 0, [0., 0.]).ok()?;
            let [w, h] = image.size;
            let mut bounds = [w, h, 0, 0];
            for (i, &v) in image.pixels.iter().enumerate() {
                if v >= 128 {
                    bounds[0] = bounds[0].min(i % w);
                    bounds[1] = bounds[1].min(i / w);
                    bounds[2] = bounds[2].max(i % w + 1);
                    bounds[3] = bounds[3].max(i / w + 1);
                }
            }
            let [l, t, r, b] = bounds;
            (l < r && t < b).then(|| {
                normalize(r - l, b - t, |x, y| {
                    image.pixels[(t + y) * w + l + x] >= 128
                })
            })
        })
        .collect()
}

fn templates() -> &'static [Vec<Shape>] {
    static FONTS: OnceLock<Vec<Vec<Shape>>> = OnceLock::new();
    FONTS.get_or_init(|| {
        let mut fonts = vec![STENCIL
            .iter()
            .map(|rows| normalize(5, 7, |x, y| rows[y] & (16 >> x) != 0))
            .collect()];
        for bytes in [
            &include_bytes!("../../../../public/fonts/ibm-plex-mono/IBMPlexMono-Regular.ttf")[..],
            &include_bytes!("../../../../public/fonts/ibm-plex-mono/IBMPlexMono-Bold.ttf")[..],
        ] {
            if let Some(shapes) = font_shapes(bytes) {
                fonts.push(shapes);
            }
        }
        fonts
    })
}

fn classify(shape: Shape) -> Option<(char, u32)> {
    let mut best = (0, '?');
    let mut runner_up = 0;
    for (i, &letter) in ALPHABET.iter().enumerate() {
        let mut score = 0;
        let mut code = letter as char;
        for (family, alphabet) in templates().iter().enumerate() {
            if family == 0 && letter == b'O' {
                continue;
            }
            let mut common = 0;
            let mut ink = 0;
            for (&a, &b) in shape.iter().zip(&alphabet[i]) {
                common += (a & b).count_ones();
                ink += a.count_ones() + b.count_ones();
            }
            let similarity = 200 * common / ink;
            if similarity > score {
                score = similarity;
                code = if family == 0 && letter == b'0' {
                    '?'
                } else {
                    letter as char
                };
            }
        }
        if score > best.0 {
            runner_up = best.0;
            best = (score, code);
        } else {
            runner_up = runner_up.max(score);
        }
    }
    (best.0 >= 81 && best.0 >= runner_up + 4).then_some((best.1, best.0))
}

// The component filter excludes solid bars. Only accept a separator when
// there is a horizontal stroke in the actual gap, near the centre line.
fn separator(frame: &Frame, a: &Glyph, b: &Glyph) -> Option<bool> {
    let [l, t, r, end] = a.rect;
    let h = end - t;
    let gap = b.rect[0].saturating_sub(r);
    if gap < (r - l).min(b.rect[2] - b.rect[0]) / 2 || gap < 3 {
        return Some(false);
    }
    let mut width = 0;
    let mut height = 0;
    for y in t..end {
        let count = (r..b.rect[0])
            .filter(|&x| delta(frame.color(y * frame.n + x), a.ink) <= 60)
            .count();
        if count > gap / 3 {
            if (y - t).abs_diff(h / 2) > h / 4 {
                return None;
            }
            height += 1;
            width = width.max(count);
        }
    }
    if height == 0 {
        return Some(false);
    }
    (width * 5 >= gap * 2 && height * 3 <= h && height * 16 >= h).then_some(true)
}

pub(super) fn read(frame: &Frame, letters: &[Glyph]) -> Option<(String, u32)> {
    if !(2..=48).contains(&letters.len()) {
        return None;
    }
    let mut result = String::new();
    let mut score = 100;
    for (i, glyph) in letters.iter().enumerate() {
        let [l, t, r, b] = glyph.rect;
        if r - l < 5 || b - t < 7 {
            return None;
        }
        if i > 0 && separator(frame, &letters[i - 1], glyph)? {
            result.push('-');
        }
        let shape = normalize(r - l, b - t, |x, y| {
            delta(frame.color((t + y) * frame.n + l + x), glyph.ink) <= 60
        });
        let (ch, similarity) = classify(shape)?;
        result.push(ch);
        score = score.min(similarity);
    }
    // Resolve a round glyph only where neighbouring symbols provide context.
    // In particular, preserve leading zeros without parsing a number.
    let mut content = String::new();
    for (i, c) in result.char_indices() {
        if c != '?' {
            content.push(c);
            continue;
        }
        let left = result[..i].trim_end_matches('?').chars().next_back();
        let right = result[i + 1..].trim_start_matches('?').chars().next();
        let adjacent = [left, right];
        let digits = adjacent.iter().flatten().any(char::is_ascii_digit);
        let letters = adjacent.iter().flatten().any(char::is_ascii_alphabetic);
        if !digits && !letters {
            return None;
        }
        content.push(if digits { '0' } else { 'O' });
    }
    Some((content, score))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::proof_views::inspection::{labels::find, PACK};
    use serde_json::Value;

    fn raster(data: &[u8], text: &str, light: bool) -> Vec<Value> {
        let lib = freetype::Library::init().unwrap();
        let font = GlyphFont::new(&lib, data.to_vec(), 49, &[]).unwrap();
        let run = font.layout(text).unwrap();
        let image = font.bitmap(&lib, &run, false, 0, [0., 0.]).unwrap();
        let mut f = Frame {
            stride: PACK,
            n: 256,
            bytes: vec![if light { 0 } else { 255 }; 256 * 256 * PACK],
        };
        for (i, &v) in image.pixels.iter().enumerate() {
            let offset = ((20 + i / image.size[0]) * f.n + 10 + i % image.size[0]) * PACK;
            f.bytes[offset..offset + 3].fill(if light { v } else { 255 - v });
        }
        find(&Value::Null, &Value::Null, Some(&f))
            .into_iter()
            .map(|(_, v)| v)
            .collect()
    }

    #[test]
    fn printed_serials_use_only_the_pixels() {
        for (bytes, text, light) in [
            (
                &include_bytes!("../../../../public/fonts/ibm-plex-mono/IBMPlexMono-Bold.ttf")[..],
                "T-12",
                false,
            ),
            (
                &include_bytes!("../../../../public/fonts/ibm-plex-mono/IBMPlexMono-Regular.ttf")[..],
                "073",
                true,
            ),
        ] {
            let labels = raster(bytes, text, light);
            assert_eq!(labels.len(), 1, "{labels:?}");
            assert_eq!(labels[0]["content"], text, "{labels:?}");
            assert_eq!(labels[0]["review"], true);
        }
    }

    #[test]
    fn reject_unknown_ink_and_repeated_shapes_without_context() {
        assert!(classify([0; 21]).is_none());
        assert!(classify([0x7fff; 21]).is_none());
        let mut f = Frame {
            stride: PACK,
            n: 64,
            bytes: vec![0; 64 * 64 * PACK],
        };
        for dx in [5, 30] {
            for (y, &row) in STENCIL[0].iter().enumerate() {
                for x in 0..5 {
                    if row & (16 >> x) != 0 {
                        for j in 0..3 {
                            for i in 0..3 {
                                f.bytes[((y * 3 + j + 4) * 64 + dx + x * 3 + i) * PACK] = 255;
                            }
                        }
                    }
                }
            }
        }
        let labels = find(&Value::Null, &Value::Null, Some(&f));
        assert_eq!(labels.len(), 1);
        assert!(labels[0].1.get("content").is_none());
    }
}
