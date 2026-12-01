"""Apply native render policy and report the actual Blender settings."""
from blender_shader_nodes import read_blender_plan


def render_objects(scene):
    return {'render': scene.render, 'image': scene.render.image_settings,
            'cycles': scene.cycles, 'view': scene.view_settings, 'display': scene.display_settings}


def apply_render_settings(scene, settings, appearance=None, *, preview=False):
    plan = read_blender_plan('arachne_cycles_render_policy_v1', {
        'operation': 'settings',
        'settings': settings,
        'appearance': appearance,
        'source_transparent': scene.render.film_transparent,
        'preview': preview,
    })
    objects = render_objects(scene)
    for target, attribute, value in plan['assignments']:
        setattr(objects[target], attribute, value)
    return plan['observations']


def observe_render_settings(scene, observations):
    objects = render_objects(scene)
    return read_blender_plan('arachne_cycles_render_policy_v1', {
        'operation': 'observe',
        'values': [getattr(objects[target], attribute) for target, attribute in observations],
    })
