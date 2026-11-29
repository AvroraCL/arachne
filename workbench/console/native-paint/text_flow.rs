use std::collections::{BTreeSet, HashMap};
// Unicode 15.0 matches the Python 3.12 release used by existing desktop projects.
use unicode_general_category::{get_general_category, GeneralCategory};

fn space(char: char) -> bool {
    char.is_whitespace() || matches!(char, '\u{1c}'..='\u{1f}')
}

fn clusters(text: &str) -> impl Iterator<Item = (usize, &str)> {
    let mut chars = text.char_indices().peekable();
    std::iter::from_fn(move || {
        let (start, _) = chars.next()?;
        while chars
            .next_if(|(_, char)| {
                matches!(
                    get_general_category(*char),
                    GeneralCategory::NonspacingMark
                        | GeneralCategory::SpacingMark
                        | GeneralCategory::EnclosingMark
                )
            })
            .is_some()
        {}
        let end = chars.peek().map_or(text.len(), |&(offset, _)| offset);
        Some((start, &text[start..end]))
    })
}

fn token_len(text: &str) -> usize {
    let first = text.chars().next().unwrap();
    if space(first) {
        return text.find(|char| !space(char)).unwrap_or(text.len());
    }
    if !first.is_ascii_alphanumeric() {
        return first.len_utf8();
    }
    let mut end = 0;
    loop {
        end += text.as_bytes()[end..]
            .iter()
            .take_while(|byte| byte.is_ascii_alphanumeric())
            .count();
        let Some(separator @ ('-' | '\'' | '’')) = text[end..].chars().next() else {
            return end;
        };
        let next = end + separator.len_utf8();
        if !text
            .as_bytes()
            .get(next)
            .is_some_and(u8::is_ascii_alphanumeric)
        {
            return end;
        }
        end = next;
    }
}

#[repr(C)]
pub struct TextStyle {
    width: usize,
    height: usize,
    ascent: usize,
    descent: usize,
    leading: usize,
    tracking: i32,
    private_font: bool,
    align: f64,
}

#[repr(C)]
pub struct TextLayout {
    width: usize,
    height: usize,
    missing: [u32; 12],
}

type Measure = extern "C" fn(start: usize, len: usize, font: u8) -> f64;

#[repr(C)]
pub struct TextRun {
    start: usize,
    len: usize,
    x: f64,
    y: usize,
    font: u8,
}

type Emit = extern "C" fn(runs: *const TextRun, len: usize) -> bool;

struct Flow<'a> {
    text: &'a str,
    fallback_coverage: Option<&'a [u32]>,
    tracking: f64,
    measure: Measure,
    advances: HashMap<(&'a str, u8), f64>,
}

impl<'a> Flow<'a> {
    fn font(&self, char: char) -> u8 {
        u8::from(
            self.fallback_coverage
                .is_some_and(|coverage| coverage.binary_search(&(char as u32)).is_err()),
        )
    }

    fn single_font(&self, line: &str) -> Option<u8> {
        if self.tracking != 0.0 {
            return None;
        }
        let mut chars = line.chars();
        let font = self.font(chars.next()?);
        (self.fallback_coverage.is_none() || chars.all(|char| self.font(char) == font))
            .then_some(font)
    }

    fn offset(&self, part: &str) -> usize {
        part.as_ptr() as usize - self.text.as_ptr() as usize
    }

    fn advance(&mut self, part: &'a str, font: u8) -> Option<f64> {
        let offset = self.offset(part);
        let raw = *self
            .advances
            .entry((part, font))
            .or_insert_with(|| (self.measure)(offset, part.len(), font));
        raw.is_finite().then_some(raw)
    }

    fn measure(&mut self, line: &'a str) -> Option<f64> {
        if let Some(font) = self.single_font(line) {
            return self.advance(line, font);
        }
        let mut width = 0.0;
        for (offset, part) in clusters(line) {
            let advance = self.advance(part, self.font(part.chars().next().unwrap()))?;
            width += if offset + part.len() == line.len() {
                advance
            } else {
                (advance + self.tracking).max(1.0)
            };
        }
        Some(width)
    }

