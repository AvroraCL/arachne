mod paint_archive;
mod texture_pack;

use std::env::args_os;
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
        _ => Err("用法：arachne-paint-tools pack-textures|pack-project CONFIG".into()),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}
