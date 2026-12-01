//! Files needed to restore a registered projection surface.

pub(crate) const CORE_FILES: [&str; 4] = [
    "model.glb",
    "base.png",
    "metadata.json",
    "registration.json",
];

pub(crate) fn is_digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
