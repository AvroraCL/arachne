"""Eight-channel storage: encoded tangent normal, linear scalars, sRGB colors."""
import numpy as np
from image_color_spaces import decode, encode
from paint_kernel import material_graph_texture_kernel, material_pixels_kernel, material_texture_kernel

CHANNELS = dict(color=slice(0,3), metallic=3, roughness=4, normal=slice(5,8),
                height=8, emission=slice(9,12), alpha=12, ao=13)
DEFAULTS = dict(color='#262a30', metallic=0, roughness=.46, normal='#8080ff',
                height=.5, emission='#000000', alpha=1, ao=1)
RGB = {'color','normal','emission'}
SRGB = {'color','emission'}
LINEAR_BYTES = np.arange(256,dtype=np.float32)/255
SRGB_BYTES = decode(LINEAR_BYTES)

def sample_texture(image,u,v,*,srgb,repeat=False,image_node=False,premultiply=False):
    if (sample := material_texture_kernel()) is not None:
        mode = 2 if image_node else int(repeat)
        return sample(image,u,v,mode,SRGB_BYTES if srgb else LINEAR_BYTES,LINEAR_BYTES,premultiply=premultiply)

def sample_graph_texture(image,uv,srgb):
    if (sample := material_graph_texture_kernel()) is not None:
        return sample(image,uv,SRGB_BYTES if srgb else LINEAR_BYTES,LINEAR_BYTES)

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

def normalize_normals(result):
    normal=result[:,5:8]*2-1
    length=np.linalg.norm(normal,axis=1,keepdims=True)
    normal=np.divide(normal,length,out=np.tile([0.,0.,1.],(len(result),1)),where=length>1e-8)
    result[:,5:8]=normal*.5+.5

def write_material_pixels(source, destination, *, normalize):
    if (pack := material_pixels_kernel()) is not None and pack(source,destination,normalize):
        return
    working = source.copy()
    stride = destination.shape[1]
    if normalize and stride!=6:
        normalize_normals(working)
    for name in SRGB:
        part = CHANNELS[name]
        working[:,part] = encode(np.clip(working[:,part],0,1))
    packed = np.rint(np.clip(working,0,1)*255)
    if stride==14:
        destination[:] = packed
    else:
        destination[:,:5] = packed[:,:5]
        destination[:,5] = 0
        if stride==15:
            destination[:,6:] = packed[:,5:]
