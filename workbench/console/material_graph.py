"""Evaluate the validated PBR instruction plan in bounded-size linear-light tiles."""
from paint_channels import LINEAR_BYTES, SRGB_BYTES
from collections import OrderedDict
from contextlib import ExitStack
import mmap
import os
import tempfile
import numpy as np
from paint_kernel import material_plan_kernel, material_raster_kernel


def decode_image(file, mode, max_edge=None, profile=None):
    load = material_raster_kernel()
    if load is None:
        raise RuntimeError('缺少材质 PNG 原生内核，请重新构建原生组件或更新桌面版')
    return load(file, mode, max_edge, profile)


class PreviewImages:
    """Share exact decoded texels between frames of the interactive worker."""
    def __init__(self, budget=96 * 1024 * 1024, max_entries=16):
        self.images = OrderedDict()
        self.used_bytes = 0
        self.budget, self.max_entries = budget, max_entries

    def load(self, file, mode='RGBA', max_edge=None, profile=None):
        file = os.fspath(file)
        version = os.stat(file)
        identity = (file, mode, max_edge, profile)
        signature = (version.st_dev, version.st_ino, version.st_size, version.st_mtime_ns, version.st_ctime_ns)
        entry = self.images.get(identity)
        if entry is not None:
            if entry[0] == signature:
                self.images.move_to_end(identity)
                return entry[1]
            self.used_bytes -= self.images.pop(identity)[1].nbytes
        pixels = decode_image(file, mode, max_edge, profile)
        if pixels.nbytes <= self.budget:
            while self.images and (self.used_bytes + pixels.nbytes > self.budget or len(self.images) >= self.max_entries):
                self.used_bytes -= self.images.popitem(last=False)[1][1].nbytes
            self.images[identity] = signature, pixels
            self.used_bytes += pixels.nbytes
        return pixels


class MaterialImages:
    def __init__(self, assets, memory_limit=256 * 1024 * 1024, preview=None):
        self.assets = assets
        self.images = {}
        self.memory_bytes = 0
        self.memory_limit = memory_limit
        self.preview = preview
        self.spills = None

    def __enter__(self):
        self.spills = ExitStack()
        return self

    def __exit__(self, *error):
        self.images.clear()
        self.memory_bytes = 0
        self.spills.__exit__(*error)
        self.spills = None

    def load(self, asset, mode='RGBA', profile=None):
        key = (asset, mode, profile)
        if key not in self.images:
            file = self.assets[asset]
            pixels = self.preview.load(file, mode, profile=profile) if self.preview is not None else decode_image(file, mode, profile=profile)
            if self.memory_bytes + pixels.nbytes <= self.memory_limit:
                self.images[key] = pixels
                self.memory_bytes += pixels.nbytes
            elif self.spills is not None:
                # Let the OS page large material sets as individual tiles use them.
                file = self.spills.enter_context(tempfile.TemporaryFile())
                file.truncate(pixels.nbytes)
                mapping = self.spills.enter_context(mmap.mmap(file.fileno(), pixels.nbytes))
                stored = np.ndarray(pixels.shape, dtype=np.uint8, buffer=mapping)
                stored[:] = pixels
                self.images[key] = stored
            else:
                raise ValueError('材质图像超过本次合成的内存预算')
        return self.images[key]


class MaterialGraph:
    def __init__(self, plan, assets, image_cache=None):
        self.plan = plan
        self.images = {}
        if not plan:
            self.evaluate = self.identity
            return
        cache = image_cache if image_cache is not None else MaterialImages(assets)
        for node in plan['nodes']:
            if node['type'] == 'image' and node['params'].get('asset'):
                space = node['params'].get('colorSpace','srgb')
                profile = None if space in ('srgb','linear') else space
                self.images[node['id']] = cache.load(node['params']['asset'],profile=profile)
        compile_plan = material_plan_kernel()
        if compile_plan is None:
            raise RuntimeError('缺少材质图原生内核，请重新构建原生组件或更新桌面版')
        self.evaluate = compile_plan(plan,self.images.values(),SRGB_BYTES,LINEAR_BYTES)

    @staticmethod
    def identity(paint, indices, width, height, uv=None):
        return paint
