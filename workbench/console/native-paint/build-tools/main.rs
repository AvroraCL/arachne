//! Build and publish the native and browser kernels used by the workbench.

use std::env;
use std::error::Error;
use std::ffi::{OsStr, OsString};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::{self, Command};
use std::time::{SystemTime, UNIX_EPOCH};

const WINDOWS: &str = "x86_64-pc-windows-msvc";
const WASM: &str = "wasm32-unknown-unknown";

type Result<T> = std::result::Result<T, Box<dyn Error>>;

struct Build {
    source: PathBuf,
    target: PathBuf,
}

impl Build {
    fn new() -> Result<Self> {
        let source = Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .expect("builder belongs to native-paint")
            .to_owned();
        let target = match env::var_os("CARGO_TARGET_DIR") {
            Some(path) if !path.is_empty() => env::current_dir()?.join(path),
            _ => source.join("target"),
        };
        Ok(Self { source, target })
    }

    fn cargo(&self, action: &[&str]) -> Command {
        let mut command = Command::new(env::var_os("CARGO").unwrap_or_else(|| "cargo".into()));
        command
            .args(action)
            .arg("--manifest-path")
            .arg(self.source.join("Cargo.toml"))
            .arg("--target-dir")
            .arg(&self.target)
            .args(["--locked", "--release"]);
        if let Some(rustc) = env::var_os("ARACHNE_RUSTC").filter(|path| !path.is_empty()) {
            command.env("RUSTC", rustc);
        }
        command
    }

    fn native(&self, destination: &Path, windows: bool) -> Result<()> {
        let cross = windows
            && !cfg!(all(
                target_os = "windows",
                target_arch = "x86_64",
                target_env = "msvc"
            ));
        let mut command = self.cargo(if cross {
            &["xwin", "build"]
        } else {
            &["build"]
        });
        command.args([
            "-p",
            "arachne_paint",
            "-p",
            "arachne-cli",
            "--lib",
            "--bins",
        ]);
        if cross {
            command.args(["--target", WINDOWS]);
            // Portable installs may have no Visual C++ runtime installed.
            command.args([
                "--config",
                r#"target.x86_64-pc-windows-msvc.rustflags=["-C","target-feature=+crt-static"]"#,
            ]);
        } else if cfg!(target_os = "macos") {
            command.env("MACOSX_DEPLOYMENT_TARGET", "14.0");
        }
        run(&mut command)?;
        let release = if cross {
            self.target.join(WINDOWS).join("release")
        } else {
            self.target.join("release")
        };
        let library = format!(
            "{}arachne_paint{}",
            env::consts::DLL_PREFIX,
            env::consts::DLL_SUFFIX
        );
        let files = if windows || cfg!(windows) {
            [
                "arachne_paint.dll",
                "arachne-paint-tools.exe",
                "arachne.exe",
            ]
        } else {
            [library.as_str(), "arachne-paint-tools", "arachne"]
        };
        let staging = Staging::new(destination)?;
        for name in files {
            fs::copy(release.join(name), staging.0.join(name))?;
        }
        for name in files {
            fs::rename(staging.0.join(name), destination.join(name))?;
        }
        println!("{}", destination.join(files[0]).display());
        Ok(())
    }

    fn wasm(&self, kernel: Kernel, destination: &Path) -> Result<()> {
        let staging = Staging::new(destination)?;
        let output = staging.0.join(kernel.filename);
        if let Some(package) = kernel.package {
            run(self.cargo(&["rustc"]).args([
                "--package",
                package,
                "--target",
                WASM,
                "--",
                "-C",
                "strip=symbols",
            ]))?;
            fs::copy(
                self.target
                    .join(WASM)
                    .join("release")
                    .join(format!("{package}.wasm")),
                &output,
            )?;
        } else {
            let rustc = env::var_os("ARACHNE_RUSTC")
                .filter(|path| !path.is_empty())
                .or_else(|| env::var_os("RUSTC"))
                .unwrap_or_else(|| "rustc".into());
            let (file, name) = match kernel.name {
                "physics" => ("physics.rs", "arachne_physics"),
                "image-move" => ("move_preview.rs", "arachne_move_preview"),
                _ => return Err(USAGE.into()),
            };
            run(Command::new(rustc)
                .arg(self.source.join(file))
                .args([
                    "--crate-name",
                    name,
                    "--target",
                    WASM,
                    "--crate-type",
                    "cdylib",
                    "--edition",
                    "2021",
                    "-C",
                    "opt-level=3",
                    "-C",
                    "panic=abort",
                    "-C",
                    "strip=symbols",
                    "-C",
                    "link-arg=-zstack-size=65536",
                    "-C",
                    "link-arg=--export=__heap_base",
                    "-o",
                ])
                .arg(&output))?;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&output, fs::Permissions::from_mode(0o644))?;
        }
        let published = destination.join(kernel.filename);
        fs::rename(output, &published)?;
        println!("{}", published.display());
        Ok(())
    }
}

