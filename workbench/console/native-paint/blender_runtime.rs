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
    let mut command = startup_args(factory, windowed);
    command.extend(["--python".into(), script.as_os_str().into(), "--".into()]);
    command.extend(args);
    command
}

fn startup_args(factory: bool, windowed: bool) -> Vec<OsString> {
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
        ]
        .map(OsString::from),
    );
    command
}

pub(crate) fn native_demo_args(folder: &Path) -> std::io::Result<Vec<OsString>> {
    native_args("arachne_blender_demo_v1", folder.as_os_str())
}

pub(crate) fn native_viewport_args(input: &Path) -> std::io::Result<Vec<OsString>> {
    native_args("arachne_blender_export_viewport_v1", input.as_os_str())
}

pub(crate) fn native_capture_args(folder: &Path, guides: bool) -> std::io::Result<Vec<OsString>> {
    let entry = if guides { "arachne_blender_capture_guides_v1" } else { "arachne_blender_capture_projection_v1" };
    native_args(entry, folder.as_os_str())
}

fn native_args(entry: &str, argument: &OsStr) -> std::io::Result<Vec<OsString>> {
    let mut args = native_entry_args(entry, true)?;
    args.push(argument.into());
    Ok(args)
}

fn native_entry_args(entry: &str, factory: bool) -> std::io::Result<Vec<OsString>> {
    // PyDLL keeps the interpreter lock while Rust makes in-process bpy calls.
    const BOOTSTRAP: &str = r#"
import ctypes, sys
library, entry, argument = sys.argv[sys.argv.index('--') + 1:]
call = getattr(ctypes.PyDLL(library), entry)
call.argtypes = (ctypes.c_void_p, ctypes.c_char_p, ctypes.c_void_p, ctypes.c_size_t)
call.restype = ctypes.c_size_t
error = ctypes.create_string_buffer(4096)
size = call(ctypes.pythonapi._handle, argument.encode('utf-8'), error, len(error))
if size:
    raise RuntimeError(error.raw[:size].decode('utf-8', errors='replace'))
"#;
    let kernel = if let Some(file) = env::var_os("ARACHNE_PAINT_KERNEL").filter(|path| !path.is_empty()) {
        std::path::absolute(file)?
    } else {
        env::current_exe()?.with_file_name(if cfg!(windows) {
            "arachne_paint.dll"
        } else if cfg!(target_os = "macos") {
            "libarachne_paint.dylib"
        } else {
            "libarachne_paint.so"
        })
    };
    let mut command = startup_args(factory, false);
    command.extend([
        "--python-expr".into(), BOOTSTRAP.into(), "--".into(),
        kernel.into_os_string(), entry.into(),
    ]);
    Ok(command)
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
            &native_args("arachne_blender_probe_cycles_v1", OsStr::new(""))?,
        ),
        (Some("viewport"), []) => owned_worker::run_legacy_viewport(
            &exe,
            &native_entry_args("arachne_blender_export_viewport_v1", false)?,
        ),
        (Some("migration"), []) => {
            owned_worker::run_legacy_migration(&exe, &native_entry_args("arachne_blender_migrate_glb_v1", true)?)
        }
        (Some("surface"), [config]) => {
            let arguments = native_args("arachne_blender_model_scene_v1", config)?;
            owned_worker::run_legacy_scene(Path::new(config), &exe, &arguments)
        }
        (Some("cycles-frame"), [config]) => owned_worker::run_legacy_cycles_frame(
            Path::new(config),
            &exe,
            &native_entry_args("arachne_blender_render_frame_v1", true)?,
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
