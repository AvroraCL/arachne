#[cfg(target_arch = "wasm32")]
use crate::output;
#[cfg(target_arch = "wasm32")]
use crate::registration_files::{is_digest, CORE_FILES};
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::{value::RawValue, Value};
#[cfg(target_arch = "wasm32")]
use std::slice::from_raw_parts;
use typed_path::Utf8TypedPath;

const PACKAGE: &str = "arachne-package:";
const MAX_INSTALL_ROOTS: usize = 32;
type JsonObject = IndexMap<String, Box<RawValue>>;

#[derive(Deserialize, serde::Serialize)]
pub(crate) struct Layout {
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

#[cfg(test)]
mod path_tests {
    use super::Layout;

    #[test]
    fn portable_files_resolve_below_canonical_windows_root() {
        let layout = Layout {
            windows: true,
            workspace: r"\\?\E:\工作台".into(),
            cwd: r"E:\工作台".into(),
            roots: vec![],
            files: Default::default(),
        };
        let registered = "arachne-package:/workbench/console/model-sources/sample/base.png";
        let file = r"\\?\E:\工作台\workbench\console\model-sources\sample\base.png";
        assert_eq!(layout.resolve(registered).as_deref(), Some(file));
        assert_eq!(layout.portable(file).as_deref(), Some(registered));
        assert!(layout.resolve("arachne-package:/../other.png").is_none());
    }
}

impl Layout {
    #[cfg(not(target_arch = "wasm32"))]
    pub(crate) fn for_workspace(
        root: &std::path::Path,
    ) -> Result<Self, Box<dyn std::error::Error>> {
        #[derive(Deserialize)]
        struct Aliases {
            roots: Vec<String>,
            #[serde(default)]
            files: IndexMap<String, String>,
        }

        let mut aliases: Aliases =
            serde_json::from_reader(std::io::BufReader::new(std::fs::File::open(root.join("workspace-paths.json"))?))?;
        let windows = cfg!(windows);
        if let Some(file) = std::env::var_os("ARACHNE_PATH_ALIASES").filter(|file| !file.is_empty())
        {
            let saved: Value = serde_json::from_reader(std::io::BufReader::new(std::fs::File::open(&file)?))?;
            let roots = saved["roots"]
                .as_array()
                .and_then(|values| checked_roots(windows, values))
                .ok_or("安装路径记录无效")?;
            aliases.roots.extend(roots.into_iter().map(str::to_owned));
        }
        Ok(Self {
            windows,
            workspace: root
                .to_str()
                .ok_or("工作区路径必须采用 Unicode")?
                .to_owned(),
            cwd: std::env::current_dir()?
                .into_os_string()
                .into_string()
                .map_err(|_| "当前路径必须采用 Unicode")?,
            roots: aliases.roots,
            files: aliases.files,
        })
    }