    fn wrap(&mut self, width: usize) -> Option<Vec<&'a str>> {
        let mut lines = Vec::new();
        for paragraph in self.text.split('\n') {
            if width == 0 || self.measure(paragraph)? <= width as f64 {
                lines.push(paragraph);
                continue;
            }
            let mut line_start = 0;
            let mut token_start = 0;
            while token_start < paragraph.len() {
                let token_end = token_start + token_len(&paragraph[token_start..]);
                if self.measure(&paragraph[line_start..token_end])? > width as f64 {
                    let previous = &paragraph[line_start..token_start];
                    if !previous.trim_matches(space).is_empty() {
                        lines.push(previous.trim_end_matches(space));
                    }
                    line_start = token_start;
                    let token = &paragraph[token_start..token_end];
                    if token.trim_matches(space).is_empty() {
                        line_start = token_end;
                    } else {
                        for (offset, part) in clusters(token) {
                            let start = token_start + offset;
                            let end = start + part.len();
                            if line_start < start
                                && self.measure(&paragraph[line_start..end])? > width as f64
                            {
                                lines.push(&paragraph[line_start..start]);
                                line_start = start;
                            }
                        }
                    }
                }
                token_start = token_end;
            }
            lines.push(paragraph[line_start..].trim_end_matches(space));
        }
        Some(lines)
    }

    fn place(&mut self, style: &TextStyle) -> Option<(usize, usize, Vec<TextRun>)> {
        let lines = self.wrap(style.width)?;
        let widths = lines
            .iter()
            .map(|line| self.measure(line))
            .collect::<Option<Vec<_>>>()?;
        let width = if style.width == 0 {
            widths.iter().copied().fold(0.0, f64::max).ceil() as usize
        } else {
            style.width
        };
        let height = if style.height == 0 {
            style.ascent + style.descent + style.leading * (lines.len() - 1)
        } else {
            style.height
        };
        let mut runs = Vec::new();
        for (index, (line, length)) in lines.into_iter().zip(widths).enumerate() {
            let mut x = (width as f64 - length).max(0.0) * style.align;
            let y = style.ascent + index * style.leading;
            if let Some(font) = self.single_font(line) {
                runs.push(TextRun {
                    start: self.offset(line),
                    len: line.len(),
                    x,
                    y,
                    font,
                });
                continue;
            }
            for (offset, part) in clusters(line) {
                let font = self.font(part.chars().next().unwrap());
                runs.push(TextRun {
                    start: self.offset(line) + offset,
                    len: part.len(),
                    x,
                    y,
                    font,
                });
                x += (self.advance(part, font)? + self.tracking).max(1.0);
            }
        }
        Some((width, height, runs))
    }
}

/// The buffers stay valid until both callbacks have returned. Coverage is sorted by code point.
/// The font index is 0 for the selected font and 1 for the built-in fallback.
#[no_mangle]
pub unsafe extern "C" fn arachne_text_flow_v1(
    text: *const u8,
    len: usize,
    coverage: *const u32,
    num_codes: usize,
    style: &TextStyle,
    measure: Measure,
    emit: Emit,
    output: &mut TextLayout,
) -> u8 {
    let Ok(text) = std::str::from_utf8(std::slice::from_raw_parts(text, len)) else {
        return 1;
    };
    let coverage = (!coverage.is_null()).then(|| std::slice::from_raw_parts(coverage, num_codes));
    if style.private_font {
        let Some(coverage) = coverage else { return 1 };
        let missing: BTreeSet<_> = text
            .chars()
            .filter(|&char| {
                char != '\n'
                    && !matches!(char, '\u{fe00}'..='\u{fe0f}')
                    && get_general_category(char) != GeneralCategory::Format
                    && coverage.binary_search(&(char as u32)).is_err()
            })
            .collect();
        if !missing.is_empty() {
            for (slot, char) in output.missing.iter_mut().zip(missing) {
                *slot = char as u32;
            }
            return 2;
        }
    }
    let mut flow = Flow {
        text,
        fallback_coverage: if style.private_font { None } else { coverage },
        tracking: f64::from(style.tracking),
        measure,
        advances: HashMap::new(),
    };
    let Some((width, height, runs)) = flow.place(style) else {
        return 1;
    };
    if !emit(runs.as_ptr(), runs.len()) {
        return 1;
    }
    output.width = width;
    output.height = height;
    0
}
