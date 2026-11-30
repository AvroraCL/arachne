import fs from 'node:fs/promises';
import path from 'node:path';

// These are the Python entry points and imports used by Blender in a release.
const consoleScripts=[
  'blend_migrate.py','blender_camera_framing.py','blender_cycles_devices.py','blender_cycles_progress.py',
  'blender_fingerprint.py','blender_material_channels.py','blender_material_graph.py','blender_mesh.py',
  'blender_render_lighting.py','blender_render_optics.py','blender_render_passes.py','blender_render_region.py',
  'blender_render_settings.py','blender_render_visibility.py','blender_shader_nodes.py','blender_uv.py','blender_viewport.py',
  'camera_framing.py','cycles_render.py','cycles_viewport_worker.py','model_topology.py',
  'native_paint_library.py','project_model.py','registration_cache_io.py','viewport_export.py'
];
const geometryScripts=['geometry.py','prepare_guides.py','projection_scope.py'];

export async function stageBlenderScripts(workspace){
  const source=path.resolve(import.meta.dirname,'..');
  for(const [directory,files] of [['console',consoleScripts],['tools',geometryScripts]]){
    const destination=path.join(workspace,'workbench',directory);
    await fs.mkdir(destination,{recursive:true});
    await Promise.all(files.map(file=>fs.copyFile(path.join(source,'..',directory,file),path.join(destination,file))));
  }
}
