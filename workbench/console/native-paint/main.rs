mod archive_json;
mod paint_archive;
mod restore_archive;
mod service_lock;
mod texture_pack;

use std::env::args_os;
use std::io::{self, Write};
use std::path::Path;
use std::process::ExitCode;

fn main() -> ExitCode {
    let args: Vec<_> = args_os().skip(1).collect();
    let result = match args.as_slice() {
        [version] if version == "--version" => {
            println!("arachne-paint-tools {}", env!("CARGO_PKG_VERSION"));
            Ok(())
        }
        [command, config] if command == "pack-textures" => texture_pack::pack_config(Path::new(config)),
        [command, config] if command == "pack-project" => paint_archive::pack_config(Path::new(config)),
        [command, archive, output] if command == "unpack-project" => restore_archive::unpack(Path::new(archive), Path::new(output)),
        [command, path] if command == "asset-thumbnail" => arachne_paint::asset_thumbnail(Path::new(path))
            .and_then(|png| io::stdout().lock().write_all(&png).map_err(Into::into)),
        [command, config] if command == "glb-maps" => arachne_paint::extract_glb_texture_maps(Path::new(config))
            .and_then(|names| serde_json::to_writer(io::stdout().lock(), &names).map_err(Into::into)),
        [command, baseline, digest, output] if command == "build-topology" => digest.to_str()
            .ok_or_else(|| "登记 GLB 指纹无效".into())
            .and_then(|digest| arachne_paint::write_registered_topology(Path::new(baseline), digest, Path::new(output))),
        [command, source, mode, output, color @ ..] if command == "extract-mesh-mask" && color.len() <= 1 => {
            let mode = mode.to_str().unwrap_or_default();
            let color = color.first().and_then(|value| value.to_str());
            arachne_paint::extract_mesh_mask(Path::new(source), mode, color).map_err(Into::into)
                .and_then(|png| std::fs::write(Path::new(output), png).map_err(Into::into))
        }
        [command, path] if command == "hold-service-lock" => service_lock::hold(Path::new(path)).map_err(Into::into),
        _ => Err(concat!("用法：arachne-paint-tools pack-textures|pack-project CONFIG、unpack-project ZIP OUTPUT、",
            "glb-maps CONFIG、asset-thumbnail PNG、build-topology GLB SHA256 OUTPUT、",
            "extract-mesh-mask PNG MODE OUTPUT [COLOR] 或 hold-service-lock PATH").into()),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}
