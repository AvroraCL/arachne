"""Apply Rust lighting plans through Blender RNA on the disposable render scene."""
import bpy
from mathutils import Quaternion

from blender_camera_framing import model_bounds, model_center_size
from blender_shader_nodes import read_blender_plan


def lighting_plan(operation, **fields):
    return read_blender_plan('arachne_cycles_lighting_plan_v1', {'operation': operation, **fields})


def apply_source_lighting(world, lights, settings):
    backgrounds = []
    world_state = None
    if world is not None:
        if world.use_nodes and world.node_tree is not None:
            backgrounds = [node.inputs['Strength'] for node in world.node_tree.nodes if node.type == 'BACKGROUND']
            world_state = {'kind': 'nodes', 'backgrounds': [
                {'linked': bool(strength.links), 'strength': strength.default_value}
                for strength in backgrounds
            ]}
        else:
            world_state = {'kind': 'flat', 'color': list(world.color)}
    plan = lighting_plan('source', world=world_state, lights=[
        {'data': obj.data.as_pointer(), 'energy': obj.data.energy, 'hidden': obj.hide_render}
        for obj in lights
    ], light_strength=settings['lightStrength'], environment_strength=settings['environmentStrength'])
    for index, energy in plan['energies']:
        lights[index].data.energy = energy
    for edit in plan['worldEdits']:
        if edit['action'] == 'enable':
            world.use_nodes = True
            background = next(node for node in world.node_tree.nodes if node.type == 'BACKGROUND')
            background.inputs['Color'].default_value = (*edit['color'], 1)
            background.inputs['Strength'].default_value = edit['strength']
        elif edit['action'] == 'set':
            backgrounds[edit['index']].default_value = edit['strength']
        else:
            tree = world.node_tree
            strength = backgrounds[edit['index']]
            source = strength.links[0].from_socket
            multiplier = tree.nodes.new('ShaderNodeMath')
            multiplier.label = '阿拉克涅环境强度'
            multiplier.operation = 'MULTIPLY'
            multiplier.inputs[1].default_value = edit['factor']
            tree.links.new(source, multiplier.inputs[0])
            tree.links.new(multiplier.outputs[0], strength)
    return plan['backgrounds'], [lights[index] for index in plan['visible']]


def apply_preset_lighting(scene, originals, settings):
    points, _ = model_bounds(scene)
    center, diagonal = model_center_size(points)
    plan = lighting_plan('preset', settings=settings, center=list(center), diagonal=diagonal)
    for obj in originals:
        obj.hide_render = True
    lights = []
    for spec in plan['lights']:
        name = spec['name']
        light = bpy.data.lights.new(name, type='AREA')
        obj = bpy.data.objects.new(name, light)
        scene.collection.objects.link(obj)
        obj.location = spec['position']
        obj.rotation_euler = Quaternion(spec['orientation']).to_euler()
        light.energy = spec['energy']
        light.shape, light.size = 'DISK', spec['size']
        lights.append(obj)
    world = bpy.data.worlds.new('Arachne Cycles World')
    world.use_nodes = True
    tree = world.node_tree
    tree.nodes.clear()
    background = tree.nodes.new('ShaderNodeBackground')
    background.inputs['Color'].default_value = plan['world']['color']
    background.inputs['Strength'].default_value = plan['world']['strength']
    output = tree.nodes.new('ShaderNodeOutputWorld')
    tree.links.new(background.outputs['Background'], output.inputs['Surface'])
    scene.world = world
    return lights


def apply_render_lighting(scene, settings):
    if not settings:
        return None
    lights = [obj for obj in scene.objects if obj.type == 'LIGHT']
    if settings['preset'] == 'source':
        backgrounds, lights = apply_source_lighting(scene.world, lights, settings)
    else:
        lights = apply_preset_lighting(scene, lights, settings)
        backgrounds = 1
    return lighting_plan('report', settings=settings, backgrounds=backgrounds, lights=[
        {'name': obj.name, 'type': obj.data.type, 'energy': obj.data.energy} for obj in lights
    ])
