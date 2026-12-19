//! Offline, bounded template matching for printed serials. Shape only:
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

pub(super) type Shape = [u16; 21];
pub(super) fn normalize(w: usize, h: usize, pixel: impl Fn(usize, usize) -> bool) -> Shape {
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

fn font_shapes(data: &[u8], axes: &[f64]) -> Option<Vec<Shape>> {
    let lib = freetype::Library::init().ok()?;
    let font = GlyphFont::new(&lib, data.to_vec(), 64, axes).ok()?;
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
            if let Some(shapes) = font_shapes(bytes, &[]) {
                fonts.push(shapes);
            }
        }
        // Only comparison grids are needed at runtime, not full font files.
        let grids = include_bytes!("type-samples.bin");
        for alphabet in grids.chunks_exact(ALPHABET.len() * 42) {
            fonts.push(
                alphabet
                    .chunks_exact(42)
                    .map(|glyph| {
                        std::array::from_fn(|y| {
                            u16::from_le_bytes([glyph[2 * y], glyph[2 * y + 1]])
                        })
                    })
                    .collect(),
            );
        }
        fonts
    })
}

// Match a whole serial to a single font. Picking a different face per
// character too easily promotes geometric noise to text.
fn classify(shape: Shape, alphabet: &[Shape]) -> Option<(char, u32)> {
    let ink: u32 = shape.iter().map(|a| a.count_ones()).sum();
    if !(20..=292).contains(&ink) {
        return None;
    }
    let mut best = (0, '?');
    let mut runner_up = (0, '?');
    for (&letter, mask) in ALPHABET.iter().zip(alphabet) {
        let mut common = 0;
        let mut total = ink;
        for (&a, &b) in shape.iter().zip(mask) {
            common += (a & b).count_ones();
            total += b.count_ones();
        }
        let candidate = (200 * common / total, letter as char);
        if candidate.0 > best.0 {
            runner_up = best;
            best = candidate;
        } else if candidate.0 > runner_up.0 {
            runner_up = candidate;
        }
    }
    if best.0 < 80 {
        return None;
    }
    if matches!((best.1, runner_up.1), ('0', 'O') | ('O', '0')) && best.0 < runner_up.0 + 12 {
        return Some(('?', best.0));
    }
    if best.0 < runner_up.0 + 4 {
        if matches!((best.1, runner_up.1), ('5', 'S') | ('S', '5')) {
            return Some(('~', best.0));
        }
        return None;
    }
    Some((best.1, best.0))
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
    let mut shapes = Vec::new();
    for (i, glyph) in letters.iter().enumerate() {
        let [l, t, r, b] = glyph.rect;
        if r - l < 5 || b - t < 7 {
            return None;
        }
        if i > 0 && separator(frame, &letters[i - 1], glyph)? {
            shapes.push(None);
        }
        shapes.push(Some(normalize(r - l, b - t, |x, y| {
            delta(frame.color((t + y) * frame.n + l + x), glyph.ink) <= 60
        })));
    }
    recognize(&shapes)
}

pub(super) fn recognize(shapes: &[Option<Shape>]) -> Option<(String, u32)> {
    match_fonts(shapes, templates())
}

fn match_fonts(shapes: &[Option<Shape>], fonts: &[Vec<Shape>]) -> Option<(String, u32)> {
    let (raw, score) = fonts
        .iter()
        .filter_map(|alphabet| {
            let mut result = String::new();
            let mut score = 100;
            for s in shapes {
                let Some(shape) = s else {
                    result.push('-');
                    continue;
                };
                let (ch, similarity) = classify(*shape, alphabet)?;
                result.push(ch);
                score = score.min(similarity);
            }
            Some((result, score))
        })
        .max_by_key(|r| r.1)?;
    resolve(&raw).map(|s| (s, score))
}

// A clipped baseline affects every glyph in the same way. Trim the reference
// alphabet together, keeping the original aspect-independent normalization.
fn cut_templates() -> &'static [Vec<Shape>] {
    static CUT: OnceLock<Vec<Vec<Shape>>> = OnceLock::new();
    CUT.get_or_init(|| {
        let mut out = Vec::new();
        for (top, bottom) in [(0, 2), (0, 3), (2, 0), (3, 0)] {
            for family in templates() {
                out.push(
                    family
                        .iter()
                        .map(|mask| {
                            let rows = &mask[top..21 - bottom];
                            let bits = rows.iter().fold(0u16, |acc, r| acc | r);
                            let x = bits.trailing_zeros() as usize;
                            if bits == 0 {
                                return [0; 21];
                            }
                            normalize(
                                16 - bits.leading_zeros() as usize - x,
                                rows.len(),
                                |i, j| rows[j] & (1 << (i + x)) != 0,
                            )
                        })
                        .collect(),
                );
            }
        }
        out
    })
}

