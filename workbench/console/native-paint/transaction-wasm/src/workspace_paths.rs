use crate::output;
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::{value::RawValue, Value};
use std::slice::from_raw_parts;
use typed_path::Utf8TypedPath;

const PACKAGE: &str = "arachne-package:";
const MAX_INSTALL_ROOTS: usize = 32;
type JsonObject = IndexMap<String, Box<RawValue>>;

#[derive(Deserialize)]
struct Layout {
    windows: bool,
    workspace: String,
    cwd: String,
    roots: Vec<String>,
    files: IndexMap<String, String>,
}

fn typed(windows: bool, path: &str) -> Utf8TypedPath<'_> {
    if windows {
        Utf8TypedPath::windows(path)
    } else {
        Utf8TypedPath::unix(path)
    }
}

// Match historical aliases case-insensitively while keeping the original suffix.
fn after_root<'a>(path: &'a str, root: &str) -> Option<&'a str> {
    let root = root.trim_end_matches('/');
    let mut segments = path.splitn(root.split('/').count() + 1, '/');
    for component in root.split('/') {
        if segments.next()?.to_lowercase() != component.to_lowercase() {
            return None;
        }
    }
    Some(segments.next().unwrap_or_default())
}

fn archive_relative(path: &str) -> Option<&str> {
    let relative = after_root(path, PACKAGE)?;
    // Older saves could treat a package path as relative to the current checkout.
    Some(
        relative
            .rsplit_once("/arachne-package:/")
            .map_or(relative, |(_, rest)| rest),
    )
}

impl Layout {
    fn remap(&self, relative: &str) -> Option<String> {
        if relative.is_empty() {
            return Some(self.workspace.clone());
        }
        let workspace = typed(self.windows, &self.workspace);
        let path = workspace.join_checked(relative).ok()?.normalize();
        (path.to_path() != workspace).then(|| path.into_string())
    }

    fn resolve(&self, value: &str) -> Option<String> {
        let archive = value.replace('\\', "/");
        if let Some(relative) = archive_relative(&archive) {
            return self.remap(relative);
        }
        if let Some(target) = self
            .files
            .iter()
            .find_map(|(from, to)| (archive.to_lowercase() == from.to_lowercase()).then_some(to))
        {
            return self.remap(target);
        }
        for alias in &self.roots {
            if let Some(relative) = after_root(&archive, &alias.replace('\\', "/")) {
                return self.remap(relative);
            }
        }
        Some(value.to_owned())
    }

    fn portable(&self, value: &str) -> Option<String> {
        let archive = value.replace('\\', "/");
        if let Some(relative) = archive_relative(&archive) {
            self.remap(relative)?;
            return Some(if relative.is_empty() {
                PACKAGE.to_owned()
            } else {
                format!("{PACKAGE}/{relative}")
            });
        }
        let path = typed(self.windows, value);
        let absolute = if path.is_absolute() {
            path.normalize()
        } else {
            typed(self.windows, &self.cwd).join(value).normalize()
        };
        let relative = if self.windows {
            let root = self.workspace.replace('\\', "/");
            let path = absolute.as_str().replace('\\', "/");
            after_root(&path, &root).map(str::to_owned)
        } else {
            absolute
                .strip_prefix(&self.workspace)
                .ok()
                .map(|path| path.as_str().to_owned())
        };
        Some(match relative {
            Some(relative) if !relative.is_empty() => format!("{PACKAGE}/{relative}"),
            _ => value.to_owned(),
        })
    }
}

fn map_source(input: &[u8], portable: bool) -> Option<Vec<u8>> {
    let (layout, mut source): (Layout, JsonObject) = serde_json::from_slice(input).ok()?;
    let map = |value: &str| {
        if portable {
            layout.portable(value)
        } else {
            layout.resolve(value)
        }
    };
    let fields = [
        "bundle",
        "cacheRun",
        "reviewSource",
        "baseImage",
        "finImage",
        "finMapping",
        "artwork",
        "textLayout",
        "materialRecord",
    ];
    for name in fields.iter().take(if portable { 4 } else { fields.len() }) {
        if let Some(raw) = source.get_mut(*name) {
            if raw.get() == "null" {
                continue;
            }
            let value: String = serde_json::from_str(raw.get()).ok()?;
            if !value.is_empty() {
                *raw = serde_json::value::to_raw_value(&map(&value)?).ok()?;
            }
        }
    }
    if let Some(raw) = source.get_mut("files") {
        if raw.get() != "null" {
            let files: JsonObject = serde_json::from_str(raw.get()).ok()?;
            let mapped = files
                .into_iter()
                .map(|(path, digest)| Some((map(&path)?, digest)))
                .collect::<Option<JsonObject>>()?;
            *raw = serde_json::value::to_raw_value(&mapped).ok()?;
        }
    }
    serde_json::to_vec(&source).ok()
}

fn data_directory(input: &[u8]) -> Option<Vec<u8>> {
    let (windows, workspace, resolved, external, configured_absolute): (
        bool,
        String,
        String,
        bool,
        bool,
    ) = serde_json::from_slice(input).ok()?;
    let (workspace, resolved) = if windows {
        (workspace.to_lowercase(), resolved.to_lowercase())
    } else {
        (workspace, resolved)
    };
    let root = typed(windows, &workspace);
    let folder = typed(windows, &resolved);
    let error = if external && !configured_absolute {
        Some("独立数据目录必须使用绝对路径")
    } else if folder.parent().is_none() || folder == root || root.starts_with(&resolved) {
        Some("数据目录不能覆盖程序目录")
    } else if !external && !folder.starts_with(&workspace) {
        Some("数据目录必须位于工作台目录内")
    } else {
        None
    };
    serde_json::to_vec(&error).ok()
}

fn install_roots(input: &[u8]) -> Option<Vec<u8>> {
    let (windows, values, current): (bool, Vec<Value>, Option<String>) =
        serde_json::from_slice(input).ok()?;
    if values.len() > MAX_INSTALL_ROOTS {
        return None;
    }
    let mut roots: Vec<_> = values
        .iter()
        .filter_map(|value| value.as_str())
        .filter(|value| {
            let path = typed(windows, value);
            path.has_root() && path.parent().is_some()
        })
        .collect();
    if let Some(current) = current.as_deref() {
        let mut unique: indexmap::IndexSet<_> = roots.into_iter().collect();
        unique.insert(current);
        roots = unique.into_iter().collect();
        roots.drain(..roots.len().saturating_sub(MAX_INSTALL_ROOTS));
    }
    serde_json::to_vec(&roots).ok()
}

/// # Safety
/// `input` must be readable for `length` initialized bytes.
#[no_mangle]
pub unsafe extern "C" fn workspace_paths_call(
    operation: u32,
    input: *const u8,
    length: usize,
) -> u64 {
    let bytes = unsafe { from_raw_parts(input, length) };
    output(match operation {
        0 => map_source(bytes, false),
        1 => map_source(bytes, true),
        2 => data_directory(bytes),
        3 => install_roots(bytes),
        _ => None,
    })
}
