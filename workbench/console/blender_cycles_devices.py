"""Cycles device discovery shared by render workers and the workbench probe."""
import json
import sys

import bpy

if __name__ == '__main__':
    from pathlib import Path
    sys.path.insert(0, str(Path(__file__).resolve().parent))

from blender_shader_nodes import read_blender_plan


def device_policy(requested):
    return read_blender_plan('arachne_cycles_render_policy_v1', {
        'operation': 'device', 'platform': sys.platform, 'requested': requested,
    })


def cycles_preferences():
    if not bpy.app.build_options.cycles:
        return None
    addon = bpy.context.preferences.addons.get('cycles')
    return addon.preferences if addon is not None else None


def devices_for_backend(preferences, backend):
    try:
        preferences.compute_device_type = backend
        preferences.refresh_devices()
        return [device for device in preferences.devices if device.type == backend]
    except (TypeError, ValueError, RuntimeError):
        return []


def choose_cycles_device(scene, requested):
    policy = device_policy(requested)
    preferences = cycles_preferences() if policy['backends'] else None
    if preferences is not None:
        for backend in policy['backends']:
            devices = devices_for_backend(preferences, backend)
            if not devices:
                continue
            for device in preferences.devices:
                device.use = device.type == backend
            scene.cycles.device = 'GPU'
            return backend, [device.name for device in devices], policy['retry_gpu_failure']
    if policy['missing_device'] is not None:
        raise RuntimeError(policy['missing_device'])
    scene.cycles.device = 'CPU'
    return 'CPU', [], False


if __name__ == '__main__':
    from blender_render_passes import supports_render_passes
    preferences = cycles_preferences()
    gpus = [] if preferences is None else [
        {'backend': backend, 'name': device.name}
        for backend in device_policy('auto')['backends']
        for device in devices_for_backend(preferences, backend)
    ]
    print('ARACHNE_CYCLES_DEVICES ' + json.dumps({
        'version': bpy.app.version_string,
        'available': preferences is not None,
        'renderPasses': supports_render_passes(),
        'gpus': gpus,
    }), flush=True)
