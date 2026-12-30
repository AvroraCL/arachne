//! Specialize the final, patched three-gpu-pathtracer shader. Its material
//! table uses -1 for missing maps. Derive the bit layout from the guards
//! already installed by trace-map-usage, including the shadow-ray copies.
fn guard(line: &str) -> Option<(u32, &str)> {
    let (bit, name) = line
        .trim()
        .strip_prefix("if ( ((ARACHNE_MAPS & ")?
        .strip_suffix(" != - 1) ) {")?
        .split_once(") != 0 && material.")?;
    let bit = bit.parse::<u32>().ok()?;
    (bit.is_power_of_two() && !name.is_empty() && name.bytes().all(|b| b.is_ascii_alphanumeric()))
        .then_some((bit, name))
}

// Only consume complete standalone branches in the pinned shader. Keep
// unknown forms intact so GLSL can always use the original constant guard.
pub fn specialize(source: &str, mask: u32) -> Option<String> {
    let mut absent = Vec::new();
    for (bit, name) in source.lines().filter_map(guard) {
        if mask & bit == 0 && !absent.contains(&name) {
            absent.push(name);
        }
    }
    if absent.is_empty() {
        return None;
    }
    let mut out = String::with_capacity(source.len());
    let mut lines = source.split_inclusive('\n');
    while let Some(line) = lines.next() {
        if let Some((bit, _)) = guard(line) {
            if mask & bit == 0 {
                let mut depth = 1;
                while depth > 0 {
                    let body = lines.next()?;
                    let code = body.split("//").next()?.trim();
                    if code.contains("/*") {
                        return None;
                    }
                    for c in code.bytes() {
                        match c {
                            b'{' => depth += 1,
                            b'}' => {
                                depth -= 1;
                                if depth == 0 && code != "}" {
                                    return None;
                                }
                            }
                            _ => {}
                        }
                    }
                }
                continue;
            }
        }
        // Missing maps always use the identity transform. Keep the field
        // initialized for sequence, guide and secondary UV shader patches.
        if let Some((name, rhs)) = line
            .trim()
            .strip_prefix("m.")
            .and_then(|s| s.split_once("Transform = m."))
        {
            if absent.contains(&name) && rhs.strip_prefix(name).is_some_and(|s| {
                s.starts_with(
                    " == - 1 ? mat3( 1.0 ) : readTextureTransform( tex, firstTextureTransformIdx",
                ) && s.ends_with(" );")
            }) {
                out.push_str("m.");
                out.push_str(name);
                out.push_str("Transform = mat3( 1.0 );\n");
                continue;
            }
        }
        out.push_str(line);
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_skip_complete_guards() {
        let start = "if ( ((ARACHNE_MAPS & 2) != 0 && material.normalMap != - 1) ) {\n";
        let branch = format!("{start} // }}\n if (ok) {{ sample(); }}\n}}\n");
        assert_eq!(
            specialize(&format!("{branch}keep();\n{branch}"), 1).unwrap(),
            "keep();\n"
        );
        assert!(specialize(&branch, 2).is_none());
        assert!(specialize(start, 0).is_none());
        assert!(specialize(&format!("{start}}} else {{\n"), 0).is_none());
    }
}
