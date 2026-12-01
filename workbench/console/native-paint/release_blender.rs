//! Stage the Blender adapters required for opening and rendering old projects.

use std::{fs, io, path::Path};

const SCRIPTS: &[&str] = &[
    "blend_migrate.py",
    "blender_camera_framing.py",
    "blender_cycles_devices.py",
    "blender_fingerprint.py",
    "blender_material_channels.py",
    "blender_material_graph.py",
    "blender_mesh.py",
    "blender_render_lighting.py",
    "blender_render_optics.py",
    "blender_render_passes.py",
    "blender_render_region.py",
    "blender_render_settings.py",
    "blender_render_visibility.py",
    "blender_shader_nodes.py",
    "blender_uv.py",
    "blender_viewport.py",
    "camera_framing.py",
    "cycles_render.py",
    "cycles_viewport_worker.py",
    "model_topology.py",
    "native_paint_library.py",
    "project_model.py",
    "viewport_export.py",
];

pub(crate) fn stage(console: &Path, workspace: &Path) -> io::Result<()> {
    let target = workspace.join("workbench/console");
    fs::create_dir_all(&target)?;
    for name in SCRIPTS {
        fs::copy(console.join(name), target.join(name)).map_err(|error| {
            io::Error::new(error.kind(), format!("无法打包 Blender 适配脚本 {name}：{error}"))
        })?;
    }
    Ok(())
}
