"""Apply Rust lighting plans through Blender RNA on the disposable render scene."""
import bpy
from mathutils import Quaternion

from blender_camera_framing import model_bounds, model_center_size
from blender_shader_nodes import create_shader_nodes, read_blender_plan, shader_links


def lighting_plan(operation, **fields):
    return read_blender_plan('arachne_cycles_lighting_plan_v1', {'operation': operation, **fields})


def create_world_nodes(tree, entries, existing=()):
    return create_shader_nodes(lambda entry: tree.nodes.new(entry['kind']), entries, existing)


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
            create_world_nodes(world.node_tree, [edit['node']], [background])
        elif edit['action'] == 'set':
            backgrounds[edit['index']].default_value = edit['strength']
        else:
            tree = world.node_tree
            strength = backgrounds[edit['index']]
            source = strength.links[0].from_socket
            multiplier, = create_world_nodes(tree, [edit['node']])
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
        light = bpy.data.lights.new(name, type=spec['type'])
        obj = bpy.data.objects.new(name, light)
        scene.collection.objects.link(obj)
        obj.location = spec['position']
        obj.rotation_euler = Quaternion(spec['orientation']).to_euler()
        for attribute, value in spec['attributes']:
            setattr(light, attribute, value)
        lights.append(obj)
    world_spec = plan['world']
    world = bpy.data.worlds.new(world_spec['name'])
    world.use_nodes = True
    tree = world.node_tree
    tree.nodes.clear()
    shader_links(tree, create_world_nodes(tree, world_spec['nodes']), world_spec['links'])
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
