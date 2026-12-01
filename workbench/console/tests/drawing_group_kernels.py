"""Exercise the native group plane operations against independent pixel references."""

from tests.python_reference.paint_kernel import (
    BLEND_MODE_CODES,
    _composite_tone_options, _drawing_mask_arg, _drawing_mask_type, native_paint_library,
)


def document_group_kernels():
    from ctypes import POINTER, byref, c_bool, c_char_p, c_float, c_size_t, c_ssize_t, c_uint8
    import numpy as np

    library = native_paint_library()
    blend = getattr(library,'arachne_composite_document_buffer_v4',None)
    interpolate = getattr(library,'arachne_resolve_document_group_v3',None)
    trim = getattr(library,'arachne_mask_document_buffer_v2',None)
    if blend is None or interpolate is None or trim is None:
        return None
    Options,tone_options = _composite_tone_options()
    source = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED'))
    target = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    drawing_mask = POINTER(_drawing_mask_type())
    blend.argtypes = [target,source,c_size_t,c_size_t,c_float,c_uint8,POINTER(Options),
                      c_ssize_t,c_char_p,c_size_t,POINTER(c_float),drawing_mask]
    blend.restype = c_bool
    interpolate.restype = trim.restype = None
    interpolate.argtypes = [target,source,c_size_t,c_size_t,c_float,drawing_mask]
    trim.argtypes = [target,c_size_t,drawing_mask]

    def plane_window(result,pixels,pick):
        if result.shape!=pixels.shape or result.shape[1:]!=(4,):
            raise ValueError('绘制图层组的颜色缓冲区格式无效')
        if pick and pick[2]:
            offset = pick[0]
            return result[offset:offset+1],pixels[offset:offset+1],offset
        return result,pixels,0

    def composite(result,pixels,opacity,mode,*,mask=None,tone=None,space='srgb',pick=None):
        result,pixels,offset = plane_window(result,pixels,pick)
        options = tone_options(tone) if tone and mask is None else None
        space = space.encode('utf8')
        sample = pick[0]-offset if pick else -1
        picked = c_float()
        assert blend(result,pixels,len(result),offset,opacity,BLEND_MODE_CODES[mode],
                     byref(options) if options is not None else None,sample,space,len(space),
                     byref(picked),_drawing_mask_arg(mask))
        return picked.value if picked.value>=0 else None

    def mix(result,pixels,opacity,mask=None,pick=None):
        result,pixels,offset = plane_window(result,pixels,pick)
        interpolate(result,pixels,len(result),offset,opacity,_drawing_mask_arg(mask))

    def mask_group(pixels,mask):
        trim(pixels,len(pixels),byref(mask.descriptor))

    return composite,mix,mask_group
