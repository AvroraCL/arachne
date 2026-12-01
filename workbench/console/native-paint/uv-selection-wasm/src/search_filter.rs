use serde::Deserialize;
use serde_json::{json, Value};
use std::borrow::Cow;
use unicode_normalization::UnicodeNormalization;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
enum Request {
    Terms {
        text: String,
        normalized: bool,
    },
    Filter {
        entries: Vec<String>,
        terms: Vec<String>,
        normalized: bool,
    },
}

fn searchable(text: &str, normalized: bool) -> Cow<'_, str> {
    if normalized {
        return Cow::Borrowed(text);
    }
    if text.is_ascii() {
        return if text.bytes().any(|byte| byte.is_ascii_uppercase()) {
            Cow::Owned(text.to_ascii_lowercase())
        } else {
            Cow::Borrowed(text)
        };
    }
    Cow::Owned(text.nfkc().collect::<String>().to_lowercase())
}

fn search_space(ch: char) -> bool {
    // ECMAScript's whitespace includes BOM and excludes NEXT LINE.
    ch == '\u{FEFF}' || ch != '\u{0085}' && ch.is_whitespace()
}

pub(super) fn process(input: &[u8]) -> Result<Value, &'static str> {
    let request: Request = serde_json::from_slice(input).map_err(|_| "搜索请求无效")?;
    match request {
        Request::Terms { text, normalized } => {
            let text = searchable(&text, normalized);
            Ok(json!(text
                .split(search_space)
                .filter(|term| !term.is_empty())
                .collect::<Vec<_>>()))
        }
        Request::Filter {
            entries,
            terms,
            normalized,
        } => {
            let matching: Vec<_> = entries
                .iter()
                .enumerate()
                .filter_map(|(index, entry)| {
                    let text = searchable(entry, normalized);
                    terms
                        .iter()
                        .all(|term| text.contains(term))
                        .then_some(index)
                })
                .collect();
            Ok(json!(matching))
        }
    }
}
