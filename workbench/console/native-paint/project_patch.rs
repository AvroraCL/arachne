//! Native project edits must preserve the order of texture sets, asset menus,
//! and graph sockets. Keep unrelated JSON (including old numeric spellings)
//! borrowed instead of round-tripping the document through a sorted Value map.
use indexmap::IndexMap;
use serde_json::{
    value::{to_raw_value, RawValue},
    Value,
};
use std::io::{self, Error, ErrorKind};

type Fields<'a> = IndexMap<String, &'a RawValue>;
type Result = io::Result<Box<RawValue>>;

fn missing() -> Error {
    Error::new(ErrorKind::InvalidData, "工程编辑目标已不存在")
}

fn rewrite(source: &RawValue, path: &[&str], edit: impl FnOnce(&RawValue) -> Result) -> Result {
    let Some((key, rest)) = path.split_first() else {
        return edit(source);
    };
    if source.get().starts_with('[') {
        let mut array: Vec<&RawValue> = serde_json::from_str(source.get())?;
        let index: usize = key.parse().map_err(|_| missing())?;
        let item = array.get_mut(index).ok_or_else(missing)?;
        let updated = rewrite(item, rest, edit)?;
        *item = &updated;
        Ok(to_raw_value(&array)?)
    } else {
        let mut fields: Fields = serde_json::from_str(source.get())?;
        let field = fields.get_mut(*key).ok_or_else(missing)?;
        let updated = rewrite(field, rest, edit)?;
        *field = &updated;
        Ok(to_raw_value(&fields)?)
    }
}

pub(crate) fn append(source: &RawValue, path: &[&str], item: &Value) -> Result {
    rewrite(source, path, |target| {
        let mut entries: Vec<&RawValue> = serde_json::from_str(target.get())?;
        let added = to_raw_value(item)?;
        entries.push(&added);
        Ok(to_raw_value(&entries)?)
    })
}

pub fn assign<'a>(
    source: &RawValue,
    path: &[&str],
    values: impl IntoIterator<Item = (&'a str, &'a Value)>,
) -> Result {
    rewrite(source, path, |target| {
        let mut fields: Fields = serde_json::from_str(target.get())?;
        let edits = values
            .into_iter()
            .map(|(key, value)| Ok((key, to_raw_value(value)?)))
            .collect::<io::Result<Vec<_>>>()?;
        for (key, value) in &edits {
            fields.insert((*key).to_owned(), value);
        }
        Ok(to_raw_value(&fields)?)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn changes_only_named_values_preserving_array_order_and_numeric_keys() {
        let raw = r#"{"z":2.000,"a":{"12":[{},{"b":0.40,"a":5e-5}],"3":"\u0041"}}"#;
        let source = RawValue::from_string(raw.to_string()).unwrap();
        let changed = assign(
            &source,
            &["a", "12", "1"],
            [("b", &json!(4)), ("0", &json!(true))],
        )
        .unwrap();
        assert_eq!(
            changed.get(),
            raw.replace("0.40", "4").replace("5e-5", r#"5e-5,"0":true"#)
        );
        for bad in [["a", "12", "2"], ["a", "12", "bad"], ["a", "99", "0"]] {
            assert!(assign(&source, &bad, []).is_err());
        }
        assert_eq!(source.get(), raw);
    }
}
