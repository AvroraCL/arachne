"""Host one native Cycles viewport in a private macOS Blender process."""
import atexit
import ctypes as ct
from functools import lru_cache
import json
from math import isclose
import os
from pathlib import Path
import sys
import traceback
from types import SimpleNamespace
from uuid import uuid4

import bpy
import cycles
import gpu
from bpy_extras.view3d_utils import location_3d_to_region_2d

sys.path.insert(0, str(Path(__file__).resolve().parent))
from blender_camera_framing import configure_render_camera, viewport_camera_transform
from blender_cycles_devices import choose_cycles_device
from blender_fingerprint import sha256_file
from blender_material_channels import apply_channels
from blender_material_graph import apply_material_graph
from blender_render_lighting import apply_render_lighting
from blender_render_settings import apply_render_settings
from native_paint_library import native_paint_library

Point = ct.c_double * 2
Corners = Point * 4
Dimensions = ct.c_uint32 * 2
Sha256 = ct.c_char * 64


class Capture(ct.Structure):
    _fields_ = [(name, ct.c_uint32) for name in ('left', 'bottom', 'width', 'height')] + [('zoom', ct.c_double)]


@lru_cache(maxsize=1)
def capture_kernels():
    library = native_paint_library()

    def bind(name, arguments, result):
        function = getattr(library, 'arachne_cycles_' + name + '_v1', None)
        if function is None:
            raise RuntimeError('缺少 Rust Cycles 视口组件，请重新构建原生组件或更新桌面版')
        function.argtypes = arguments
        function.restype = result
        return function

    pointer = ct.c_void_p
    release = getattr(library, 'arachne_free_document_png_v1', None)
    if release is None:
        raise RuntimeError('缺少 Rust Cycles 视口组件，请重新构建原生组件或更新桌面版')
    release.argtypes = [pointer, ct.c_size_t]
    release.restype = None
    return SimpleNamespace(
        release=release,
        poll=bind('viewport_command', [pointer, ct.c_bool, ct.POINTER(ct.c_bool),
                  ct.POINTER(ct.c_size_t)], pointer),
        geometry=bind('capture_geometry', [ct.POINTER(Corners), ct.POINTER(Dimensions),
                      ct.POINTER(Dimensions), ct.c_bool, ct.POINTER(Capture)], ct.c_bool),
        new=bind('frame_publisher', [ct.c_char_p], pointer),
        free=bind('frame_publisher_free', [pointer], None),
        command=bind('frame_command', [pointer, ct.c_uint64, ct.c_uint64, ct.c_bool], None),
        skip=bind('frame_skip', [pointer], None),
        gate=bind('frame_gate', [pointer], ct.c_uint8),
        reserve=bind('frame_reserve', [pointer, ct.POINTER(ct.c_float), ct.c_size_t], ct.c_uint64),
        finish=bind('frame_finish', [pointer, ct.c_uint32, ct.c_uint32, ct.POINTER(Sha256)], ct.c_uint8),
        schedule=bind('schedule_redraw', [pointer, ct.c_bool], ct.c_double),
        redraw_ready=bind('redraw_ready', [pointer, ct.c_bool, ct.c_bool], ct.c_bool),
        poll_delay=bind('command_poll_delay', [ct.c_bool, ct.c_bool], ct.c_double),
        hide_windows=bind('hide_worker_windows', [], ct.c_bool),
    )


