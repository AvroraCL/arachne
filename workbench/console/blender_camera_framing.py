"""Fit a disposable camera for renders without an explicit viewport camera."""
import bpy
from mathutils import Matrix, Quaternion, Vector
from blender_shader_nodes import read_blender_plan
from camera_framing import fit_camera, frame_bounds, model_extent, track_camera, viewport_camera, world_points
from native_paint_library import cycles_rna_command


def model_bounds(scene):
    def visible_collections(layer):
        if layer.exclude or layer.collection.hide_render:
            return set()
        result = set(layer.collection.objects)
        for child in layer.children:
            result.update(visible_collections(child))
        return result

    visible = visible_collections(bpy.context.view_layer.layer_collection)
    objects = [obj for obj in scene.objects if obj in visible and obj.type == 'MESH' and not obj.hide_render]
    selected = read_blender_plan('arachne_blender_framing_objects_v1', [obj.name for obj in objects])
    depsgraph = bpy.context.evaluated_depsgraph_get()
    bounds, names = [], []
    for index in selected:
        obj = objects[index]
        evaluated = obj.evaluated_get(depsgraph)
        if not len(evaluated.data.vertices):
            continue
        bounds.append((evaluated.matrix_world, evaluated.bound_box))
        names.append(obj.name)
    if not bounds:
        raise ValueError('场景没有可取景的模型表面')
    return world_points(bounds), names


def model_center_size(points):
    center, size = model_extent(points)
    return Vector(center), size


def fit_render_camera(scene, optics=None):
    points, names = model_bounds(scene)
    center, size = model_center_size(points)
    source = scene.camera
    if source:
        orientation = source.evaluated_get(bpy.context.evaluated_depsgraph_get()).matrix_world.to_quaternion()
        data = source.evaluated_get(bpy.context.evaluated_depsgraph_get()).data.copy()
        data.animation_data_clear()
    else:
        orientation = Quaternion(track_camera((1, -1, .75)))
        data = bpy.data.cameras.new('ArachneRenderCamera')
    if data.type not in ('ORTHO', 'PERSP'):
        data.type = 'PERSP'
    data.shift_x = data.shift_y = 0
    camera = bpy.data.objects.new('ArachneRenderCamera', data)
    scene.collection.objects.link(camera)
    scene.camera = camera
    ortho = data.type == 'ORTHO'
    if ortho:
        data.ortho_scale = 1
    source_position = source.matrix_world.translation if ortho and source else center
    fit = fit_camera(points, center, orientation, data.view_frame(scene=scene), ortho, size, source_position)
    if ortho:
        data.ortho_scale = fit.ortho_scale
    distance = fit.distance
    camera.matrix_world = orientation.to_matrix().to_4x4()
    camera.location = fit.position
    data.clip_start = fit.clip_start
    data.clip_end = fit.clip_end
    if data.dof.use_dof:
        data.dof.focus_object = None
        data.dof.focus_distance = distance
    optical_state = cycles_rna_command(camera, 'optics', [optics, distance]) if optics else None
    bpy.context.view_layer.update()
    bounds, inside = frame_bounds(
        points, camera.matrix_world.normalized().inverted(), data.view_frame(scene=scene), ortho,
        data.clip_start, data.clip_end)
    if not inside:
        raise ValueError('默认相机未完整包含模型，请调整视角后重试')
    return {'mode':'auto_fit', 'projection':data.type, 'matrixWorld':[list(row) for row in camera.matrix_world],
            'lens':data.lens, 'orthoScale':data.ortho_scale, 'margin':1.08, 'modelObjects':names,
            'ndcBounds':bounds, 'boundsInFrame':inside,
            'scope':'World bounding boxes of render-visible mesh objects; ground/floor/backdrop excluded. Framing only, not occlusion or artwork acceptance.',
            **({'optics': optical_state} if optical_state else {})}


def viewport_camera_transform(requested):
    camera = viewport_camera(requested)
    return Matrix(camera.matrix), camera.target_distance, camera.focal_length


def configure_render_camera(scene, settings, optics=None, camera=None):
    scene.render.resolution_x = settings['width']
    scene.render.resolution_y = settings['height']
    scene.render.resolution_percentage = 100
    scene.render.pixel_aspect_x = scene.render.pixel_aspect_y = 1
    requested = settings.get('camera')
    if not requested:
        return fit_render_camera(scene, optics)
    transform, target_distance, focal_length = viewport_camera_transform(requested)
    if camera is None:
        data = bpy.data.cameras.new('ArachneCyclesCamera')
        camera = bpy.data.objects.new('ArachneCyclesCamera', data)
        scene.collection.objects.link(camera)
    else:
        data = camera.data
    camera.matrix_world = transform
    data.sensor_fit, data.sensor_height = 'VERTICAL', 24
    data.type = 'ORTHO' if requested['projection'] == 'orthographic' else 'PERSP'
    data.lens = focal_length
    data.ortho_scale = requested['orthoHeight']
    data.clip_start, data.clip_end = .001, 1000000
    scene.camera = camera
    optical_state = cycles_rna_command(camera, 'optics', [optics, target_distance]) if optics else None
    bpy.context.view_layer.update()
    return {'mode':'viewport', 'autoFit':False, 'projection':data.type,
            'matrixWorld':[list(row) for row in camera.matrix_world], 'lens':data.lens, 'orthoScale':data.ortho_scale,
            **({'optics': optical_state} if optical_state else {})}
