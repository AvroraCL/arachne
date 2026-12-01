"""Apply the verified Rust material recipe to Blender RNA."""
import bpy

from blender_material_channels import apply_channels, channel_targets
from blender_shader_nodes import create_shader_nodes, read_blender_plan, shader_inputs, shader_links, socket


def install_nodes(new, tree, spec):
    nodes = create_shader_nodes(
        lambda entry: new(entry['kind'], entry['suffix'], entry['dx'], entry['dy']), spec['nodes'])
    shader_links(tree, nodes, spec['links'])
    # Blender replaces reroute sockets when their inferred type changes.
    if nodes and nodes[0].bl_idname == 'NodeReroute':
        return None, None, nodes[0]
    return (shader_inputs(nodes, spec['inputs']),
            {key: socket(nodes, 'outputs', address) for key, address in spec['outputs'].items()}, None)


def apply_material_graph(material, plan):
    if not plan:
        return None
    tree = material.node_tree
    original_bsdf = next((node for node in tree.nodes if node.type == 'BSDF_PRINCIPLED'), None)
    for node in tree.nodes:
        if node.type == 'OUTPUT_MATERIAL':
            node.is_active_output = False

    sockets = {}
    for recipe in plan['recipes']:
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
            inputs = channel_targets(material, node, settings['bindings'])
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

    material['arachne_material_fingerprint'] = plan['fingerprint']
    return dict(fingerprint=plan['fingerprint'], native=True, nodes=len(tree.nodes),
                links=len(tree.links), paintStack='baked-inputs')


def apply_frozen_material(material, config, *, color_sha256=None):
    if material is None or not material.use_nodes:
        raise ValueError('Registered material has no shader graph')
    tree = material.node_tree
    bsdf = next((node for node in tree.nodes if node.type == 'BSDF_PRINCIPLED'), None)
    if bsdf is None:
        raise ValueError('Registered material has no Principled BSDF')
    plan = read_blender_plan('arachne_blender_material_recipe_v1', {
        'color': config['color'], 'colorSha256': color_sha256,
        'channels': config.get('channels'), 'nodeMaterial': config.get('nodeMaterial'),
    })
    texture = tree.nodes.new('ShaderNodeTexImage')
    texture.image = bpy.data.images.load(plan['color'], check_existing=False)
    tree.links.new(texture.outputs['Color'], bsdf.inputs['Base Color'])
    channels = apply_channels(material, bsdf, plan['channels'])
    return channels, apply_material_graph(material, plan['graph'])
