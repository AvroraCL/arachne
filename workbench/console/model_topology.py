"""Export Blender vertex and polygon IDs alongside viewport geometry."""
from array import array
import json
import sys
from pathlib import Path

import bpy


def annotate(source, output):
    bpy.ops.wm.open_mainfile(filepath=str(source),load_ui=False)
    meshes = [obj for obj in bpy.context.scene.objects if obj.type=='MESH' and
              not obj.name.lower().startswith(('ground','floor','backdrop'))]
    if not meshes:
        raise ValueError('Source scene contains no model meshes')
    fallback = None
    for obj in meshes:
        for slot in obj.material_slots:
            if slot.material is None:
                if fallback is None:
                    fallback = bpy.data.materials.new('Unassigned viewport material')
                    fallback.use_nodes = True
                slot.material = fallback
    for mesh in {obj.data for obj in meshes}:
        if not mesh.polygons:
            continue
        for name, domain, count in (('_arachne_vertex','POINT',len(mesh.vertices)),
                                    ('_arachne_polygon','FACE',len(mesh.polygons))):
            attribute = mesh.attributes.new(name,'FLOAT',domain)
            attribute.data.foreach_set('value',array('f', range(count)))
    bpy.ops.object.select_all(action='DESELECT')
    for obj in meshes:
        obj.hide_set(False)
        obj.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    bpy.ops.export_scene.gltf(filepath=str(output),export_format='GLB',use_selection=True,
                              export_texcoords=True,export_normals=True,export_cameras=False,
                              export_lights=False,export_animations=False,export_apply=False,
                              export_attributes=True)


if __name__ == '__main__':
    config = json.loads(Path(sys.argv[sys.argv.index('--') + 1]).read_text(encoding='utf-8'))
    annotate(Path(config['source']), Path(config['annotated']))