class Viewport:
    def __init__(self, folder):
        self.folder = folder
        self.area = self.camera = self.image = None
        self.revision = self.options = None
        self.original_material = self.material = None
        self.imported_images = []
        self.base_visibility = {}
        self.sequence = 0
        self.device = None
        self.paused = True
        self.capture_api = capture_kernels()
        self.publisher = self.capture_api.new(os.fsencode(folder))
        if not self.publisher:
            raise ValueError('Cycles 视口帧目录无效')
        atexit.register(self.capture_api.free, self.publisher)
        self.fit_border = True
        self.debug = os.environ.get('ARACHNE_CYCLES_DEBUG') == '1'
        self.window_hidden = False
        self.native_session = self.session_id = None

    def emit(self, kind, **values):
        print('ARACHNE_CYCLES_VIEW ' + json.dumps({'kind': kind, **values}), flush=True)

    def open_source(self, cfg):
        source = cfg['source']['reviewSource']
        if sha256_file(source) != cfg['sourceHash']:
            raise ValueError('源场景指纹已变化')
        if self.debug:
            print('Opening verified Blender scene', flush=True)
        bpy.ops.wm.open_mainfile(filepath=source, load_ui=False)
        if self.debug:
            print('Scene loaded', flush=True)
        window = bpy.context.window_manager.windows[0]
        self.area = max((area for area in window.screen.areas if area.type == 'VIEW_3D'),
                        key=lambda area: area.width * area.height)
        space = self.area.spaces.active
        space.overlay.show_overlays = False
        space.show_gizmo = False
        space.shading.use_scene_world_render = True
        space.shading.use_scene_lights_render = True
        self.original_material = bpy.data.materials.get(cfg['source']['material'])
        if self.original_material is None or not self.original_material.use_nodes:
            raise ValueError('登记材质缺少着色器')
        self.material = self.original_material
        self.imported_images = []
        self.camera = self.image = self.device = None
        self.base_visibility = {obj.name: obj.hide_get() or obj.hide_render for obj in window.scene.objects}
        self.fit_border = True
        install_draw_hook()

    def material_update(self, cfg):
        if sha256_file(cfg['color']) != cfg['texture']['sha256']:
            raise ValueError('贴图指纹已变化')
        images = set(bpy.data.images)
        material = self.original_material.copy()
        bsdf = next(node for node in material.node_tree.nodes if node.type == 'BSDF_PRINCIPLED')
        image = bpy.data.images.load(cfg['color'], check_existing=False)
        texture = material.node_tree.nodes.new('ShaderNodeTexImage')
        texture.image = image
        material.node_tree.links.new(texture.outputs['Color'], bsdf.inputs['Base Color'])
        apply_channels(material, bsdf, cfg['channels'])
        apply_material_graph(material, cfg.get('nodeMaterial'))
        self.material.user_remap(material)
        if self.material != self.original_material:
            bpy.data.materials.remove(self.material)
        self.material = material
        for image in self.imported_images:
            if not image.users:
                bpy.data.images.remove(image)
        self.imported_images = list(set(bpy.data.images) - images)

    def update(self, cmd, plan):
        cfg = cmd['config']
        if plan['reloadScene']:
            self.open_source(cfg)
        window = bpy.context.window_manager.windows[0]
        region = next(region for region in self.area.regions if region.type == 'WINDOW')
        with bpy.context.temp_override(window=window, area=self.area, region=region):
            if plan['reloadScene']:
                apply_render_lighting(window.scene, cfg.get('renderLighting'))
            self.update_scene(window.scene, cmd, cfg, plan)

    def update_scene(self, scene, cmd, cfg, plan):
        settings = cmd['settings']
        if plan['updateMaterial']:
            self.material_update(cfg)
            self.revision = cmd['revision']
            self.options = cmd['quality']
        if plan['updateVisibility']:
            override = cfg.get('renderVisibility') or {}
            excluded = set(cmd['hiddenObjects'])
            for obj in scene.objects:
                if obj.name in self.base_visibility:
                    obj.hide_set(obj.hide_render if obj.type == 'LIGHT' else
                                 not override.get(obj.name, not self.base_visibility[obj.name]) or obj.name in excluded)
        if plan['updateSettings']:
            apply_render_settings(scene, settings, cfg.get('renderAppearance'), preview=True)
        if plan['chooseDevice']:
            self.device, _, _ = choose_cycles_device(scene, settings.get('device', 'auto'))
        if plan['configureCamera']:
            configure_render_camera(scene, settings, cfg.get('renderOptics'), camera=self.camera)
            self.camera = scene.camera
        elif plan['updatePose'] or plan['updateOrtho']:
            self.update_camera_pose(settings['camera'], cfg.get('renderOptics'), plan)
        space = self.area.spaces.active
        if space.use_local_camera:
            space.use_local_camera = False
        if space.region_3d.view_perspective != 'CAMERA':
            space.region_3d.view_perspective = 'CAMERA'
        if plan['fitBorder']:
            space.region_3d.view_camera_offset = (0, 0)
            space.region_3d.view_camera_zoom = 0
            self.fit_border = True
        if space.shading.type != 'RENDERED':
            space.shading.type = 'RENDERED'
        self.paused = cmd['paused']
        if scene.cycles.preview_pause != self.paused:
            scene.cycles.preview_pause = self.paused
        self.sequence = cmd['sequence']
        self.capture_api.command(self.publisher, self.sequence, self.revision, plan['skipCapture'])
        self.area.tag_redraw()
        self.emit('applied', sequence=self.sequence, revision=self.revision)

    def update_camera_pose(self, camera, optics, plan):
        # Only navigation properties tag the scene for incremental updates.
        if plan['updatePose']:
            transform, distance, _ = viewport_camera_transform(camera)
            self.camera.matrix_world = transform
            if optics and optics['enabled'] and optics['focusMode'] == 'target':
                dof = self.camera.data.dof
                if not isclose(dof.focus_distance, distance, rel_tol=1e-6, abs_tol=1e-6):
                    dof.focus_distance = distance
        if plan['updateOrtho']:
            self.camera.data.ortho_scale = camera['orthoHeight']

    def tick(self):
        exists, size = ct.c_bool(), ct.c_size_t()
        result = self.capture_api.poll(self.publisher, bool(self.device), exists, size)
        if result:
            try:
                try:
                    payload = json.loads(ct.string_at(result, size.value))
                finally:
                    self.capture_api.release(result, size.value)
                if 'error' in payload:
                    raise ValueError(payload['error'])
                if self.debug:
                    print('Viewport command received', flush=True)
                self.update(payload['command'], payload['plan'])
            except Exception as error:
                traceback.print_exc()
                self.emit('error', message=str(error))
                os._exit(1)
        return self.capture_api.poll_delay(exists.value, self.paused)

    def capture(self, context, session):
        if context.area != self.area or self.paused or self.sequence <= 0:
            return
        if not self.window_hidden:
            self.window_hidden = True
            bpy.app.timers.register(self.hide_worker_windows, first_interval=.01)
        gate = self.capture_api.gate(self.publisher)
        if gate:
            self.defer_redraw(first_frame=gate == 1)
            return
        fb = gpu.state.active_framebuffer_get()
        x, y, width, height = fb.viewport_get()
        region, rv = context.region, context.region_data
        corners = [location_3d_to_region_2d(region, rv, self.camera.matrix_world @ p)
                   for p in self.camera.data.view_frame(scene=context.scene)]
        if any(corner is None for corner in corners):
            return
        capture = Capture()
        if not self.capture_api.geometry(Corners(*(Point(*corner) for corner in corners)),
                        Dimensions(region.width, region.height), Dimensions(width, height),
                        self.fit_border, capture):
            return
        if self.fit_border:
            rv.view_camera_zoom = capture.zoom
            self.fit_border = False
            self.capture_api.skip(self.publisher)
            self.defer_redraw(first_frame=True)
            return
        width, height = capture.width, capture.height
        buffer = fb.read_color(x + capture.left, y + capture.bottom, width, height, 4, 0, 'FLOAT')
        buffer.dimensions = width * height * 4
        pixels = memoryview(buffer)
        start = ct.c_float.from_buffer(pixels)
        number = self.capture_api.reserve(self.publisher, ct.byref(start), len(pixels))
        if not number:
            return
        if self.image is None:
            self.image = bpy.data.images.new('Arachne Viewport Frame', width=width, height=height, alpha=True, float_buffer=True)
        elif tuple(self.image.size) != (width, height):
            self.image.scale(width, height)
        self.image.pixels.foreach_set(pixels)
        file = self.folder / f'frame-{number}.png'
        self.image.save_render(str(file), scene=context.scene)
        png_hash = Sha256()
        status = self.capture_api.finish(self.publisher, width, height, png_hash)
        if status == 2:
            raise OSError('无法读取 Cycles 视口 PNG')
        if status == 0:
            return
        if self.native_session != session:
            self.native_session, self.session_id = session, uuid4().hex
        self.emit('frame', sequence=self.sequence, revision=self.revision, number=number,
                  width=width, height=height, device=self.device, quality=self.options,
                  session=self.session_id, sha256=png_hash.value.decode('ascii'))

    def hide_worker_windows(self):
        hidden = self.capture_api.hide_windows()
        if hidden and self.debug:
            print('Worker windows hidden', flush=True)

    def defer_redraw(self, first_frame=False):
        delay = self.capture_api.schedule(self.publisher, first_frame)
        if delay:
            callback = self.redraw_first if first_frame else self.redraw
            bpy.app.timers.register(callback, first_interval=delay)

    def redraw_first(self):
        if self.capture_api.redraw_ready(self.publisher, True, self.paused) and self.area is not None:
            self.area.tag_redraw()

    def redraw(self):
        if self.capture_api.redraw_ready(self.publisher, False, self.paused) and self.area is not None:
            self.area.tag_redraw()


folder = Path(sys.argv[sys.argv.index('--') + 1])
viewport = Viewport(folder)


def install_draw_hook():
    native_draw = cycles.CyclesRender.view_draw
    if getattr(native_draw, 'arachne', False):
        return

    def draw(self, context, depsgraph):
        native_draw(self, context, depsgraph)
        try:
            viewport.capture(context, str(self.session))
        except Exception as error:
            traceback.print_exc()
            viewport.emit('error', message=str(error))
            os._exit(1)

    draw.arachne = True
    cycles.CyclesRender.view_draw = draw


def boot():
    bpy.context.preferences.view.show_splash = False
    if viewport.debug:
        print('Worker initialized', bpy.app.version_string, flush=True)
    viewport.tick()
    bpy.app.timers.register(viewport.tick, first_interval=viewport.capture_api.poll_delay(False, True), persistent=True)


boot()
