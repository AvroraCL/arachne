"""Array reference for spatial filter cropping and compositing."""
import numpy as np

from tests.blend_reference import blend_rgb
from tests.python_reference.image_color_spaces import decode, encode
from tests.selection_reference import blur_gaussian, gaussian_box


def sharpen_tile(back, blurred, params, space, mode):
    alpha, blurred_alpha = back[:, :, 3:], blurred[:, :, 3:]
    base = np.divide(back[:, :, :3], alpha, out=np.zeros_like(back[:, :, :3]), where=alpha > 0)
    low = np.divide(blurred[:, :, :3], blurred_alpha, out=base.copy(), where=blurred_alpha > 0)
    signal, smooth = encode(base,space), encode(low,space)
    detail = signal - smooth
    if params['threshold']:
        detail *= np.max(np.abs(detail), axis=2, keepdims=True) >= params['threshold'] / 255
    sharpened = np.clip(signal + detail * (params['amount'] / 100), 0, 1)
    color = decode(sharpened,space)
    blurred[:, :, :3] = blend_rgb(base, color, mode) * alpha if mode != 'normal' else color * alpha
    blurred[:, :, 3:] = alpha


def spatial_filter(result, layer, shape, space, clipped, mask):
    params, mode, opacity = layer['adjustment'], layer['blend'], layer['opacity']
    sharpen = params['type'] == 'unsharpMask'
    height, width = shape
    radius = params['radius'] * width / 4096
    if radius <= 0 or sharpen and (params['amount'] == 0 or params['threshold'] == 255):
        return
    half, edge = gaussian_box(radius)
    padding = 3 * (half + 1)
    canvas = result.reshape(height,width,4)
    rows, columns = np.nonzero(canvas[:,:,3]>0)
    if not len(rows):
        return
    top, bottom = max(0, rows.min()-padding), min(height, rows.max()+1+padding)
    left, right = max(0, columns.min()-padding), min(width, columns.max()+1+padding)
    back = canvas[top:bottom,left:right]
    filtered = back.copy()
    blur_gaussian(filtered, half, edge)
    amount = opacity if mask is None else opacity*mask.reshape(height,width)[top:bottom,left:right,None]
    if sharpen:
        sharpen_tile(back, filtered, params, space, mode)
    elif clipped or mode != 'normal':
        back_alpha, alpha = back[:, :, 3:], filtered[:, :, 3:]
        base = np.divide(back[:, :, :3], back_alpha, out=np.zeros_like(back[:, :, :3]), where=back_alpha > 0)
        color = np.divide(filtered[:, :, :3], alpha, out=base.copy(), where=alpha > 0)
        if mode != 'normal':
            color += back_alpha * (blend_rgb(base, color, mode) - color)
        if clipped:
            alpha[:] = back_alpha
        filtered[:, :, :3] = color * alpha
    back += (filtered - back) * amount
