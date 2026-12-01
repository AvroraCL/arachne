//! Shared limits for serialized stroke blocks.
pub(crate) const MAX_BYTES: usize = 8 * 1024 * 1024;
pub(crate) const MAX_ENCODED: usize = MAX_BYTES.div_ceil(3) * 4;
pub(crate) const MAX_STROKES: usize = 64;
