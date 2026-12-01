# coding: utf-8
"""Render a frozen UV-color input with Cycles; no geometry/design writes."""
import json
from pathlib import Path
import bpy, sys

sys.path.insert(0,str(Path(__file__).resolve().parent))
from blender_fingerprint import uv_fingerprint
from blender_material_channels import apply_channels
from blender_material_graph import apply_material_graph
from blender_camera_framing import configure_render_camera
from blender_render_settings import apply_render_settings, effective_render_settings
from blender_cycles_devices import choose_cycles_device
from blender_render_lighting import apply_render_lighting
from blender_render_passes import configure_render_passes
from blender_render_visibility import apply_render_visibility
from blender_render_region import apply_render_region

cfg = json.loads(Path(sys.argv[sys.argv.index('--') + 1]).read_bytes())
out = Path(cfg['out'])
source = cfg['source']['reviewSource']
bpy.ops.wm.open_mainfile(filepath=source,load_ui=False)
scene=bpy.context.scene
lighting=apply_render_lighting(scene,cfg.get('renderLighting'))
hidden_objects=cfg.get('hiddenObjects',[])
render_visibility=apply_render_visibility(scene,cfg.get('renderVisibility'),hidden_objects)
before=uv_fingerprint(scene)
material=bpy.data.materials.get(cfg['source']['material'])
if material is None or not material.use_nodes:raise ValueError('Registered material has no shader graph')
bsdf=next((n for n in material.node_tree.nodes if n.type=='BSDF_PRINCIPLED'),None)
if bsdf is None:raise ValueError('Registered material has no Principled BSDF')
tex=material.node_tree.nodes.new('ShaderNodeTexImage');tex.image=bpy.data.images.load(cfg['color'],check_existing=False)
material.node_tree.links.new(tex.outputs['Color'],bsdf.inputs['Base Color'])
channel_report=apply_channels(material,bsdf,cfg.get('channels'))
node_material=apply_material_graph(material,cfg.get('nodeMaterial'))
settings=cfg['settings'];light_paths=apply_render_settings(scene,settings,cfg.get('renderAppearance'))
file_format=scene.render.image_settings.file_format
scene.render.filepath=str(out / cfg['primaryOutput'])
framing=configure_render_camera(scene,settings,cfg.get('renderOptics'))
if scene.camera is None:raise ValueError('No source or requested render camera')
region=apply_render_region(scene,cfg.get('renderRegion'))
passes=configure_render_passes(scene,settings.get('renderPasses'),out)
requested_device=settings.get('device','auto');fallback=None
device,devices,retry_gpu_failure=choose_cycles_device(scene,requested_device)
try:
    bpy.ops.render.render(write_still=True)
except Exception as e:
    if not retry_gpu_failure:
        raise
    fallback=str(e);device='CPU';devices=[];scene.cycles.device='CPU'
    bpy.ops.render.render(write_still=True)
effective=effective_render_settings(scene,light_paths)
if file_format=='OPEN_EXR':
    # Save the same render buffer with the scene's display transform for the UI.
    image=scene.render.image_settings
    image.file_format='PNG'
    image.color_depth='8'
    image.color_mode=effective['colorMode']
    image.color_management='FOLLOW_SCENE'
    bpy.data.images['Render Result'].save_render(str(out/'cycles.png'),scene=scene)
(out / 'scene-observed.json').write_text(json.dumps({
    'uv_before': before, 'uv_after': uv_fingerprint(scene),
    'frame': [scene.render.resolution_x, scene.render.resolution_y],
    'actual': {'channels': channel_report, 'engine': scene.render.engine, 'samples': scene.cycles.samples,
               'denoising': scene.cycles.use_denoising, 'device': device, 'devices': devices,
               'gpu_fallback': fallback, 'render_effective': effective, 'camera_framing': framing,
               'passes': passes, 'render_region': region, 'render_visibility': render_visibility,
               'nodeMaterial': node_material, 'lighting': lighting},
}), encoding='utf-8')