    fn remap(&self, relative: &str) -> Option<String> {
        if relative.is_empty() {
            return Some(self.workspace.clone());
        }
        let workspace = typed(self.windows, &self.workspace);
        // Package paths use '/', which Win32 treats as a literal character
        // under a canonical verbatim root. Normalize before checked joining.
        let native;
        let relative = if self.windows && self.workspace.starts_with(r"\\?\") {
            native = relative.replace('/', "\\");
            native.as_str()
        } else {
            relative
        };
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

impl Layout {
    #[cfg(not(target_arch = "wasm32"))]
    #[allow(dead_code)]
    pub(super) fn map_raw_source(&self, raw: &RawValue, portable: bool) -> Option<Box<RawValue>> {
        let source = serde_json::from_str(raw.get()).ok()?;
        serde_json::value::to_raw_value(&self.map_source(source, portable)?).ok()
    }

    pub(crate) fn map_source(&self, mut source: JsonObject, portable: bool) -> Option<JsonObject> {
        let map = |value: &str| {
            if portable {
                self.portable(value)
            } else {
                self.resolve(value)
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
        Some(source)
    }
}

#[cfg(target_arch = "wasm32")]
fn map_source(input: &[u8], portable: bool) -> Option<Vec<u8>> {
    let (layout, source): (Layout, JsonObject) = serde_json::from_slice(input).ok()?;
    serde_json::to_vec(&layout.map_source(source, portable)?).ok()
}

#[cfg(target_arch = "wasm32")]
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

fn checked_roots(windows: bool, values: &[Value]) -> Option<Vec<&str>> {
    if values.len() > MAX_INSTALL_ROOTS {
        return None;
    }
    Some(
        values
            .iter()
            .filter_map(|value| value.as_str())
            .filter(|value| {
                let path = typed(windows, value);
                path.has_root() && path.parent().is_some()
            })
            .collect(),
    )
}

pub fn install_root_aliases<'a>(windows: bool, values: &'a [Value], current: Option<&'a str>) -> Option<Vec<&'a str>> {
    let mut roots = checked_roots(windows, values)?;
    if let Some(current) = current {
        let mut unique: indexmap::IndexSet<_> = roots.into_iter().collect();
        unique.insert(current);
        roots = unique.into_iter().collect();
        roots.drain(..roots.len().saturating_sub(MAX_INSTALL_ROOTS));
    }
    Some(roots)
}

#[cfg(target_arch = "wasm32")]
fn install_roots(input: &[u8]) -> Option<Vec<u8>> {
    let (windows, values, current): (bool, Vec<Value>, Option<String>) =
        serde_json::from_slice(input).ok()?;
    serde_json::to_vec(&install_root_aliases(windows, &values, current.as_deref())?).ok()
}

#[cfg(target_arch = "wasm32")]
type ReferencePlan = (Vec<(String, Option<String>)>, IndexMap<String, JsonObject>);

#[cfg(target_arch = "wasm32")]
fn projection_references(input: &[u8]) -> Result<ReferencePlan, &'static str> {
    const INVALID: &str = "绘制表面的登记路径无效";
    const MISSING: &str = "缺少投放时的历史 GLB";
    let (windows, source, bindings): (bool, JsonObject, Vec<(String, Option<String>)>) =
        serde_json::from_slice(input).map_err(|_| INVALID)?;
    let mut references: Vec<_> = bindings.into_iter().filter(|(key, _)| key != "original").collect();
    let mut historical = IndexMap::new();
    if references.is_empty() || !source.get("format").is_some_and(|value| value.get() == r#""glb""#) {
        for (_, model) in &mut references {
            *model = None;
        }
        return Ok((references, historical));
    }
    let raw = |key: &str| source.get(key).map(|value| value.get()).ok_or(INVALID);
    let review: String = serde_json::from_str(raw("reviewSource")?).map_err(|_| INVALID)?;
    let files: JsonObject = serde_json::from_str(raw("files")?).map_err(|_| INVALID)?;
    let history: Vec<&str> = match source.get("history") {
        Some(value) => serde_json::from_str::<Option<Vec<&str>>>(value.get())
            .map_err(|_| INVALID)?
            .unwrap_or_default(),
        None => Vec::new(),
    };
    let current: &str = serde_json::from_str(files.get(&review).ok_or(INVALID)?.get()).map_err(|_| INVALID)?;
    let folder = typed(windows, &review).parent().ok_or(INVALID)?.join("history");
    for (key, model) in &mut references {
        let sha = model.as_deref().unwrap_or(key);
        if sha == current {
            *model = None;
            continue;
        }
        if !is_digest(sha) || !history.contains(&sha) {
            return Err(MISSING);
        }
        if !historical.contains_key(sha) {
            let directory = folder.join_checked(sha).map_err(|_| INVALID)?;
            let file = |name| directory.join(name).normalize().into_string();
            let mut snapshot = source.clone();
            snapshot.shift_remove("history");
            let registered: JsonObject = CORE_FILES.into_iter().map(|name| {
                let path = file(name);
                let hash = files.get(&path).cloned().ok_or(MISSING)?;
                Ok((path, hash))
            }).collect::<Result<_, &str>>()?;
            for (field, path) in [
                ("reviewSource", file("model.glb")),
                ("baseImage", file("base.png")),
                ("cacheRun", file("surface/cache")),
                ("bundle", file("surface/guides")),
            ] {
                snapshot.insert(field.into(), serde_json::value::to_raw_value(&path).map_err(|_| INVALID)?);
            }
            snapshot.insert("files".into(), serde_json::value::to_raw_value(&registered).map_err(|_| INVALID)?);
            historical.insert(sha.to_owned(), snapshot);
        }
        if model.is_none() {
            *model = Some(key.clone());
        }
    }
    Ok((references, historical))
}

#[cfg(target_arch = "wasm32")]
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
        4 => match projection_references(bytes) {
            Ok(plan) => serde_json::to_vec(&plan).ok(),
            Err(error) => serde_json::to_vec(&serde_json::json!({ "error": error })).ok(),
        },
        _ => None,
    })
}
