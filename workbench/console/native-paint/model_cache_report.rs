//! Validate the revision and file list in a generated geometry cache report.

use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::value::RawValue;

const INVALID: &str = "建模缓存的修订或 UV 指纹不一致";
const INVALID_FILE: &str = "建模缓存文件清单无效";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Report<'a> {
    #[serde(borrow)]
    model_fingerprint: &'a RawValue,
    source_sha256: String,
    uv_unchanged: bool,
    #[serde(borrow)]
    files: &'a RawValue,
}

pub(crate) fn checked_files(
    bytes: &[u8],
    expected_fingerprint: Option<&str>,
    expected_source: &str,
) -> Result<IndexMap<String, String>, &'static str> {
    let report: Report = serde_json::from_slice(bytes).map_err(|_| INVALID)?;
    let fingerprint: Option<String> =
        serde_json::from_str(report.model_fingerprint.get()).map_err(|_| INVALID)?;
    if fingerprint.as_deref() != expected_fingerprint
        || report.source_sha256 != expected_source
        || !report.uv_unchanged
    {
        return Err(INVALID);
    }
    let files: IndexMap<String, String> =
        serde_json::from_str(report.files.get()).map_err(|_| INVALID_FILE)?;
    for (file, hash) in &files {
        if file.contains([':', '\0'])
            || !file
                .split(['/', '\\'])
                .all(|part| !matches!(part, "" | "." | ".."))
            || !(hash.len() == 64
                && hash
                    .bytes()
                    .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)))
        {
            return Err(INVALID_FILE);
        }
    }
    Ok(files)
}
