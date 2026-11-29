"""Color transforms and compositing math for editable image layers."""
import numpy as np
from paint_kernel import blend_rgb_kernel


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
    if (native := blend_rgb_kernel()) is not None:
        result = native(base,source,mode)
        if result is not None:
            return result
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