pub(super) fn recover(shapes: &[Option<Shape>]) -> Option<(String, u32)> {
    if shapes.iter().flatten().count() < 3 || shapes.len() > 12 {
        return None;
    }
    if let Some(read) = match_fonts(shapes, cut_templates()).filter(|v| v.1 >= 82) {
        return Some(read);
    }
    // Never complete a missing character from a dictionary. Require at
    // least two legible neighbours in the same style, with only one gap.
    let matches = templates()
        .iter()
        .filter_map(|font| {
            let mut raw = String::new();
            let mut score = 100;
            for part in shapes {
                let Some(shape) = part else {
                    raw.push('-');
                    continue;
                };
                if let Some((ch, s)) = classify(*shape, font) {
                    score = score.min(s);
                    raw.push(ch);
                } else if !raw.contains('□') {
                    raw.push('□');
                } else {
                    return None;
                }
            }
            if !raw.contains('□') {
                return None;
            }
            resolve(&raw).map(|s| (s, score))
        })
        .collect::<Vec<_>>();
    let best = matches.iter().max_by_key(|v| v.1)?;
    // A weak partial needs agreement across several reference faces.
    let votes = matches.iter().filter(|m| m.0 == best.0).count();
    (best.1 >= 85 || (votes >= 3 && votes * 2 > matches.len())).then(|| best.clone())
}

