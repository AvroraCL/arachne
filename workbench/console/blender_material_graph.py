"""Build the supported editable PBR graph using native Blender shader nodes.

Graph operators remain editable, and the saved Blender copy packs source images.
Delivery's flattened channel images are retained separately for renderer-neutral use.
"""
import ctypes as ct
import json
from functools import lru_cache
import bpy
from blender_fingerprint import sha256_file
from blender_material_channels import channel_targets
from paint_kernel import native_paint_library


@lru_cache(maxsize=1)
def shader_kernels():
    library = native_paint_library()
    compile_graph = getattr(library, 'arachne_blender_shader_graph_v1', None)
    release = getattr(library, 'arachne_free_document_png_v1', None)
    if compile_graph is None or release is None:
        raise RuntimeError('缺少 Rust Cycles 材质图组件，请重新构建原生组件或更新桌面版')
    compile_graph.argtypes = [ct.c_char_p, ct.c_size_t, ct.POINTER(ct.c_size_t)]
    compile_graph.restype = ct.c_void_p
    release.argtypes = [ct.c_void_p, ct.c_size_t]
    release.restype = None
    return compile_graph, release


def shader_plan(config):
    compile_graph, release = shader_kernels()
    request = json.dumps(config).encode('utf8')
    length = ct.c_size_t()
    result = compile_graph(request, len(request), ct.byref(length))
    if not result:
        raise ValueError('无法编译 Cycles 材质图')
    try:
        plan = json.loads(ct.string_at(result, length.value))
    finally:
        release(result, length.value)
    if isinstance(plan, dict):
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


def install_nodes(new, tree, spec):
    nodes = []
    for entry in spec['nodes']:
        node = new(entry['kind'], entry['suffix'], entry['dx'], entry['dy'])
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

    def socket(group, address):
        index, port = address
        return getattr(nodes[index], group)[port]

    for output, target in spec['links']:
        tree.links.new(socket('outputs', output), socket('inputs', target))
    # Blender replaces reroute sockets when their inferred type changes.
    if nodes and nodes[0].bl_idname == 'NodeReroute':
        return None, None, nodes[0]
    return ({key: socket('inputs', address) for key, address in spec['inputs'].items()},
            {key: socket('outputs', address) for key, address in spec['outputs'].items()}, None)


def apply_material_graph(material, config):
    if not config:
        return None
    tree = material.node_tree
    recipes = shader_plan(config)
    original_bsdf = next((node for node in tree.nodes if node.type == 'BSDF_PRINCIPLED'), None)
    for node in tree.nodes:
        if node.type == 'OUTPUT_MATERIAL':
            node.is_active_output = False

    sockets = {}
    for recipe in recipes:
        identifier = recipe['id']

        def new(kind, suffix='', dx=0, dy=0):
            node = tree.nodes.new(kind)
            node.name = 'Arachne ' + identifier + suffix
            node.location = (recipe['x'] + dx, -recipe['y'] + dy)
            node.width = 210
            return node

        if 'pbr' in recipe:
            settings = recipe['pbr']
            node = original_bsdf or new('ShaderNodeBsdfPrincipled')
            node.name = 'Arachne ' + identifier
            node.label = '基础 PBR'
            node.location = (recipe['x'], -recipe['y'])
            inputs = channel_targets(material, node, settings['active'])
            for channel, value in settings['values'].items():
                target = inputs[channel]
                for link in list(target.links):
                    tree.links.remove(link)
                target.default_value = value
            outputs, reroute = {'surface': node.outputs['BSDF']}, None
        else:
            inputs, outputs, reroute = install_nodes(new, tree, recipe)

        sockets[identifier] = (outputs, reroute)
        for port, link in recipe['incoming'].items():
            target = reroute.inputs[0] if reroute is not None else inputs.get(port)
            if target is not None:
                upstream, upstream_reroute = sockets[link['node']]
                output = upstream_reroute.outputs[0] if upstream_reroute is not None else upstream[link['port']]
                tree.links.new(output, target)

    material['arachne_material_fingerprint'] = config['fingerprint']
    return dict(fingerprint=config['fingerprint'], native=True, nodes=len(tree.nodes),
                links=len(tree.links), paintStack='baked-inputs')