fn run(command: &mut Command) -> Result<()> {
    let program = command.get_program().to_string_lossy().into_owned();
    let status = command
        .status()
        .map_err(|error| io::Error::new(error.kind(), format!("无法启动 {program}：{error}")))?;
    if !status.success() {
        return Err(format!("{program} 构建失败（{status}）").into());
    }
    Ok(())
}

struct Staging(PathBuf);

impl Staging {
    fn new(destination: &Path) -> io::Result<Self> {
        fs::create_dir_all(destination)?;
        let time = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(io::Error::other)?
            .as_nanos();
        let temp = destination.join(format!(".arachne-build-{}-{time}", process::id()));
        fs::create_dir(&temp)?;
        Ok(Self(temp))
    }
}

impl Drop for Staging {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[derive(Clone, Copy)]
struct Kernel {
    name: &'static str,
    package: Option<&'static str>,
    filename: &'static str,
}

const KERNELS: [Kernel; 8] = [
    Kernel {
        name: "physics",
        package: None,
        filename: "physics.wasm",
    },
    Kernel {
        name: "neural-render",
        package: Some("arachne_neural_render"),
        filename: "neural-render.wasm",
    },
    Kernel {
        name: "update-policy",
        package: Some("arachne_update_policy"),
        filename: "update-policy.wasm",
    },
    Kernel {
        name: "chromove-dds",
        package: Some("chromove_dds"),
        filename: "chromove-dds.wasm",
    },
    Kernel {
        name: "image-move",
        package: None,
        filename: "image-move-kernel.wasm",
    },
    Kernel {
        name: "stroke",
        package: Some("arachne_stroke_codec"),
        filename: "stroke-kernel.wasm",
    },
    Kernel {
        name: "project-transaction",
        package: Some("arachne_project_transaction"),
        filename: "project-transaction-kernel.wasm",
    },
    Kernel {
        name: "uv-selection",
        package: Some("arachne_uv_selection"),
        filename: "uv-selection-kernel.wasm",
    },
];

const USAGE: &str = "用法：arachne-build-tools native [输出目录]\n      arachne-build-tools windows-x64 <输出目录>\n      arachne-build-tools wasm <all|image-move|stroke|project-transaction|uv-selection|neural-render|physics|chromove-dds|update-policy> [输出目录]";

fn execute(mut args: impl Iterator<Item = OsString>) -> Result<()> {
    let action = args.next();
    if action.as_deref() == Some(OsStr::new("--help")) {
        println!("{USAGE}");
        return Ok(());
    }
    let build = Build::new()?;
    let workbench = build
        .source
        .parent()
        .expect("native-paint belongs to the workbench");
    match action.as_deref().and_then(OsStr::to_str) {
        Some("native") => {
            let destination = args
                .next()
                .map_or_else(|| workbench.to_owned(), PathBuf::from);
            if args.next().is_some() {
                return Err(USAGE.into());
            }
            build.native(&destination, false)?;
            // Package builds have a separate post-success hook. A standalone
            // developer build may maintain its own cache, never the output path.
            #[cfg(target_os = "macos")]
            if destination == workbench
                && env::var_os("ARACHNE_DEV_CLEAN").as_deref() != Some(OsStr::new("0"))
            {
                let _ = Command::new("/usr/bin/python3")
                    .args(["-I", "-B"])
                    .arg(workbench.join("scripts/dev-clean.py"))
                    .arg("--auto")
                    .stdout(process::Stdio::null())
                    .status();
            }
            Ok(())
        }
        Some("windows-x64") => {
            let destination = PathBuf::from(args.next().ok_or(USAGE)?);
            if args.next().is_some() {
                return Err(USAGE.into());
            }
            build.native(&destination, true)
        }
        Some("wasm") => {
            let name = args.next().ok_or(USAGE)?;
            let destination = args
                .next()
                .map_or_else(|| workbench.join("public"), PathBuf::from);
            if args.next().is_some() {
                return Err(USAGE.into());
            }
            if name == "all" {
                for kernel in KERNELS {
                    build.wasm(kernel, &destination)?;
                }
                return Ok(());
            }
            let kernel = KERNELS
                .into_iter()
                .find(|kernel| name == kernel.name)
                .ok_or(USAGE)?;
            build.wasm(kernel, &destination)
        }
        _ => Err(USAGE.into()),
    }
}

fn main() {
    if let Err(error) = execute(env::args_os().skip(1)) {
        eprintln!("{error}");
        process::exit(1);
    }
}
