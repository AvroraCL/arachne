"""Eight-channel storage: encoded tangent normal, linear scalars, sRGB colors."""
import numpy as np
from image_color_spaces import decode
from paint_kernel import material_pixels_kernel, material_texture_kernel

CHANNELS = dict(color=slice(0,3), metallic=3, roughness=4, normal=slice(5,8),
                height=8, emission=slice(9,12), alpha=12, ao=13)
DEFAULTS = dict(color='#262a30', metallic=0, roughness=.46, normal='#8080ff',
                height=.5, emission='#000000', alpha=1, ao=1)
RGB = {'color','normal','emission'}
SRGB = {'color','emission'}
LINEAR_BYTES = np.arange(256,dtype=np.float32)/255
SRGB_BYTES = decode(LINEAR_BYTES)

def sample_texture(image,u,v,*,srgb,repeat=False,image_node=False,premultiply=False,flip_v=False):
    sample = material_texture_kernel()
    if sample is None:
        raise ValueError('材质贴图采样需要新版 Rust 内核，请重新构建工作台')
    return sample(image,u,v,2 if image_node else int(repeat),SRGB_BYTES if srgb else LINEAR_BYTES,
                  LINEAR_BYTES,premultiply=premultiply,flip_v=flip_v)

def enabled_base(paint):
    return {name:paint['base'].get(name,DEFAULTS[name]) if paint.get('baseChannels',{}).get(name,True) else DEFAULTS[name]
            for name in CHANNELS}

def channel_value(name, value, decode_color):
    if name in SRGB:
        return decode_color(value)
    if name == 'normal':
        return np.array(list(bytes.fromhex(value[1:])),dtype=np.float32)/255
    return value

def material_values(values, decode_color):
    result=np.empty(14,dtype=np.float32)
    for name,part in CHANNELS.items():
        result[part]=channel_value(name,values.get(name,DEFAULTS[name]),decode_color)
    return result

def write_material_pixels(source, destination, *, normalize):
    pack = material_pixels_kernel()
    if pack is None:
        raise ValueError('材质像素编码需要新版 Rust 内核，请重新构建工作台')
    if not pack(source,destination,normalize):
        raise ValueError('材质像素输出缓冲区格式无效')
