# coding: utf-8
"""Render a frozen UV-color input with Cycles; no geometry/design writes."""
import json
from pathlib import Path
import bpy, sys

sys.path.insert(0,str(Path(__file__).resolve().parent))
from blender_fingerprint import uv_fingerprint
from native_paint_library import cycles_rna_command
from blender_shader_nodes import read_blender_plan

cfg = json.loads(Path(sys.argv[sys.argv.index('--') + 1]).read_bytes())
out = Path(cfg['out'])
source = cfg['source']['reviewSource']
bpy.ops.wm.open_mainfile(filepath=source,load_ui=False)
scene=bpy.context.scene
lighting=cycles_rna_command(scene,'lighting',cfg.get('renderLighting'))
hidden_objects=cfg.get('hiddenObjects',[])
render_visibility=cycles_rna_command(scene,'visibility',{'overrides':cfg.get('renderVisibility'),'hidden':hidden_objects})
before=uv_fingerprint(scene)
material=bpy.data.materials.get(cfg['source']['material'])
channel_report,node_material=cycles_rna_command(material,'material',{
    'color':cfg['color'],'channels':cfg.get('channels'),'nodeMaterial':cfg.get('nodeMaterial'),
})
settings=cfg['settings']
cycles_rna_command(scene,'settings',{'settings':settings,'appearance':cfg.get('renderAppearance'),'preview':False})
scene.render.filepath=str(out / cfg['primaryOutput'])
framing=cycles_rna_command(scene,'camera',{'settings':settings,'optics':cfg.get('renderOptics'),'reuse':False})
if scene.camera is None:raise ValueError('No source or requested render camera')
region=cycles_rna_command(scene,'region',cfg.get('renderRegion'))
passes=cycles_rna_command(scene,'outputPasses',{'selected':settings.get('renderPasses'),'directory':str(out)})
requested_device=settings.get('device','auto');fallback=None
device,devices,retry_gpu_failure=cycles_rna_command(scene,requested_device)
try:
    bpy.ops.render.render(write_still=True)
except Exception as e:
    if not retry_gpu_failure:
        raise
    fallback=str(e);device='CPU';devices=[];scene.cycles.device='CPU'
    bpy.ops.render.render(write_still=True)
observed=cycles_rna_command(scene,'observe')
preview=observed['preview']
if preview:
    # Save the same render buffer with the scene's display transform for the UI.
    bpy.data.images['Render Result'].save_render(str(out/preview),scene=scene)
read_blender_plan('arachne_write_cycles_observation_v1', {'out':str(out), 'observation':{
    'uv_before': before, 'uv_after': uv_fingerprint(scene),
    'frame': [scene.render.resolution_x, scene.render.resolution_y],
    'actual': {'channels': channel_report, 'engine': scene.render.engine, 'samples': scene.cycles.samples,
               'denoising': scene.cycles.use_denoising, 'device': device, 'devices': devices,
               'gpu_fallback': fallback, 'render_effective': observed['effective'], 'camera_framing': framing,
               'passes': passes, 'render_region': region, 'render_visibility': render_visibility,
               'nodeMaterial': node_material, 'lighting': lighting},
}})
