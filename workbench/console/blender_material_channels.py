"""Apply the Rust plan for frozen UV channels to the source shader."""
import bpy
from blender_fingerprint import sha256_file
from blender_shader_nodes import create_shader_nodes, read_blender_plan, shader_inputs, shader_links, socket


def channel_targets(material, bsdf, bindings):
    tree = material.node_tree

    def new(entry):
        node = tree.nodes.new(entry['kind'])
        node.name = entry['suffix']
        return node

    nodes = create_shader_nodes(new, bindings['nodes'], existing=(bsdf,))
    if bindings['copy_color'] is not None:
        socket(nodes, 'inputs', bindings['copy_color']).default_value = bsdf.inputs['Base Color'].default_value
    for source, target in bindings['inherited_links']:
        links = bsdf.inputs[source].links
        if links:
            tree.links.new(links[0].from_socket, socket(nodes, 'inputs', target))
    shader_links(tree, nodes, bindings['links'])
    return shader_inputs(nodes, bindings['inputs'])


def apply_channels(material, bsdf, channels, pack=False):
    if not channels:
        return {}
    plan = read_blender_plan('arachne_blender_channel_bindings_v1', channels)
    targets = channel_targets(material, bsdf, plan['bindings'])
    report = {}
    tree = material.node_tree
    for name, texture in plan['textures'].items():
        info = texture['report']
        if sha256_file(texture['file']) != info['sha256']:
            raise ValueError('UV fingerprint changed: '+name)
        if info['applied']:
            image = bpy.data.images.load(texture['file'], check_existing=False)
            image.colorspace_settings.name = info['colorSpace']
            if pack:
                image.pack()
            node = tree.nodes.new('ShaderNodeTexImage')
            node.name = 'Arachne_'+name
            node.image = image
            tree.links.new(node.outputs['Color'], targets[name])
        report[name] = info
    return report
