"""Apply a Rust shader plan to Blender RNA and resolve its socket references."""
import ctypes as ct
import json
from functools import lru_cache
import bpy
from blender_fingerprint import sha256_file
from native_paint_library import native_paint_library


@lru_cache(maxsize=None)
def plan_kernel(symbol):
    library = native_paint_library()
    compile_plan = getattr(library, symbol, None)
    release = getattr(library, 'arachne_free_document_png_v1', None)
    if compile_plan is None or release is None:
        raise RuntimeError('缺少 Blender 的 Rust 处理组件，请重新构建原生组件或更新桌面版')
    compile_plan.argtypes = [ct.c_char_p, ct.c_size_t, ct.POINTER(ct.c_size_t)]
    compile_plan.restype = ct.c_void_p
    release.argtypes = [ct.c_void_p, ct.c_size_t]
    release.restype = None
    return compile_plan, release


def read_blender_plan(symbol, config):
    compile_plan, release = plan_kernel(symbol)
    request = json.dumps(config).encode('utf8')
    length = ct.c_size_t()
    result = compile_plan(request, len(request), ct.byref(length))
    if not result:
        raise ValueError('无法生成 Blender 处理计划')
    try:
        plan = json.loads(ct.string_at(result, length.value))
    finally:
        release(result, length.value)
    if isinstance(plan, dict) and 'error' in plan:
        raise ValueError(plan['error'])
    return plan


def bind_texture(node, spec):
    if spec['sha256'] and sha256_file(spec['file']) != spec['sha256']:
        raise ValueError('Material graph input fingerprint changed')
    node.image = bpy.data.images.load(spec['file'], check_existing=False)
    if spec['scalar']:
        node.image.colorspace_settings.name = 'Non-Color'
        node.image.alpha_mode = 'CHANNEL_PACKED'
    node.interpolation = 'Linear'
    node.extension = 'REPEAT'


def create_shader_nodes(new, entries, existing=()):
    nodes = []
    for index, entry in enumerate(entries):
        node = existing[index] if index < len(existing) else new(entry)
        nodes.append(node)
        if 'label' in entry:
            node.label = entry['label']
        if 'texture' in entry:
            bind_texture(node, entry['texture'])
        for attr, value in entry.get('attributes', ()):
            setattr(node, attr, value)
        for name, value in entry.get('inputs', ()):
            node.inputs[name].default_value = value
        for name, value in entry.get('outputs', ()):
            node.outputs[name].default_value = value
        if 'ramp' in entry:
            stops = entry['ramp']
            node.color_ramp.interpolation = 'LINEAR'
            elements = node.color_ramp.elements
            elements[1].position, elements[1].color = stops[-1]
            elements[0].position, elements[0].color = stops[0]
            for position, color in stops[1:-1]:
                elements.new(position).color = color

    return nodes


def socket(nodes, group, address):
    index, port = address
    return getattr(nodes[index], group)[port]


def shader_links(tree, nodes, links):
    for output, target in links:
        tree.links.new(socket(nodes, 'outputs', output), socket(nodes, 'inputs', target))


def shader_inputs(nodes, inputs):
    return {key: socket(nodes, 'inputs', address) for key, address in inputs.items()}
