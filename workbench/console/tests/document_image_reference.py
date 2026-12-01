"""Previous Pillow image stages used to check the Rust document path."""
from io import BytesIO
from struct import pack, unpack

import numpy as np
from PIL import Image, PngImagePlugin
from tests.python_reference.image_color_spaces import (GRAY_SPACES, PROFILED_SPACES, convert_pixels, decode,
                                gray16_to_working_bytes, profile_bytes)


# PNG third edition, full-range RGB cICP (H.273 primaries, transfer).
_PNG_SPACES = {(1,13):'srgb', (12,13):'display-p3', (1,8):'linear-srgb',
               (12,8):'linear-p3', (9,8):'linear-rec2020', (1,1):'rec709',
               (9,14):'rec2020', (9,15):'rec2020'}


def png_cicp_space(codes, tagged):
    primaries,transfer,matrix,full = codes
    if matrix==0 and full==1 and (space := _PNG_SPACES.get((primaries,transfer))):
        return space
    if tagged:
        return None
    if transfer in (16,18):
        curve = 'PQ' if transfer==16 else 'HLG'
        raise ValueError('此 PNG 使用 HDR '+curve+'，请先转为 SDR，或用数据模式读取原始通道')
    raise ValueError('PNG cICP 颜色编码暂不支持，请指定对应的源配置或转为全范围 RGB')


def input_space_from_tags(space,source,named,srgb,linear,authored=False):
    if space == 'linear':
        return 'linear',None
    if named:
        source = profile_bytes(named)
    if authored and not source:
        return space,None
    if not source and linear and not srgb:
        if space not in PROFILED_SPACES:
            return 'linear',None
        source = profile_bytes('linear-srgb')
    if source or space in PROFILED_SPACES:
        target = space if space in PROFILED_SPACES else 'srgb'
        source,target_profile = source or profile_bytes('srgb'),profile_bytes(target)
        return target,None if source==target_profile else (source,target_profile)
    return ('srgb' if srgb else space),None


def png_source_space(image):
    if image.format != 'PNG' or image.fp is None:
        return None
    stream = image.fp
    original = stream.tell()
    try:
        stream.seek(8)
        while True:
            header = stream.read(8)
            if len(header) != 8:
                return None
            size, kind = unpack('>I4s', header)
            if kind in (b'IDAT', b'IEND'):
                return None
            if kind == b'cICP':
                if size != 4:
                    return None
                codes = stream.read(4)
                if len(codes) != 4:
                    return None
                return png_cicp_space(codes,image.info.get('icc_profile') or 'srgb' in image.info)
            stream.seek(size + 4, 1)
    finally:
        stream.seek(original)


def image_input(image, space, box=None, authored=False):
    info = image.info
    named = png_source_space(image) if space!='linear' and not authored else None
    transfer,conversion = input_space_from_tags(space,info.get('icc_profile'),named,'srgb' in info,
                                                info.get('gamma')==1,authored)
    rgba = np.asarray(gray16_to_working_bytes(image.crop(box) if box else image).convert('RGBA'))
    return (convert_pixels(rgba,*conversion) if conversion is not None else rgba),transfer


def premultiply(pixels, transfer):
    result = pixels.astype(np.float32)/255
    result[..., :3] = decode(result[..., :3],transfer)*result[..., 3:]
    return result


def placed_pixels(file, space, authored=False):
    with Image.open(file) as image:
        pixels, transfer = image_input(image,space,authored=authored)
    return premultiply(pixels,transfer)


def checkpoint_pixels(file, size, space, window=None):
    box = None
    if window:
        x,y,side = window
        box = (x,y,x+side,y+side)
    with Image.open(file) as image:
        pixels, transfer = image_input(image,space,box)
    step = len(pixels) // size
    if step == 1:
        return premultiply(pixels[::-1],transfer).reshape(-1,4)
    center = np.arange(size) * step + step // 2
    result = np.zeros((size,size,4),dtype=np.float32)
    for rows in (center-1, center):
        for columns in (center-1, center):
            result += premultiply(pixels[rows[:,None], columns],transfer)*.25
    return result[::-1].reshape(-1,4)


def resize_pixels(pixels, target, box=None):
    return np.asarray(Image.fromarray(pixels).resize(target,Image.Resampling.BICUBIC,box=box))


def image_affine(layer, width, height, size):
    angle = np.radians(layer['rotation'])
    c,s = np.cos(angle),np.sin(angle)
    k = max(width,height)/size/layer['scale']
    sx,sy = layer['stretch']
    cx,cy = layer['x']*size,layer['y']*size
    return c*k/sx,s*k/sx,width/2-(c*cx+s*cy)*k/sx,-s*k/sy,c*k/sy,height/2-(-s*cx+c*cy)*k/sy


def affine_pixels(raw, extent, affine):
    bands = [np.asarray(Image.fromarray(raw[:,:,channel]).transform(
        extent,Image.Transform.AFFINE,affine,resample=Image.Resampling.BILINEAR)) for channel in range(4)]
    return np.stack(bands,axis=-1)[::-1].reshape(-1,4)


def png_bytes(pixels, space=None, target=None):
    if target and target!=space:
        pixels = convert_pixels(pixels,profile_bytes(space),profile_bytes(target))
        space = target
    image = Image.fromarray(pixels)
    if space in GRAY_SPACES:
        image = Image.merge('LA',(image.getchannel('R'),image.getchannel('A')))
    metadata = PngImagePlugin.PngInfo()
    if space == 'srgb':
        metadata.add(b'sRGB', bytes([0]))
    elif space == 'linear':
        metadata.add(b'gAMA', pack('>I',100000))
    out = BytesIO()
    image.save(out,format='PNG',pnginfo=metadata,
               icc_profile=profile_bytes(space) if space in PROFILED_SPACES else None,compress_level=3)
    return out.getvalue()
