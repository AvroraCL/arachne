"""NumPy reference for editable drawing blend modes and tone gates."""
import numpy as np
from tests.python_reference.image_color_spaces import encode


def luminosity(rgb):
    return rgb[:,0]*.3+rgb[:,1]*.59+rgb[:,2]*.11


def set_luminosity(rgb, target):
    shifted = rgb+(target-luminosity(rgb))[:,None]
    low, high = shifted.min(axis=1), shifted.max(axis=1)
    below, above = low < 0, high > 1
    if np.any(below):
        y = target[below,None]
        shifted[below] = y+(shifted[below]-y)*y/np.maximum(y-low[below,None],1e-8)
    if np.any(above):
        y = target[above,None]
        shifted[above] = y+(shifted[above]-y)*(1-y)/np.maximum(high[above,None]-y,1e-8)
    return np.clip(shifted,0,1)


def set_saturation(rgb, span, desired):
    return (rgb-rgb.min(axis=1,keepdims=True))*np.divide(desired,span,out=np.zeros_like(span),where=span>0)[:,None]


def blend_rgb(base, source, mode):
    if mode == 'normal':
        return source
    if mode in ('color','luminosity','hue','saturation') and base.ndim>2:
        return blend_rgb(base.reshape(-1,3),source.reshape(-1,3),mode).reshape(base.shape)
    if mode == 'multiply':
        return base * source
    if mode == 'screen':
        return base + source - base * source
    if mode in ('overlay', 'hardLight'):
        pivot = base if mode == 'overlay' else source
        return np.where(pivot <= .5, 2 * base * source, 1 - 2 * (1 - base) * (1 - source))
    if mode == 'softLight':
        curve = np.where(base <= .25, ((16 * base - 12) * base + 4) * base, np.sqrt(np.maximum(base, 0)))
        return np.where(source <= .5, base - (1 - 2 * source) * base * (1 - base),
                        base + (2 * source - 1) * (curve - base))
    if mode == 'darken':
        return np.minimum(base, source)
    if mode == 'lighten':
        return np.maximum(base, source)
    if mode == 'colorDodge':
        return np.where(base <= 0, 0, np.minimum(1, base / np.maximum(1 - source, 1e-8)))
    if mode == 'colorBurn':
        return np.where(base >= 1, 1, 1 - np.minimum(1, (1 - base) / np.maximum(source, 1e-8)))
    if mode == 'linearDodge':
        return np.minimum(1, base + source)
    if mode == 'linearBurn':
        return np.maximum(0, base + source - 1)
    if mode == 'difference':
        return np.abs(base - source)
    if mode == 'exclusion':
        return base + source - 2 * base * source
    if mode == 'subtract':
        return np.maximum(0, base - source)
    if mode == 'divide':
        return np.minimum(1, base / np.maximum(source, 1e-8))
    if mode == 'color':
        return set_luminosity(source,luminosity(base))
    if mode == 'luminosity':
        return set_luminosity(base,luminosity(source))
    if mode in ('hue','saturation'):
        back_span,source_span = np.ptp(base,axis=1),np.ptp(source,axis=1)
        hue = set_saturation(source,source_span,back_span) if mode=='hue' else set_saturation(base,back_span,source_span)
        return set_luminosity(hue,luminosity(base))
    raise ValueError('Unknown image blend mode')


def tone_coverage(pixels, stops, space):
    if stops == [0,0,255,255]:
        return 1
    alpha = pixels[:,3:]
    rgb = np.divide(pixels[:,:3],alpha,out=np.zeros_like(pixels[:,:3]),where=alpha>0)
    if space != 'linear':
        rgb = encode(rgb,space)
    gray = (.2126*rgb[:,0]+.7152*rgb[:,1]+.0722*rgb[:,2])*255
    low,full_low,full_high,high = stops
    dark = np.clip((gray-low)/(full_low-low),0,1) if full_low>low else gray>=low
    light = np.clip((high-gray)/(high-full_high),0,1) if high>full_high else gray<=high
    return np.minimum(dark,light)[:,None]


def composite_tile(result, ids, pixels, opacity, mode, clipped=False, blend_if=None, space='srgb', sample=None):
    if not len(ids):
        return
    if clipped:
        keep = result[ids,3]>0
        ids,pixels = ids[keep],pixels[keep]
        if isinstance(opacity,np.ndarray):
            opacity = opacity[keep]
        if not len(ids):
            return
    back = None
    if blend_if:
        back = result[ids]
        back_alpha = back[:, 3:]
        source = tone_coverage(pixels,blend_if['source'],space)
        backdrop = tone_coverage(back,blend_if['backdrop'],space)
        opacity = opacity * source * (1-back_alpha+back_alpha*backdrop)
    source_alpha = pixels[:, 3:]*opacity
    coverage = None
    if sample is not None and ids[0] <= sample <= ids[-1]:
        pos = np.searchsorted(ids, sample)
        if ids[pos] == sample:
            coverage = float(source_alpha[pos,0])
    if back is None:
        back = result[ids]
    back_alpha = back[:, 3:]
    if clipped or mode != 'normal':
        source = np.divide(pixels[:, :3], pixels[:, 3:], out=np.zeros_like(pixels[:, :3]), where=pixels[:, 3:]>0)
        base = np.divide(back[:, :3], back_alpha, out=np.zeros_like(back[:, :3]), where=back_alpha>0)
        mixed = blend_rgb(base, source, mode)
        if clipped:
            result[ids, :3] = back[:, :3] + (mixed*back_alpha-back[:, :3])*source_alpha
            return coverage
        premult = source_alpha*((1-back_alpha)*source+back_alpha*mixed)
    else:
        premult = pixels[:, :3]*opacity
    result[ids, :3] = back[:, :3]*(1-source_alpha)+premult
    result[ids, 3:] = source_alpha+back_alpha*(1-source_alpha)
    return coverage


def clean_edge_colors(pixels, coverage, treatment, color):
    background = np.asarray(color(treatment['color']))
    coverage = coverage[:,None]
    weight = np.clip((coverage-.02)/.12,0,1)*(coverage<.999)*treatment['amount']
    alpha = pixels[:,3:]
    cleaned = np.clip((pixels[:,:3]-alpha*background*(1-coverage))/np.maximum(.02,coverage),0,alpha)
    pixels[:,:3] += (cleaned-pixels[:,:3])*weight
    return pixels


def occupied_tiles(pixels):
    """Reference tiles from a bottom-up premultiplied RGBA plane."""
    for start in range(0,len(pixels),131072):
        tile = pixels[start:start+131072]
        ids = np.flatnonzero(tile[:,3]>0)
        if len(ids):
            yield ids+start, tile[ids]


def encode_document_reference(result, space):
    """Straight working-space bytes with the document's original NumPy rounding."""
    from tests.python_reference.image_color_spaces import encode
    out = np.zeros((len(result),4),dtype=np.uint8)
    for start in range(0,len(result),131072):
        part = result[start:start+131072]
        active = np.flatnonzero(part[:,3]>0)
        if not len(active):
            continue
        if len(active)==len(part):
            active = slice(None)
        pixels = part[active]
        rgb = pixels[:,:3]/pixels[:,3:]
        if space!='linear':
            rgb = encode(rgb,space)
        tile = out[start:start+len(part)]
        tile[active,:3] = np.rint(np.clip(rgb,0,1)*255)
        tile[active,3] = np.rint(np.clip(pixels[:,3],0,1)*255)
    return out
