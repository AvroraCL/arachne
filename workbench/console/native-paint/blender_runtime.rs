//! Resolve Blender and launch the legacy scene adapters under the worker owner.

use crate::owned_worker;
use std::env;
use std::ffi::{OsStr, OsString};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

fn installed_windows(get: impl Fn(&str) -> Option<OsString>) -> Option<PathBuf> {
    let roots = [
        get("ProgramW6432").map(PathBuf::from),
        get("ProgramFiles").map(PathBuf::from),
        get("LOCALAPPDATA").map(|value| PathBuf::from(value).join("Programs")),
    ];
    let mut seen = Vec::new();
    for root in roots.into_iter().flatten() {
        if !root.is_absolute() || seen.contains(&root) {
            continue;
        }
        let foundation = root.join("Blender Foundation");
        let mut installations: Vec<_> = fs::read_dir(&foundation)
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|entry| {
                let name = entry.file_name();
                let suffix = name.to_str()?.strip_prefix("Blender ")?;
                let version: Vec<u64> = suffix
                    .split('.')
                    .map(|word| {
                        if word.is_empty() || !word.bytes().all(|byte| byte.is_ascii_digit()) {
                            return None;
                        }
                        word.parse().ok()
                    })
                    .collect::<Option<_>>()?;
                Some((version, entry.path()))
            })
            .collect();
        installations.sort_by(|a, b| b.0.cmp(&a.0));
        let candidates = installations
            .into_iter()
            .map(|(_, folder)| folder.join("blender.exe"))
            .chain([
                foundation.join("Blender").join("blender.exe"),
                root.join("Blender").join("blender.exe"),
            ]);
        if let Some(file) = candidates.into_iter().find(|file| file.is_file()) {
            return Some(file);
        }
        seen.push(root);
    }
    None
}

fn installed_mac() -> Option<PathBuf> {
    const APP: &str = "Applications/Blender.app/Contents/MacOS/Blender";
    [Some(PathBuf::from("/")), env::home_dir()]
        .into_iter()
        .flatten()
        .map(|root| root.join(APP))
        .find(|file| {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::metadata(file)
                    .is_ok_and(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
            }
            #[cfg(not(unix))]
            file.is_file()
        })
}

pub(crate) fn executable(platform: &str) -> OsString {
    if let Some(path) = env::var_os("ARACHNE_BLENDER").filter(|path| !path.is_empty()) {
        return path;
    }
    match platform {
        "win32" | "windows" => installed_windows(|name| env::var_os(name))
            .map_or_else(|| "blender.exe".into(), PathBuf::into_os_string),
        "darwin" | "macos" => {
            installed_mac().map_or_else(|| "blender".into(), PathBuf::into_os_string)
        }
        _ => "blender".into(),
    }
}

pub(crate) fn script_args(
    script: &Path,
    factory: bool,
    windowed: bool,
    args: impl IntoIterator<Item = OsString>,
) -> Vec<OsString> {
    let mut command = Vec::new();
    if windowed {
        command.extend(
            [
                "--no-window-focus",
                "--no-window-frame",
                "--window-geometry",
                "24",
                "24",
                "1240",
                "900",
            ]
            .map(OsString::from),
        );
    } else {
        command.push("--background".into());
    }
    if factory {
        command.push("--factory-startup".into());
    }
    // A background Blender can ignore PYTHONDONTWRITEBYTECODE in isolated mode.
    command.extend(
        [
            "--disable-autoexec",
            "--python-exit-code",
            "1",
            "--python-expr",
            "import sys; sys.dont_write_bytecode = True",
            "--python",
        ]
        .map(OsString::from),
    );
    command.extend([script.as_os_str().into(), "--".into()]);
    command.extend(args);
    command
}

pub(crate) fn run(
    role: &OsStr,
    console: &Path,
    args: &[OsString],
) -> Result<ExitCode, Box<dyn std::error::Error>> {
    let exe = executable(env::consts::OS);
    let script = |file, factory, window, inputs: &[OsString]| {
        script_args(&console.join(file), factory, window, inputs.iter().cloned())
    };
    match (role.to_str(), args) {
        (Some("devices"), []) => owned_worker::run_cycles_device_probe(
            &exe,
            &script("blender_cycles_devices.py", true, false, &[]),
        ),
        (Some("viewport"), []) => owned_worker::run_legacy_viewport(
            &exe,
            &script("viewport_export.py", false, false, &[]),
        ),
        (Some("migration"), []) => {
            owned_worker::run_legacy_migration(&exe, &script("blend_migrate.py", true, false, &[]))
        }
        (Some("surface"), [config]) => owned_worker::run_legacy_scene(
            Path::new(config),
            &exe,
            &script("project_model.py", true, false, args),
        ),
        (Some("cycles-frame"), [config]) => owned_worker::run_legacy_cycles_frame(
            Path::new(config),
            &exe,
            &script("cycles_render.py", true, false, &[]),
        ),
        (Some("cycles-session"), [_]) => Ok(owned_worker::run(
            None,
            &exe,
            &script("cycles_viewport_worker.py", true, true, args),
        )?),
        (Some("seed"), [data, updated]) => owned_worker::run_legacy_demo(
            console,
            Path::new(data),
            &exe,
            updated.to_str().ok_or("示例时间无效")?,
        ),
        _ => Err("Blender 工作进程参数无效".into()),
    }
}
