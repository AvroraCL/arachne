"""Apply the Rust demo recipe with Blender's native scene and image APIs."""
import json
from pathlib import Path
import sys

import bpy


def main(request):
    recipe = json.loads(request.read_bytes())
    out = request.parent
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    material = bpy.data.materials.new(recipe['material'])
    material.use_nodes = True
    shader = material.node_tree.nodes.get('Principled BSDF')
    shader.inputs['Base Color'].default_value = recipe['baseColor']
    shader.inputs['Roughness'].default_value = recipe['roughness']
    for spec in recipe['meshes']:
        name = spec['name']
        mesh = bpy.data.meshes.new(name)
        mesh.from_pydata(spec['vertices'], [], spec['faces'])
        mesh.materials.append(material)
        uv = mesh.uv_layers.new(name='UVMap')
        for i, coordinates in enumerate(spec['uv']):
            uv.data[i].uv = coordinates
        obj = bpy.data.objects.new(name, mesh)
        scene.collection.objects.link(obj)
    world = bpy.data.worlds.new('Demo World')
    world.use_nodes = True
    world.node_tree.nodes.get('Background').inputs[0].default_value = recipe['worldColor']
    scene.world = world
    lamp = bpy.data.lights.new('Key', 'AREA')
    lamp.energy, lamp.size = recipe['light']['energy'], recipe['light']['size']
    light = bpy.data.objects.new('Key', lamp)
    scene.collection.objects.link(light)
    light.location = recipe['light']['location']
    bpy.ops.wm.save_as_mainfile(filepath=str(out / 'demo.blend'), check_existing=False)
    base = recipe['baseImage']
    image = bpy.data.images.new('Neutral base', width=base['size'], height=base['size'], alpha=False)
    image.generated_color = base['color']
    image.filepath_raw = str(out / 'base.png')
    image.file_format = 'PNG'
    image.save()


if __name__ == '__main__':
    main(Path(sys.argv[sys.argv.index('--') + 1]).resolve())