fn resolve(result: &str) -> Option<String> {
    if result.chars().all(|ch| matches!(ch, 'I' | '-')) {
        return None;
    }
    if result.chars().all(|c| matches!(c, '0' | 'O' | '?' | '-')) && result.contains('O') {
        return None;
    }
    // Resolve a round glyph only where neighbouring symbols provide context.
    // In particular, preserve leading zeros without parsing a number.
    let mut content = String::new();
    for (i, c) in result.char_indices() {
        if c != '?' && c != '~' {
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
        content.push(match (c, digits) {
            ('~', true) => '5',
            ('~', false) => 'S',
            (_, true) => '0',
            _ => 'O',
        });
    }
    Some(content)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::proof_views::inspection::{labels::find, PACK};
    use serde_json::Value;

    // Offline regeneration only. FONTS points to the families and styles
    // distributed by LibreOffice (Liberation, Noto, Caladea and Carlito).
    #[test]
    #[ignore = "regenerates the bundled recognition grids"]
    fn regenerate_type_samples() {
        let root = std::path::PathBuf::from(std::env::var_os("FONTS").unwrap());
        let mut bytes = Vec::new();
        let mut append = |font: &[u8], axes: &[f64]| {
            for grid in font_shapes(font, axes).unwrap() {
                for row in grid {
                    bytes.extend(row.to_le_bytes());
                }
            }
        };
        for family in [
            "LiberationSans",
            "LiberationSerif",
            "LiberationMono",
            "NotoSerif",
        ] {
            for style in ["Regular", "Bold"] {
                append(
                    &std::fs::read(root.join(format!("{family}-{style}.ttf"))).unwrap(),
                    &[],
                );
            }
        }
        for weight in [400., 700.] {
            append(
                include_bytes!("../../../../public/SourceHanSansSC-VF.ttf"),
                &[weight],
            );
        }
        for family in [
            "LiberationSansNarrow",
            "Caladea",
            "Carlito",
            "NotoSans",
            "LiberationSans",
            "LiberationSerif",
            "LiberationMono",
            "NotoSerif",
        ] {
            for style in ["Regular", "Bold", "Italic", "BoldItalic"] {
                if [
                    "LiberationSans",
                    "LiberationSerif",
                    "LiberationMono",
                    "NotoSerif",
                ]
                .contains(&family)
                    && !style.ends_with("Italic")
                {
                    continue;
                }
                append(
                    &std::fs::read(root.join(format!("{family}-{style}.ttf"))).unwrap(),
                    &[],
                );
            }
        }
        std::fs::write("proof_views/inspection/labels/type-samples.bin", bytes).unwrap();
    }
    fn raster(data: &[u8], text: &str, light: bool, angle: f64) -> Vec<Value> {
        let lib = freetype::Library::init().unwrap();
        let font = GlyphFont::new(&lib, data.to_vec(), 49, &[]).unwrap();
        let run = font.layout(text).unwrap();
        let image = font.bitmap(&lib, &run, false, 0, [0., 0.]).unwrap();
        let mut f = Frame {
            stride: PACK,
            n: 256,
            bytes: vec![if light { 0 } else { 255 }; 256 * 256 * PACK],
        };
        let (s, c) = angle.to_radians().sin_cos();
        let [w, h] = image.size;
        for y in 0..f.n {
            for x in 0..f.n {
                let dx = x as f64 + 0.5 - f.n as f64 / 2.;
                let dy = y as f64 + 0.5 - f.n as f64 / 2.;
                let u = (dx * c + dy * s + w as f64 * 0.5).floor() as isize;
                let v = (dy * c - dx * s + h as f64 * 0.5).floor() as isize;
                if (0..w as isize).contains(&u) && (0..h as isize).contains(&v) {
                    let val = image.pixels[v as usize * w + u as usize];
                    let offset = (y * f.n + x) * PACK;
                    f.bytes[offset..offset + 3].fill(if light { val } else { 255 - val });
                }
            }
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
            let labels = raster(bytes, text, light, 0.);
            assert_eq!(labels.len(), 1, "{labels:?}");
            assert_eq!(labels[0]["content"], text, "{labels:?}");
            assert_eq!(labels[0]["review"], true);
        }
    }

    #[test]
    fn read_rotated_serials_from_ink_only() {
        let bytes = include_bytes!("../../../../public/fonts/ibm-plex-mono/IBMPlexMono-Bold.ttf");
        for angle in [30, 90, 180, 270, 325] {
            let labels = raster(bytes, "T-12", true, angle as f64);
            assert_eq!(labels.len(), 1, "{angle} {labels:?}");
            assert_eq!(labels[0]["content"], "T-12", "{angle} {labels:?}");
            assert!(labels[0]["rotation"].as_u64().unwrap().abs_diff(angle) <= 3);
        }
    }

    #[test]
    fn serif_and_sans_grids_keep_the_leading_zero() {
        assert_eq!(templates().len(), 37);
        for family in &templates()[3..] {
            let example = [Some(family[0]), Some(family[7]), Some(family[3])];
            assert_eq!(recognize(&example).unwrap().0, "073");
        }
    }

    #[test]
    fn connected_ink_and_top_crop_survive_region_detection() {
        for (text, crop, bridge) in [("RF", 0, true), ("H37", 3, false)] {
            let mut f = Frame {
                n: 384,
                stride: 3,
                bytes: vec![0; 384 * 384 * 3],
            };
            for (k, ch) in text.bytes().enumerate() {
                let idx = ALPHABET.iter().position(|&c| c == ch).unwrap();
                let mask = templates()[4][idx];
                for (y, row) in mask.iter().enumerate().skip(crop) {
                    for x in 0..15 {
                        if row & (1 << x) == 0 {
                            continue;
                        }
                        for i in 0..3 {
                            for j in 0..3 {
                                let p = (y * 3 + 12 + j) * 384 + 10 + k * 53 + x * 3 + i;
                                f.bytes[p * 3..p * 3 + 3].fill(255);
                            }
                        }
                    }
                }
            }
            if bridge {
                for x in 12..68 {
                    f.bytes[(42 * 384 + x) * 3..(42 * 384 + x + 1) * 3].fill(255);
                }
            }
            let hits = find(&Value::Null, &Value::Null, Some(&f));
            assert_eq!(hits.len(), 1, "{text} {hits:?}");
            assert_eq!(hits[0].1["content"], text, "{hits:?}");
        }
    }

    #[test]
    fn partial_readings_require_context_and_keep_missing_glyphs() {
        let mask = &templates()[0];
        let missing = Some([0; 21]);
        assert_eq!(
            recover(&[missing, None, Some(mask[0]), Some(mask[5])])
                .unwrap()
                .0,
            "□-05"
        );
        assert!(recover(&[missing, None, Some(mask[1]), missing]).is_none());
        assert!(resolve("II").is_none());
    }

    #[test]
    fn reject_unknown_ink_and_repeated_shapes_without_context() {
        assert!(recognize(&[Some([0; 21])]).is_none());
        assert!(recognize(&[Some([0x7fff; 21])]).is_none());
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
