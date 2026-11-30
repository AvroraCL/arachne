"""Apply native render policy and report the actual Blender settings."""
from blender_shader_nodes import read_blender_plan


def apply_render_settings(scene, settings, appearance=None, *, preview=False):
    plan = read_blender_plan('arachne_cycles_render_policy_v1', {
        'operation': 'settings',
        'settings': settings,
        'appearance': appearance,
        'source_transparent': scene.render.film_transparent,
        'preview': preview,
    })
    objects = {'render': scene.render, 'image': scene.render.image_settings,
               'cycles': scene.cycles, 'view': scene.view_settings}
    for target, attribute, value in plan['assignments']:
        setattr(objects[target], attribute, value)
    return plan['light_paths']


def effective_render_settings(scene, light_paths):
    view = scene.view_settings
    return {'adaptive': scene.cycles.use_adaptive_sampling,
            'noiseThreshold': scene.cycles.adaptive_threshold,
            'maxBounces': scene.cycles.max_bounces,
            'lightPaths': {key: getattr(scene.cycles, prop) for key, prop in light_paths},
            'transparent': scene.render.film_transparent,
            'colorMode': scene.render.image_settings.color_mode,
            'fileFormat': scene.render.image_settings.file_format,
            'bitDepth': int(scene.render.image_settings.color_depth),
            'colorManagement': {'viewTransform': view.view_transform, 'look': view.look,
                                'exposure': view.exposure, 'gamma': view.gamma,
                                'displayDevice': scene.display_settings.display_device}}
