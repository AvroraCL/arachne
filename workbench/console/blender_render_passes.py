"""Write scene-linear auxiliary passes from the same native Cycles render."""
import bpy

from blender_shader_nodes import read_blender_plan


def supports_render_passes():
    return ('compositing_node_group' in bpy.types.Scene.bl_rna.properties
            and hasattr(bpy.types.CompositorNodeOutputFile, 'bl_rna')
            and 'file_output_items' in bpy.types.CompositorNodeOutputFile.bl_rna.properties
            and 'use_exr_interleave' in bpy.types.ImageFormatSettings.bl_rna.properties)


def configure_render_passes(scene, selected, directory):
    if not selected:
        return None
    if not supports_render_passes():
        raise RuntimeError('此 Blender 版本不支持工作台的多层 EXR 渲染通道')
    plan = read_blender_plan('arachne_blender_render_pass_plan_v1', selected)
    view_layer = bpy.context.view_layer
    for entry in plan['layers']:
        if entry['enable'] is not None:
            setattr(view_layer, entry['enable'], True)
    group = scene.compositing_node_group if scene.render.use_compositing else None
    created = group is None
    if created:
        group = bpy.data.node_groups.new('Arachne · Render Passes', 'CompositorNodeTree')
        scene.compositing_node_group = group
    scene.render.use_compositing = True
    layers = group.nodes.new('CompositorNodeRLayers')
    layers.layer = view_layer.name
    layers.label = 'Arachne · Render Layers'
    if created:
        group.interface.new_socket(name='Image', in_out='OUTPUT', socket_type='NodeSocketColor')
        composite = group.nodes.new('NodeGroupOutput')
        composite.location = (315, 130)
        group.links.new(layers.outputs['Image'], composite.inputs['Image'])
    file_output = group.nodes.new('CompositorNodeOutputFile')
    file_output.label = 'Arachne · Linear EXR Passes'
    file_output.location = (315, -65)
    file_output.directory = str(directory)
    file_output.file_name = plan['stem']
    file_output.save_as_render = False
    file_output.use_file_extension = True
    for attr, value in plan['format']:
        setattr(file_output.format, attr, value)
    for entry in plan['layers']:
        output, layer = entry['output'], entry['layer']
        socket = layers.outputs.get(output)
        if socket is None or not socket.enabled:
            raise RuntimeError('Cycles 未提供已选渲染通道：' + output)
        file_output.file_output_items.new(entry['kind'], layer)
        group.links.new(socket, file_output.inputs[layer])
    return {'file': plan['file'], 'selected': selected, 'viewLayer': view_layer.name, 'bitDepth': plan['bitDepth']}
