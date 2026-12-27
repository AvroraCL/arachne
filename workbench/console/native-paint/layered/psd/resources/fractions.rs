//! Photoshop stores layer opacity and user-mask density as bytes even in a
//! 16-bit document. The mask exterior is just black or white. Preserve
//! only the extra precision and defer to the
//! standard PSD property whenever an external editor changes its value.
use super::Hint;
use std::collections::BTreeMap;

#[derive(Default)]
pub(super) struct Fractions<const STEPS: u8 = 255>(BTreeMap<u32, f64>);

fn quantized<const STEPS: u8>(value: f64) -> f64 {
    (value * f64::from(STEPS)).round() / f64::from(STEPS)
}

pub(super) fn append<const STEPS: u8>(
    xml: &mut String,
    name: &str,
    hints: &[Hint],
    value: fn(&Hint) -> f64,
) {
    use std::fmt::Write;
    let mut first = true;
    for (i, hint) in hints.iter().enumerate() {
        let n = value(hint);
        if n == quantized::<STEPS>(n) {
            continue;
        }
        if first {
            write!(xml, " ara:{name}=\"").unwrap();
            first = false;
        } else {
            xml.push(' ');
        }
        write!(xml, "{}={n}", i + 1).unwrap();
    }
    if !first {
        xml.push('"');
    }
}

impl<const STEPS: u8> Fractions<STEPS> {
    pub(super) fn parse(doc: &roxmltree::Document<'_>, attr: &str) -> Option<Self> {
        let text = doc
            .descendants()
            .find_map(|node| node.attribute((crate::layered::BLEND_NS, attr)))?;
        let mut values = BTreeMap::new();
        for pair in text.split_ascii_whitespace() {
            let (key, value) = pair.split_once('=')?;
            let id = key.parse::<u32>().ok()?;
            let n = value.parse::<f64>().ok()?;
            if id == 0
                || !(0.0..=1.0).contains(&n)
                || values.insert(id, n).is_some()
                || values.len() > crate::layered::MAX_LAYERS
            {
                return None;
            }
        }
        Some(Self(values))
    }

    pub(super) fn get(&self, id: Option<f64>, value: Option<f64>) -> f64 {
        let Some(encoded) = value else { return 1. };
        id.and_then(|key| self.0.get(&(key as u32)).copied())
            .filter(|&n| quantized::<STEPS>(n) == encoded)
            .unwrap_or(encoded)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn honors_external_edits_and_ignores_bad_metadata() {
        let parse = |text: &str| {
            let xml = format!(
                r#"<x xmlns:a="{}" a:amount="{text}"/>"#,
                crate::layered::BLEND_NS
            );
            Fractions::<255>::parse(&roxmltree::Document::parse(&xml).unwrap(), "amount")
        };
        let base = Fractions::<1>(parse("1=0.35 2=0.65").unwrap().0);
        assert_eq!(base.get(Some(1.), Some(0.)), 0.35);
        assert_eq!(base.get(Some(1.), Some(1.)), 1.);
        assert_eq!(base.get(Some(2.), Some(1.)), 0.65);
        let f = parse("2=0.5 1=0.9998").unwrap();
        assert_eq!(f.get(Some(2.), Some(128. / 255.)), 0.5);
        assert_eq!(f.get(Some(2.), Some(129. / 255.)), 129. / 255.);
        assert_eq!(f.get(Some(1.), None), 1.);
        assert_eq!(f.get(None, Some(128. / 255.)), 128. / 255.);
        for bad in ["0=0.5", "1=NaN", "3=0 3=1", "42=2"] {
            assert!(parse(bad).is_none());
        }
    }
}
