"""Write scene-linear auxiliary passes from the same native Cycles render."""
import bpy

from blender_shader_nodes import create_shader_nodes, read_blender_plan, shader_links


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
    view_layer = bpy.context.view_layer
    group = scene.compositing_node_group if scene.render.use_compositing else None
    plan = read_blender_plan('arachne_blender_render_pass_plan_v1', {
        'selected': selected, 'directory': str(directory),
        'viewLayer': view_layer.name, 'existingCompositor': group is not None,
    })
    for attribute in plan['enable']:
        setattr(view_layer, attribute, True)
    if plan['group']:
        setup = plan['group']
        group = bpy.data.node_groups.new(setup['name'], setup['kind'])
        scene.compositing_node_group = group
        group.interface.new_socket(name=setup['output'], in_out='OUTPUT', socket_type='NodeSocketColor')
    scene.render.use_compositing = True
    nodes = create_shader_nodes(lambda entry: group.nodes.new(entry['kind']), plan['nodes'])
    file_output = nodes[plan['fileNode']]
    for output in plan['required']:
        socket = nodes[0].outputs.get(output)
        if socket is None or not socket.enabled:
            raise RuntimeError('Cycles 未提供已选渲染通道：' + output)
    for attr, value in plan['format']:
        setattr(file_output.format, attr, value)
    for kind, layer in plan['files']:
        file_output.file_output_items.new(kind, layer)
    shader_links(group, nodes, plan['links'])
    return plan['report']
