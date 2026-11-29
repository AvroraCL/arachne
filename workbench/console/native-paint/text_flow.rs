use crate::text_glyphs::GlyphResult;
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

pub(crate) struct TextStyle {
    pub(crate) width: usize,
    pub(crate) height: usize,
    pub(crate) ascent: usize,
    pub(crate) descent: usize,
    pub(crate) leading: usize,
    pub(crate) tracking: i32,
    pub(crate) align: f64,
}

#[derive(Debug, PartialEq)]
pub(crate) struct TextRun<'a> {
    pub(crate) text: &'a str,
    pub(crate) x: f64,
    pub(crate) y: usize,
    pub(crate) font: u8,
}

struct Flow<'a, M> {
    text: &'a str,
    fallback_coverage: Option<&'a [u32]>,
    tracking: f64,
    measure: M,
    advances: HashMap<(&'a str, u8), f64>,
}

impl<'a, M: FnMut(&'a str, u8) -> GlyphResult<f64>> Flow<'a, M> {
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

    fn advance(&mut self, part: &'a str, font: u8) -> GlyphResult<f64> {
        use std::collections::hash_map::Entry;
        match self.advances.entry((part, font)) {
            Entry::Occupied(entry) => Ok(*entry.get()),
            Entry::Vacant(entry) => Ok(*entry.insert((self.measure)(part, font)?)),
        }
    }

    fn measure(&mut self, line: &'a str) -> GlyphResult<f64> {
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
        Ok(width)
    }

    fn wrap(&mut self, width: usize) -> GlyphResult<Vec<&'a str>> {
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
        Ok(lines)
    }

    fn place(&mut self, style: &TextStyle) -> GlyphResult<(usize, usize, Vec<TextRun<'a>>)> {
        let lines = self.wrap(style.width)?;
        let widths = lines
            .iter()
            .map(|line| self.measure(line))
            .collect::<GlyphResult<Vec<_>>>()?;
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
                    text: line,
                    x,
                    y,
                    font,
                });
                continue;
            }
            for (_, part) in clusters(line) {
                let font = self.font(part.chars().next().unwrap());
                runs.push(TextRun {
                    text: part,
                    x,
                    y,
                    font,
                });
                x += (self.advance(part, font)? + self.tracking).max(1.0);
            }
        }
        Ok((width, height, runs))
    }
}

pub(crate) fn missing_glyphs(text: &str, coverage: &[u32]) -> BTreeSet<char> {
    text.chars()
        .filter(|&ch| {
            ch != '\n'
                && !matches!(ch, '\u{fe00}'..='\u{fe0f}')
                && get_general_category(ch) != GeneralCategory::Format
                && coverage.binary_search(&(ch as u32)).is_err()
        })
        .collect()
}

pub(crate) fn place<'a>(
    text: &'a str,
    coverage: Option<&'a [u32]>,
    style: &TextStyle,
    measure: impl FnMut(&'a str, u8) -> GlyphResult<f64>,
) -> GlyphResult<(usize, usize, Vec<TextRun<'a>>)> {
    Flow {
        text,
        fallback_coverage: coverage,
        tracking: f64::from(style.tracking),
        measure,
        advances: HashMap::new(),
    }
    .place(style)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wraps_fonts_and_keeps_combining_marks_and_empty_lines() {
        let text = "AV-12\u{3000}字A\u{301}\n\nAV";
        let mut coverage: Vec<_> = "AV-12\u{3000}\u{301}".chars().map(u32::from).collect();
        coverage.sort_unstable();
        let style = TextStyle {
            width: 27,
            height: 90,
            ascent: 8,
            descent: 2,
            leading: 12,
            tracking: 0,
            align: 1.0,
        };
        let (width, height, runs) = place(text, Some(&coverage), &style, |word, font| {
            Ok(match (word, font) {
                ("字", 1) => 8.0,
                ("AV", 0) => 9.0,
                (_, 0) => 5.0 * word.chars().filter(|&c| c != '\u{301}').count() as f64,
                _ => panic!("unexpected fallback run {word}"),
            })
        })
        .unwrap();
        assert_eq!((width, height), (27, 90));
        let located: Vec<_> = runs
            .iter()
            .map(|run| (run.text, run.font, run.x, run.y))
            .collect();
        assert_eq!(
            located,
            [
                ("AV-12", 0, 2.0, 8),
                ("字", 1, 14.0, 20),
                ("A\u{301}", 0, 22.0, 20),
                ("AV", 0, 18.0, 44)
            ]
        );

        let style = TextStyle {
            width: 0,
            height: 0,
            tracking: -6,
            align: 0.0,
            ..style
        };
        let (width, height, runs) = place("AV", None, &style, |_, _| Ok(5.0)).unwrap();
        assert_eq!((width, height), (6, 10));
        assert_eq!(runs.iter().map(|run| run.x).collect::<Vec<_>>(), [0.0, 1.0]);
    }
}
