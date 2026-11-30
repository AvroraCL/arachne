"""Apply Rust's pixel-aligned border to Blender and verify the stored bounds."""
from ctypes import POINTER, c_bool, c_double, c_uint32
from functools import lru_cache

from native_paint_library import native_paint_library


Border = c_double * 4
PixelRegion = c_uint32 * 6


@lru_cache(maxsize=1)
def region_kernels():
    library = native_paint_library()
    encode = getattr(library, 'arachne_blender_render_border_v1', None)
    decode = getattr(library, 'arachne_blender_render_pixels_v1', None)
    if encode is None or decode is None:
        raise RuntimeError('缺少 Rust 渲染区域组件，请重新构建原生组件或更新桌面版')
    encode.argtypes = [c_uint32, c_uint32, POINTER(Border), POINTER(Border)]
    encode.restype = c_bool
    decode.argtypes = [c_uint32, c_uint32, POINTER(Border), c_bool, POINTER(PixelRegion)]
    decode.restype = c_bool
    return encode, decode


def apply_render_region(scene, region):
    render = scene.render
    render.use_border = region is not None
    render.use_crop_to_border = bool(region and region['crop'])
    if not region:
        return None
    if not render.use_crop_to_border:
        render.image_settings.color_mode = 'RGBA'
    width, height = render.resolution_x, render.resolution_y
    encode, decode = region_kernels()
    border = Border()
    if region['frame'] != [width, height] or not encode(width, height, Border(*region['pixels']), border):
        raise ValueError('渲染区域与相机画面不一致')

    render.border_min_x, render.border_max_x = border[0], border[2]
    render.border_min_y, render.border_max_y = border[1], border[3]
    observed = Border(render.border_min_x, render.border_min_y, render.border_max_x, render.border_max_y)
    crop = render.use_crop_to_border
    result = PixelRegion()
    if not decode(width, height, observed, crop, result):
        raise ValueError('Blender 渲染边界无法对齐到请求的像素')
    actual = {'frame': [width, height], 'pixels': result[:4], 'crop': crop, 'output': result[4:]}
    if actual != region:
        raise ValueError('Blender 渲染边界无法对齐到请求的像素')
    return actual
