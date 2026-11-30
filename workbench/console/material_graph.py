"""Evaluate the validated PBR instruction plan in bounded-size linear-light tiles."""
from paint_channels import LINEAR_BYTES, SRGB_BYTES
from paint_kernel import material_image_cache_kernel, material_plan_kernel


def image_reader():
    native = material_image_cache_kernel()
    if native is None:
        raise RuntimeError('缺少材质贴图缓存原生内核，请重新构建原生组件或更新桌面版')
    return native


def decode_image(file, mode, max_edge=None, profile=None):
    _,load = image_reader()
    return load(file, mode, max_edge, profile)


class PreviewImages:
    """Share exact decoded texels between frames of the interactive worker."""
    def __init__(self, budget=96 * 1024 * 1024, max_entries=16):
        self.budget, self.max_entries = budget, max_entries
        self._native = None

    @property
    def native(self):
        if self._native is None:
            cache,_ = image_reader()
            self._native = cache(self.budget,self.max_entries,preview=True)
        return self._native

    def stats(self):
        return self.native.stats()

    def load(self, file, mode='RGBA', max_edge=None, profile=None):
        _,load = image_reader()
        return load(file,mode,max_edge,profile,cache=self.native)


class MaterialImages:
    def __init__(self, assets, memory_limit=256 * 1024 * 1024, preview=None):
        self.assets = assets
        self.memory_limit = memory_limit
        self.preview = preview
        self.cache = None
        self.spill = False

    def __enter__(self):
        self.spill = True
        return self

    def __exit__(self, *error):
        self.cache = None
        self.spill = False

    def stats(self):
        return self.cache.stats() if self.cache else (0,0)

    def load(self, asset, mode='RGBA', profile=None):
        cache,load = image_reader()
        if self.cache is None:
            self.cache = cache(self.memory_limit)
        preview = self.preview.native if self.preview else None
        return load(self.assets[asset],mode,profile=profile,cache=self.cache,preview=preview,spill=self.spill)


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
