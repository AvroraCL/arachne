use arachne_paint::capacity;
mod aep;
#[cfg(feature = "mmd")]
mod mmd;
mod icc_profiles;
mod local_workbench;
mod material_delta;
mod mesh_delete;
mod mesh_surface;
mod mesh_cut;
mod mesh_intersect;
mod mesh_weld;
mod solidify;
mod uv_relax;
mod model_build_request;
mod multipart_upload;
mod native_runtime;
use arachne_paint::oidn;
mod owned_worker;
mod release_supervisor;
mod release_zip;
mod render_inputs;
mod resource_device;
#[cfg(target_os = "macos")]
mod metalfx;
mod service_lock;
mod upload_body;

use arachne_paint::{
    file_checks, paint_archive, path_trace_publish, personal_library_files, personal_library_index,
    project_fork, restore_archive,
};
use std::env::args_os;
use std::io::{self, Read, Write};
use std::path::Path;
use std::process::ExitCode;

fn watch_owner() {
    std::thread::spawn(|| {
        let _ = io::stdin().lock().read(&mut [0]);
        std::process::exit(3);
    });
}

fn main() -> ExitCode {
    let args: Vec<_> = args_os().skip(1).collect();
    let worker = match args.as_slice() {
        [command, program, request, arguments @ ..] if command == "aep-run" =>
            Some(owned_worker::run_plugin(program, Path::new(request), arguments).map_err(Into::into)),
        [command, log, topology @ ..]
            if command == "run-viewport-topology" && topology.len() == 3 =>
        {
            Some(owned_worker::run_native_viewport_topology(
                Path::new(log),
                topology,
            ))
        }
        [command, executable, arguments @ ..] if command == "run-owned" => {
            Some(owned_worker::run(None, executable, arguments).map_err(Into::into))
        }
        [command, lock, executable, arguments @ ..] if command == "run-owned-geometry" => Some(
            owned_worker::run(Some(Path::new(lock)), executable, arguments).map_err(Into::into),
        ),
        _ => None,
    };
    if let Some(result) = worker {
        return result.unwrap_or_else(|error| {
            eprintln!("无法运行工作进程：{error}");
            ExitCode::FAILURE
        });
    }
    let result = match args.as_slice() {
        [command, first, rest @ ..] if command == "render-compose" && rest.len() <= 1 =>
            arachne_paint::render_compositor::run(Path::new(first), rest.first().map(Path::new)),
        [command] if command == "resource-device" => {
            println!("{}", resource_device::report());
            Ok(())
        }
        [command] if command == "model-surface" => mesh_surface::run(),
        [command] if command == "mesh-cut" => mesh_cut::run(),
        #[cfg(feature = "mmd")]
        [command, directory, index, ext] if command == "mmd-texture" =>
            mmd::texture(Path::new(directory), index.to_str().unwrap_or(""), ext.to_str().unwrap_or("")),
        #[cfg(feature = "mmd")]
        [command, directory] if command == "mmd-import" => mmd::run(Path::new(directory)),
        [command] if command == "aep" => aep::run(),
        [command, input, output, width, height] if command == "aep-frame" =>
            aep::frame::publish(Path::new(input), Path::new(output), width, height),
        [command, input, output] if command == "edit-project-parts" =>
            arachne_paint::part_edit::run(Path::new(input), Path::new(output), io::stdin().lock(), io::stdout().lock()),
        [command] if command == "release-workbench" => release_supervisor::run(),
        [command, folders @ ..] if command == "list-installed-icc" && folders.len() % 2 == 0 =>
            arachne_paint::list_installed_profiles(folders, io::stdout().lock()).map_err(Into::into),
        [command, path] if command == "read-installed-icc" => {
            match arachne_paint::read_installed_profile(Path::new(path)) {
                Ok(Some(bytes)) => io::stdout().lock().write_all(&bytes).map_err(Into::into),
                Ok(None) => return ExitCode::from(4),
                Err(error) => Err(error.into()),
            }
        }
        [command] if command == "mesh-intersect" => mesh_intersect::run(io::stdin().lock(), io::BufWriter::new(io::stdout().lock())),
        [command] if command == "mesh-delete" => mesh_delete::run(io::stdin().lock(), io::BufWriter::new(io::stdout().lock())),
        [command] if command == "mesh-assembly" => arachne_paint::object_edit::run(io::stdin().lock(), io::BufWriter::new(io::stdout().lock())),
        [command] if command == "uv-relax" => uv_relax::run(io::stdin().lock(), io::BufWriter::new(io::stdout().lock())),
        [command] if command == "mesh-solidify" => solidify::run(io::stdin().lock(), io::BufWriter::new(io::stdout().lock())),
        [command] if command == "mesh-weld" => mesh_weld::run(io::stdin().lock(), io::BufWriter::new(io::stdout().lock())),
        [command] if command == "mesh-weld-batch" => mesh_weld::run_batch(io::stdin().lock(), io::BufWriter::new(io::stdout().lock())),
        [command] if command == "verify-files" => file_checks::verify(io::stdin().lock(), io::stdout().lock()),
        [command] if command == "prepare-path-trace-input" =>
            arachne_paint::prepare_path_trace_input(io::stdin().lock(), io::stdout().lock()),
        #[cfg(target_os = "macos")]
        [command] if command == "metalfx-stream" => metalfx::run(),
        [command] if command == "serve-render-inputs" => render_inputs::run(),
        [command] if command == "publish-path-trace-output" =>
            path_trace_publish::run(io::stdin().lock(), io::stdout().lock()),
        [command,output] if command=="trace-frame"=>arachne_paint::trace_frame(io::stdin().lock(),Path::new(output)),
        [command] if command == "gpu-fields" => arachne_paint::gpu_fields(io::stdin().lock(), io::stdout().lock()),
        [command] if command == "paint-bake-files" => file_checks::paint_bake_files(io::stdin().lock(), io::stdout().lock()),
        [command, file] if command == "file-sha256" => {
            match arachne_paint::file_hash::file_sha256(Path::new(file)) {
                Ok(digest) => writeln!(io::stdout().lock(), "{digest}").map_err(Into::into),
                Err(error) if error.kind() == io::ErrorKind::NotFound => return ExitCode::from(4),
                Err(error) => Err(error.into()),
            }
        }
        [command] if command == "bind-model-file" =>
            arachne_paint::write_bound_model(io::stdin().lock(), io::BufWriter::new(io::stdout().lock())),
        [command, file] if command == "read-model-metadata" =>
            arachne_paint::write_model_metadata(Path::new(file), io::BufWriter::new(io::stdout().lock())),
        [command, file, source] if command == "inspect-render-scene" =>
            arachne_paint::write_render_scene_info(Path::new(file), source.to_str().unwrap_or_default(), io::BufWriter::new(io::stdout().lock())),
        [command, file, source] if command == "verify-registered-viewport" =>
            arachne_paint::write_registered_viewport(Path::new(file), source.to_str().unwrap_or_default(), None, io::BufWriter::new(io::stdout().lock())),
        [command, file, source, option] if command == "verify-registered-viewport" && option == "--render-visibility" => (|| {
            let flags = serde_json::from_reader(io::stdin().lock())?;
            arachne_paint::write_registered_viewport(Path::new(file), source.to_str().unwrap_or_default(), Some(flags), io::BufWriter::new(io::stdout().lock()))
        })(),
        [command] if command == "personal-library-files" =>
            personal_library_files::run(io::stdin().lock(), io::stdout().lock()),
        [command] if command == "personal-library-index" =>
            personal_library_index::run(io::stdin().lock(), io::stdout().lock()),
        [command] if command == "image-preview" =>
            arachne_paint::write_document_preview(io::stdin().lock(), io::BufWriter::new(io::stdout().lock())),
        [command, folder] if command == "prepare-image-asset" =>
            arachne_paint::prepare_document_asset(io::stdin().lock(), Path::new(folder))
                .and_then(|asset| serde_json::to_writer(io::stdout().lock(), &asset).map_err(Into::into)),
        [command] if command == "image-preview-worker" =>
            arachne_paint::run_document_previews(io::stdin().lock(), io::BufWriter::new(io::stdout().lock())),
        [command] if command == "verify-dds" =>
            arachne_paint::ProofViews::verify_dds(io::stdin().lock())
                .and_then(|v|serde_json::to_writer(io::stdout().lock(),&v).map_err(Into::into)),
        [command] if command == "texture-export" =>
            arachne_paint::export_texture(io::stdin().lock(), io::BufWriter::new(io::stdout().lock())),
        [command] if command == "material-preview" =>
            arachne_paint::write_material_preview(io::stdin().lock(), io::BufWriter::new(io::stdout().lock())),
        [command, encoding, delta] if command == "material-preview" && encoding == "--gzip" && delta == "--xor" =>
            material_delta::run(io::stdin().lock(), io::BufWriter::new(io::stdout().lock())),
        [command, encoding] if command == "material-preview" && encoding == "--gzip" => (|| {
            let output = io::BufWriter::new(io::stdout().lock());
            let mut gzip = flate2::write::GzEncoder::new(output, flate2::Compression::new(3));
            arachne_paint::write_material_preview(io::stdin().lock(), &mut gzip)?;
            gzip.finish()?.flush()?;
            Ok(())
        })(),
        [command] if command == "material-preview-worker" =>
            arachne_paint::run_material_previews(io::stdin().lock(), io::BufWriter::new(io::stdout().lock())),
        [command] if command == "live-input-worker" =>
            arachne_paint::serve_live_inputs(io::stdin().lock(), io::BufWriter::new(io::stdout().lock())),
        [command] if command == "image-export" =>
            arachne_paint::write_document_export(io::stdin().lock(), io::BufWriter::new(io::stdout().lock())),
        [command] if command == "image-selection" =>
            arachne_paint::write_selection_reply(io::stdin().lock(), io::BufWriter::new(io::stdout().lock())),
        [command, folder] if command == "prepare-image-selection" =>
            arachne_paint::prepare_selection_asset(io::stdin().lock(), Path::new(folder), io::stdout().lock()),
        [command, folder] if command == "prepare-composed-selection" =>
            arachne_paint::prepare_document_selection(io::stdin().lock(), Path::new(folder), io::stdout().lock()),
        [command] if command == "image-selection-preview" =>
            arachne_paint::write_selection_preview(io::stdin().lock(), io::BufWriter::new(io::stdout().lock())),
        [command, kernel] if command == "workbench-version" => {
            native_runtime::check(Path::new(kernel), std::iter::empty()).map(|()| {
                println!("{}", serde_json::json!({
                    "version": local_workbench::app_version(),
                    "api": arachne_paint::WORKBENCH_API,
                }));
            })
        }
        [command, kernel, required @ ..] if command == "check-runtime" => {
            native_runtime::check(Path::new(kernel), required.iter().map(Path::new))
        }
        [version] if version == "--version" => {
            println!("arachne-paint-tools {}", local_workbench::app_version());
            Ok(())
        }
        [command, request] if command == "link-geometry" => arachne_paint::link_geometry(Path::new(request)),
        [command, request] if command == "pack-path-trace-artifacts" =>
            request.to_str().ok_or("渲染输出路径无效".into())
                .and_then(arachne_paint::pack_path_trace_artifacts)
                .and_then(|artifacts| serde_json::to_writer(io::stdout().lock(), &artifacts).map_err(Into::into)),
        [command, input, config, output @ ..] if command == "check-render-exr" && output.len() <= 1 =>
            arachne_paint::check_render_exr(Path::new(input),config.to_str().unwrap_or_default(),output.first().map(Path::new))
                .and_then(|result| serde_json::to_writer(io::stdout().lock(),&result).map_err(Into::into)),
        [command, scanlines, output, width, height, depth, space] if command == "pack-render-png" => (|| {
            let [width, height] = [width, height].map(|axis| axis.to_str().unwrap_or_default().parse::<u32>());
            arachne_paint::write_render_png(Path::new(scanlines), Path::new(output), [width?, height?],
                depth.to_str().unwrap_or_default().parse()?, space.to_str().unwrap_or_default())
                .and_then(|sha256| writeln!(io::stdout().lock(), "{sha256}").map_err(Into::into))
        })(),
        [command, config] if command == "pack-workbench-project" =>
            paint_archive::pack_project(Path::new(config))
                .and_then(|summary| {
                    writeln!(io::stdout().lock(), "ARACHNE_ARCHIVE_RESULT {}", serde_json::to_string(&summary)?)?;
                    Ok(())
                }),
        [command, config] if command == "export-baked-glb" =>
            arachne_paint::export_baked_glb(Path::new(config))
                .and_then(|summary| {
                    writeln!(io::stdout().lock(), "ARACHNE_GLB_EXPORT {}", serde_json::to_string(&summary)?)?;
                    Ok(())
                }),
        [command, config] if command == "paint-glb" => arachne_paint::export_paint_glb(Path::new(config)),
        [command, config, flags @ ..] if command == "model-glb"
            && (flags.is_empty() || (flags.len() == 1 && flags[0] == "--owned")) => {
            if !flags.is_empty() { watch_owner(); }
            arachne_paint::export_model_glb(Path::new(config))
        }
        [command, config] if command == "bake-material-fills" => arachne_paint::bake_material_fills(Path::new(config)),
        [command, file, max_bytes] if command == "stage-raw-upload" => (|| {
            upload_body::stage_file(
                Path::new(file),
                max_bytes.to_str().unwrap_or_default().parse()?,
                io::stdin().lock(),
                io::stdout().lock(),
            )
        })(),
        [command, directory, content_type, kind, limit, max_bytes] if command == "stage-multipart-upload" => (|| {
            multipart_upload::run(
                Path::new(directory),
                content_type.to_str().unwrap_or_default(),
                kind.to_str().unwrap_or_default(),
                limit.to_str().unwrap_or_default().parse()?,
                max_bytes.to_str().unwrap_or_default().parse()?,
                &mut io::stdin(),
                io::stdout().lock(),
            )
        })(),
        [command, directory, family @ ..] if command == "generate-icc-profiles" && family.len() <= 1 =>
            icc_profiles::generate(Path::new(directory), family.first().map_or("all", |value| value.to_str().unwrap_or_default())),
        [command, archive] if command == "inspect-archive" =>
            restore_archive::inspect(Path::new(archive), io::stdout().lock()),
        [command, archive, staging, projects] if command == "prepare-archive-restore" =>
            restore_archive::prepare(Path::new(archive), Path::new(staging), Path::new(projects),
                io::stdin().lock(), io::BufWriter::new(io::stdout().lock())),
        [command, data, staging] if command == "install-archive-registration" =>
            restore_archive::install_registration(Path::new(data), Path::new(staging), io::stdin().lock(), io::stdout().lock()),
        [command, folder, input] if command == "describe-glb-registration" =>
            arachne_paint::write_glb_description(Path::new(folder), Path::new(input), io::BufWriter::new(io::stdout().lock())),
        [command, folder, input, id] if command == "describe-glb-project" =>
            arachne_paint::write_glb_project(Path::new(folder), Path::new(input), id.to_str().unwrap_or_default(), io::BufWriter::new(io::stdout().lock())),
        [command, data] if command == "recover-registered-model" =>
            arachne_paint::recover_registered_model(Path::new(data), io::stdin().lock(), io::stdout().lock()),
        [command, data, staging] if command == "install-glb-registration" =>
            arachne_paint::install_glb_registration(Path::new(data), Path::new(staging), io::stdout().lock()),
        [command, data, kind, name, flag] if command == "register-primitive" && flag == "--owned" => {
            watch_owner();
            arachne_paint::register_primitive(
                Path::new(data), kind.to_str().unwrap_or_default(), name.to_str().unwrap_or_default(), io::stdout().lock())
        }
        [command, config, flag] if command == "import-model-registration" && flag == "--owned" => {
            watch_owner();
            arachne_paint::prepare_model_import(Path::new(config), io::BufWriter::new(io::stdout().lock()))
        }
        [command, config, flag] if command == "update-model-registration" && flag == "--owned" => {
            watch_owner();
            arachne_paint::prepare_glb_update(Path::new(config), io::BufWriter::new(io::stdout().lock()))
        }
        [command, output, count] if command == "pack-drawing-boards" =>
            arachne_paint::board_archive::pack(Path::new(output), count.to_str().unwrap_or_default()),
        [command, archive, output] if command == "unpack-release" => release_zip::extract(Path::new(archive), Path::new(output)),
        [command, directory, archive] if command == "pack-release" => release_zip::pack(Path::new(directory), Path::new(archive)),
        [command, png, ico] if command == "release-ico" => arachne_paint::write_release_ico(Path::new(png), Path::new(ico)),
        [command, png, ico, flag] if command == "release-ico" && flag == "--desktop" =>
            arachne_paint::write_desktop_ico(Path::new(png), Path::new(ico)),
        [command, style, fallback, primary, previous @ ..] if command == "prepare-text-asset"
            && matches!(previous.len(), 0 | 2) => {
            let anchor = match previous {
                [flag, path] if flag == "--anchor" => Some(Path::new(path)),
                _ => None,
            };
            let previous = match previous {
                [file, digest] if anchor.is_none() => Some((Path::new(file), digest.to_str().unwrap_or_default())),
                _ => None,
            };
            arachne_paint::prepare_text_asset(Path::new(style), Path::new(fallback), Path::new(primary), previous, anchor)
                .and_then(|prepared| {
                    let result = match prepared {
                        Some(result) => result,
                        None => serde_json::json!({"reusePrevious":true}),
                    };
                    serde_json::to_writer(io::stdout().lock(), &result).map_err(Into::into)
                })
        }
        [command, style, fallback, output, primary] if command == "text-asset" =>
            arachne_paint::write_text_asset(Path::new(style),Path::new(fallback),Path::new(primary),Path::new(output))
                .and_then(|origin| serde_json::to_writer(io::stdout().lock(), &origin).map_err(Into::into)),
        [command] if command == "studio-bounds" => (|| {
            let request = serde_json::from_reader(io::stdin().lock())?;
            let bounds = arachne_paint::ProofViews::open(&request)?.studio_bounds()?;
            serde_json::to_writer(io::stdout().lock(), &bounds).map_err(Into::into)
        })(),
        [command] if command == "text-uv-axes" => (|| {
            let request = serde_json::from_reader(io::stdin().lock())?;
            let axes = arachne_paint::ProofViews::text_axes(&request)?;
            serde_json::to_writer(io::stdout().lock(), &axes).map_err(Into::into)
        })(),
        [command] if command == "uv-panels" => (|| {
            let request: serde_json::Value = serde_json::from_reader(io::stdin().lock())?;
            let slot = request["slot"].as_str().ok_or("缺少材质槽")?;
            let regions: Vec<[f64; 4]> = serde_json::from_value(request["regions"].clone())?;
            let limit: usize = serde_json::from_value(request["limit"].clone())?;
            let view = arachne_paint::ProofViews::open(&request)?;
            let mut measures = view.panels(slot, &regions, limit)?;
            if let Some(axis)=request["mirror"].as_str(){
                if regions.len()!=1{return Err("请选一块平面做镜像".into());}
                measures["opposite"]=view.opposite(slot,&measures["regions"][0],axis)?;
            }
            serde_json::to_writer(io::stdout().lock(), &measures).map_err(Into::into)
        })(),
        [command] if command == "uv-pick" =>
            arachne_paint::serve_uv_picks(io::stdin().lock(), io::BufWriter::new(io::stdout().lock())),
        [command, cache, material, hash @ ..] if command == "uv-guide" && hash.len() <= 1 => {
            let mut output = io::BufWriter::new(io::stdout().lock());
            arachne_paint::write_uv_guide(Path::new(cache), material.to_str().unwrap_or_default(), hash.first().and_then(|value| value.to_str()), &mut output)
                .and_then(|()| output.flush().map_err(Into::into))
        }
        [command, output] if command == "demo-glb" => arachne_paint::write_demo_glb(Path::new(output)),
        [command, directory, updated] if command == "seed-native-demo" =>
            arachne_paint::native_demo_template(Path::new(directory), updated.to_str().unwrap_or_default(), io::stdout().lock()),
        [command, directory, workspace, updated] if command == "stage-release-demo" =>
            arachne_paint::stage_release_demo(Path::new(directory), Path::new(workspace), updated.to_str().unwrap_or_default(), io::stdout().lock()),
        [command, directory, data] if command == "install-release-demo" =>
            arachne_paint::install_release_demo(Path::new(directory), Path::new(data), io::stdout().lock()),
        [command,kind,name,segments,scale] if command=="sized-primitive-glb" => {
            let mut output=io::BufWriter::new(io::stdout().lock());
            arachne_paint::write_sized_primitive(kind.to_str().unwrap_or_default(),name.to_str().unwrap_or_default(),
                segments.to_string_lossy().parse().unwrap_or(0),scale.to_string_lossy().parse().unwrap_or(0.),&mut output)
                .and_then(|()| output.flush().map_err(Into::into))
        }
        [command, kind, name, mode] if command == "primitive-glb" && mode == "--metric-uv" => {
            let mut output = io::BufWriter::new(io::stdout().lock());
            arachne_paint::write_editor_primitive_glb(kind.to_str().unwrap_or_default(), name.to_str().unwrap_or_default(), &mut output)
                .and_then(|()| output.flush().map_err(Into::into))
        }
        [command, kind, name] if command == "primitive-glb" => {
            let mut output = io::BufWriter::new(io::stdout().lock());
            arachne_paint::write_primitive_glb(kind.to_str().unwrap_or_default(), name.to_str().unwrap_or_default(), &mut output)
                .and_then(|()| output.flush().map_err(Into::into))
        }
        [command, path] if command == "asset-thumbnail" => arachne_paint::asset_thumbnail(Path::new(path))
            .and_then(|png| io::stdout().lock().write_all(&png).map_err(Into::into)),
        [command, path, mode, side] if command == "asset-thumbnail" && mode == "--color" =>
            arachne_paint::asset_color_page(Path::new(path), side.to_str().and_then(|s| s.parse().ok()).unwrap_or(0))
                .and_then(|png| io::stdout().lock().write_all(&png).map_err(Into::into)),
        [command, path, mode] if command == "asset-thumbnail" && mode == "--rgb" =>
            arachne_paint::asset_rgb_thumbnail(Path::new(path))
                .and_then(|png| io::stdout().lock().write_all(&png).map_err(Into::into)),
        [command, path, mode] if command == "asset-thumbnail" && mode == "--red" =>
            arachne_paint::asset_red_thumbnail(Path::new(path))
                .and_then(|png| io::stdout().lock().write_all(&png).map_err(Into::into)),
        [command, path] if command == "font-metadata" => arachne_paint::write_font_metadata(Path::new(path), io::stdout().lock()),
        [command, folder, name] if command == "prepare-font-upload" =>
            arachne_paint::asset_png::prepare_font_upload(
                io::stdin().lock(), Path::new(folder), name.to_str().unwrap_or_default(), io::stdout().lock(),
            ),
        [command, config] if command == "glb-maps" => arachne_paint::extract_glb_texture_maps(Path::new(config))
            .and_then(|names| serde_json::to_writer(io::stdout().lock(), &names).map_err(Into::into)),
        [command, config] if command == "glb-slot-maps" => arachne_paint::seed_glb_slot_maps(Path::new(config))
            .and_then(|maps| serde_json::to_writer(io::stdout().lock(), &maps).map_err(Into::into)),
        [command, config, flags @ ..] if command == "glb-register"
            && (flags.is_empty() || (flags.len() == 1 && flags[0] == "--owned")) => {
            if !flags.is_empty() { watch_owner(); }
            arachne_paint::register_glb(Path::new(config))
                .and_then(|paint| serde_json::to_writer(io::stdout().lock(), &paint).map_err(Into::into))
        }
        [command, config, flags @ ..] if command == "gltf-embed"
            && (flags.is_empty() || (flags.len() == 1 && flags[0] == "--owned")) => {
            if !flags.is_empty() { watch_owner(); }
            arachne_paint::embed_gltf(Path::new(config))
        }
        [command, config, flags @ ..] if command == "obj-import"
            && (flags.is_empty() || (flags.len() == 1 && flags[0] == "--owned")) => {
            if !flags.is_empty() { watch_owner(); }
            arachne_paint::import_obj(Path::new(config)).and_then(|slot| {
                serde_json::to_writer(io::stdout().lock(), &serde_json::json!({"material":slot})).map_err(Into::into)
            })
        }
        [command, config, flag] if command == "prepare-uv-tile" && flag == "--owned" => {
            watch_owner();
            arachne_paint::prepare_uv_tile(Path::new(config))
                .and_then(|assets| serde_json::to_writer(io::stdout().lock(), &assets).map_err(Into::into))
        }
        [command, config, flag] if command == "prepare-material-maps" && flag == "--owned" => {
            watch_owner();
            arachne_paint::prepare_material_maps(Path::new(config))
                .and_then(|assets| serde_json::to_writer(io::stdout().lock(), &assets).map_err(Into::into))
        }
        [command, dir, kind, working] if command == "layers-read" || command == "layers-composite" => {
            arachne_paint::layered::import(Path::new(dir),kind.to_str().unwrap_or_default(),working.to_str().unwrap_or_default(),command=="layers-composite")
                .map_err(|error|format!("无法导入分层图像，{error}").into())
                .and_then(|reason|serde_json::to_writer(io::stdout().lock(),&serde_json::json!({"compositeOption":reason})).map_err(Into::into))
        }
        [command, dir, kind, target, option] if command == "layers-write" && option == "--keep-placed" => {
            arachne_paint::layered::export_copy(Path::new(dir),kind.to_str().unwrap_or_default(),io::stdin().lock(),target.to_str().unwrap_or_default(),true)
                .map_err(|error|format!("无法导出分层图像，{error}").into())
                .and_then(|count|serde_json::to_writer(io::stdout().lock(),&serde_json::json!({"keptPlaced":count})).map_err(Into::into))
        }
        // Explicit profile requests must not silently fall back to sRGB on
        // older native helpers that only accept the three-argument form.
        [command, dir, kind, target] if command == "layers-write" => {
            arachne_paint::layered::export_rgb(Path::new(dir),kind.to_str().unwrap_or_default(),io::stdin().lock(),target.to_str().unwrap_or_default())
                .map_err(|error|format!("无法导出分层图像，{error}").into())
                .and_then(|()|io::stdout().write_all(b"{}").map_err(Into::into))
        }
        [command, dir, kind] if command == "layers-write" => {
            arachne_paint::layered::export(Path::new(dir),kind.to_str().unwrap_or_default(),io::stdin().lock())
                .map_err(|error|format!("无法导出分层图像，{error}").into())
                .and_then(|()|io::stdout().write_all(b"{}").map_err(Into::into))
        }
        [command, config] if command == "prepare-render-passes" => {
            arachne_paint::render_compositor::drawing::prepare(Path::new(config))
                .and_then(|photos| serde_json::to_writer(io::stdout().lock(), &photos).map_err(Into::into))
        }
        [command, config] if command == "prepare-render-photo" => {
            arachne_paint::prepare_render_photo(Path::new(config))
                .and_then(|photos| serde_json::to_writer(io::stdout().lock(), &photos).map_err(Into::into))
        }
        [command, config, length] if command == "prepare-document-photo" || command == "prepare-binary-photo" => {
            length.to_str().and_then(|length| length.parse().ok())
                .ok_or_else(|| "图像上传长度无效".into())
                .and_then(|length| if command == "prepare-binary-photo" {
                    arachne_paint::prepare_binary_document_photo(Path::new(config), length, io::stdin().lock())
                } else {
                    arachne_paint::prepare_document_photo(Path::new(config), length, io::stdin().lock())
                })
                .and_then(|photos| serde_json::to_writer(io::stdout().lock(), &photos).map_err(Into::into))
        }
        [command, scratch, flag] if flag == "--drawing" && (command == "prepare-png-upload" || command == "prepare-binary-png") => {
            arachne_paint::asset_png::prepare_drawing_png(io::stdin().lock(), Path::new(scratch), command == "prepare-binary-png")
                .and_then(|asset| serde_json::to_writer(io::stdout().lock(), &asset).map_err(Into::into))
        }
        [command, scratch] if command == "prepare-png-upload" => {
            arachne_paint::asset_png::prepare_png_upload(io::stdin().lock(), Path::new(scratch))
                .and_then(|asset| serde_json::to_writer(io::stdout().lock(), &asset).map_err(Into::into))
        }
        [command, scratch] if command == "prepare-svg-png" => {
            arachne_paint::asset_png::prepare_svg_png(io::stdin().lock(), Path::new(scratch))
                .and_then(|asset| serde_json::to_writer(io::stdout().lock(), &asset).map_err(Into::into))
        }
        [command, scratch] if command == "prepare-binary-png" => {
            arachne_paint::asset_png::prepare_binary_png(io::stdin().lock(), Path::new(scratch))
                .and_then(|asset| serde_json::to_writer(io::stdout().lock(), &asset).map_err(Into::into))
        }
        [command, file] if command == "prepare-icc-upload" =>
            arachne_paint::prepare_profile_upload(io::stdin().lock(), Path::new(file))
                .and_then(|header| serde_json::to_writer(io::stdout().lock(), &header).map_err(Into::into)),
        [command, config, flags @ ..] if (command == "material-images" || command == "document-photo")
            && (flags.is_empty() || (flags.len() == 1 && flags[0] == "--owned")) => {
            if !flags.is_empty() { watch_owner(); }
            let normalize = if command == "material-images" { arachne_paint::normalize_material_images }
                else { arachne_paint::normalize_document_photo };
            normalize(Path::new(config))
                .and_then(|paths| serde_json::to_writer(io::stdout().lock(), &paths).map_err(Into::into))
        }
        [command, config, flags @ ..] if command == "glb-surface"
            && (flags.is_empty() || (flags.len() == 1 && flags[0] == "--owned")) => {
            if !flags.is_empty() { watch_owner(); }
            arachne_paint::rebuild_glb_surface(Path::new(config))
        }
        [command, config, flag] if command == "prepare-source-mark" && flag == "--owned" => {
            watch_owner();
            arachne_paint::prepare_source_material_mark(Path::new(config))
                .and_then(|asset| serde_json::to_writer(io::stdout().lock(), &asset).map_err(Into::into))
        }
        [command, config, flags @ ..] if command == "source-mark"
            && (flags.is_empty() || (flags.len() == 1 && flags[0] == "--owned")) => {
            if !flags.is_empty() { watch_owner(); }
            arachne_paint::project_source_material_mark(Path::new(config))
        }
        [command, folder, flag] if command == "prepare-mesh-operation" && flag == "--owned" => {
            watch_owner();
            arachne_paint::prepare_mesh_operation(Path::new(folder), io::stdout().lock())
        }
        [command, folder, flags @ ..] if (command == "mesh-bake" || command == "mesh-normal")
            && (flags.is_empty() || (flags.len() == 1 && flags[0] == "--owned")) => {
            if !flags.is_empty() { watch_owner(); }
            if command == "mesh-normal" { arachne_paint::bake_mesh_normal(Path::new(folder)) }
            else { arachne_paint::bake_mesh_maps(Path::new(folder)) }
        }
        [command, baseline, digest, output] if command == "build-topology" => digest.to_str()
            .ok_or_else(|| "登记 GLB 指纹无效".into())
            .and_then(|digest| arachne_paint::write_registered_topology(Path::new(baseline), digest, Path::new(output))),
        [command, source, mode, output, color @ ..] if command == "extract-mesh-mask" && color.len() <= 1 => {
            let mode = mode.to_str().unwrap_or_default();
            let color = color.first().and_then(|value| value.to_str());
            arachne_paint::extract_mesh_mask(Path::new(source), mode, color).map_err(Into::into)
                .and_then(|png| std::fs::write(Path::new(output), png).map_err(Into::into))
        }
        [command, folder] if command == "project-fork" =>
            project_fork::run(Path::new(folder), io::stdin().lock(), io::stdout().lock()).map_err(Into::into),
        [command, data] if command == "model-build-request" =>
            model_build_request::run(Path::new(data), io::stdin().lock(), io::stdout().lock()).map_err(Into::into),
        [command, data, workspace, id] if command == "material-command" => (|| {
            let request = serde_json::from_reader(io::stdin().lock())?;
            let (request, updated): (arachne_paint::material_command::Request, String) = request;
            let layout = arachne_project_transaction::workspace_layout(Path::new(workspace))?;
            let reply = arachne_paint::material_command::execute(Path::new(data), id.to_str().ok_or("无效工程 ID")?,
                &layout, request, &updated);
            serde_json::to_writer(io::stdout().lock(), &reply)?;
            Ok(())
        })(),
        [command, folder] if command == "project-storage" =>
            arachne_project_transaction::run(Path::new(folder)).map_err(Into::into),
        [command] if command == "project-storage-worker" =>
            arachne_project_transaction::run_worker().map_err(Into::into),
        [command, data, pid, url, api] if command == "claim-service-profile" => {
            match pid.to_str().and_then(|pid| pid.parse().ok()).zip(url.to_str()) {
                Some((pid, url)) => service_lock::claim(Path::new(data), pid, url, api),
                None => Err("控制台进程或地址无效".into()),
            }
        }
        _ => Err(concat!("用法：arachne-paint-tools pack-workbench-project|paint-glb|model-glb|prepare-archive-restore ZIP STAGING PROJECTS、install-archive-registration DATA STAGING、",
            "pack-release DIRECTORY ZIP、unpack-release ZIP DIRECTORY、release-ico PNG ICO、uv-guide CACHE MATERIAL [UV_SHA256]、uv-pick、verify-files、personal-library-files、personal-library-index、image-selection、image-selection-preview、check-runtime KERNEL [FILE ...]、",
            "demo-glb GLB、seed-native-demo CONSOLE TIMESTAMP、stage-release-demo CONSOLE WORKSPACE TIMESTAMP、install-release-demo CONSOLE DATA、primitive-glb KIND NAME、glb-register CONFIG、describe-glb-registration FOLDER INPUT、describe-glb-project FOLDER INPUT ID、install-glb-registration DATA STAGING、register-primitive DATA KIND NAME --owned、import-model-registration CONFIG --owned、gltf-embed CONFIG、obj-import CONFIG、glb-surface CONFIG、source-mark CONFIG、glb-maps CONFIG、asset-thumbnail PNG [--rgb|--red|--color EDGE]、build-topology GLB SHA256 OUTPUT、",
            "material-images|bake-material-fills|document-photo CONFIG、prepare-material-maps CONFIG --owned、prepare-document-photo CONFIG ENCODED_LENGTH、prepare-png-upload|prepare-svg-png|prepare-binary-png DIRECTORY、generate-icc-profiles DIRECTORY [FAMILY]、font-metadata TTF_OR_OTF、mesh-bake|mesh-normal FOLDER、extract-mesh-mask PNG MODE OUTPUT [COLOR] 、run-owned EXECUTABLE [ARGS ...]、run-owned-geometry LOCK EXECUTABLE [ARGS ...] 或 claim-service-profile DATA PID URL API").into()),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}
