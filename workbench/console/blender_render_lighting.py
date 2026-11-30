"""Apply project lighting to an opened copy, without saving the registered scene."""
from ctypes import POINTER, Structure, c_bool, c_char_p, c_double, c_float, c_uint8
from functools import lru_cache
import bpy
from blender_camera_framing import model_bounds, model_center_size
from native_paint_library import native_paint_library

Position = c_float * 3
ColorBytes = c_uint8 * 3


class AreaLight(Structure):
    _fields_ = [('position', Position), ('energy', c_double), ('size', c_double)]


class LightRig(Structure):
    _fields_ = [('lights', AreaLight * 3), ('environment', c_double * 3)]


@lru_cache(maxsize=1)
def light_rig_kernel():
    library = native_paint_library()
    plan = getattr(library, 'arachne_cycles_light_rig_v1', None)
    if plan is None:
        raise RuntimeError('缺少 Rust 渲染布光组件，请重新构建原生组件或更新桌面版')
    plan.argtypes = [c_char_p, POINTER(Position), c_double, c_double, c_double,
                     POINTER(ColorBytes), POINTER(LightRig)]
    plan.restype = c_bool
    return plan


def scale_world(world, gain):
    if world is None:
        return 0
    if not world.use_nodes or world.node_tree is None:
        if gain != 1:
            color = tuple(world.color)
            world.use_nodes = True
            node = next(item for item in world.node_tree.nodes if item.type == 'BACKGROUND')
            node.inputs['Color'].default_value = (*color, 1)
            node.inputs['Strength'].default_value = gain
        return 1
    tree = world.node_tree
    backgrounds = [node for node in tree.nodes if node.type == 'BACKGROUND']
    for node in backgrounds:
        if gain == 1:
            continue
        strength = node.inputs['Strength']
        if not strength.links:
            strength.default_value *= gain
            continue
        source = strength.links[0].from_socket
        multiplier = tree.nodes.new('ShaderNodeMath')
        multiplier.label = '阿拉克涅环境强度'
        multiplier.operation = 'MULTIPLY'
        multiplier.inputs[1].default_value = gain
        tree.links.new(source, multiplier.inputs[0])
        tree.links.new(multiplier.outputs[0], strength)
    return len(backgrounds)


def apply_render_lighting(scene, settings):
    if not settings:
        return None
    mode = settings['preset']
    lights = [obj for obj in scene.objects if obj.type == 'LIGHT']
    gain = settings['lightStrength']
    if mode == 'source':
        seen = set()
        for obj in lights:
            light = obj.data
            identity = light.as_pointer()
            if identity not in seen:
                seen.add(identity)
                light.energy *= gain
        backgrounds = scale_world(scene.world, settings['environmentStrength'])
        lights = [obj for obj in lights if not obj.hide_render]
    else:
        points, _ = model_bounds(scene)
        center, size = model_center_size(points)
        radius = max(size / 2, 1e-5)
        rig = LightRig()
        color = ColorBytes(*bytes.fromhex(settings['environmentColor'][1:]))
        if not light_rig_kernel()(mode.encode(), Position(*center), radius,
                                  settings['rotation'], gain, color, rig):
            raise ValueError('Cycles 布光预设无效')
        for obj in lights:
            obj.hide_render = True
        lights = []
        for name, spec in zip(('Key', 'Fill', 'Rim'), rig.lights):
            label = 'Arachne Cycles ' + name
            light = bpy.data.lights.new(label, type='AREA')
            obj = bpy.data.objects.new(label, light)
            scene.collection.objects.link(obj)
            obj.location = spec.position[:]
            obj.rotation_euler = (center - obj.location).to_track_quat('-Z', 'Y').to_euler()
            light.energy = spec.energy
            light.shape, light.size = 'DISK', spec.size
            lights.append(obj)
        world = bpy.data.worlds.new('Arachne Cycles World')
        world.use_nodes = True
        tree = world.node_tree
        tree.nodes.clear()
        background = tree.nodes.new('ShaderNodeBackground')
        background.inputs['Color'].default_value = (*rig.environment, 1)
        background.inputs['Strength'].default_value = settings['environmentStrength']
        output = tree.nodes.new('ShaderNodeOutputWorld')
        tree.links.new(background.outputs['Background'], output.inputs['Surface'])
        scene.world = world
        backgrounds = 1
    return {'options': settings, 'worldBackgrounds': backgrounds,
            'lights': [{'name': obj.name, 'type': obj.data.type, 'energy': obj.data.energy}
                       for obj in sorted(lights, key=lambda value: value.name)]}
