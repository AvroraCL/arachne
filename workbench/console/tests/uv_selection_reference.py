"""Pixel reference for authored selections, using NumPy and Pillow."""
import math

import numpy as np
from PIL import Image, ImageFilter


def bounds(surface, rect, feather=0):
    h, w = surface.uv_shape
    raster, ox, oy = getattr(surface, 'uv_window', (w, 0, 0))
    raster_y = raster if surface.window else h
    u0, v0, u1, v1 = rect
    x0, x1 = (math.ceil(u * raster - .5) - ox for u in (u0, u1))
    y0, y1 = (raster_y - math.ceil(v * raster_y - .5) - oy for v in (v1, v0))
    x0, x1 = (min(w, max(0, x)) for x in (x0, x1))
    y0, y1 = (min(h, max(0, y)) for y in (y0, y1))
    pad = math.ceil(3 * feather * w / 4096) + 1 if feather else 0
    return max(0, y0-pad), min(h, y1+pad), max(0, x0-pad), min(w, x1+pad)


def polygon(surface, rect, shape):
    y0, y1, x0, x1 = bounds(surface, rect)
    raster, ox, oy = getattr(surface, 'uv_window', (surface.uv_shape[1], 0, 0))
    regions = shape.get('regions', [[shape['polygon']]] if 'polygon' in shape else [])
    result = np.full((y1-y0, x1-x0), not regions, dtype=bool)
    for region in regions:
        x, y = np.concatenate(region).T
        nx, ny = np.concatenate([np.roll(ring, -1, axis=0) for ring in region]).T
        for row in range(y0, y1):
            v = 1 - (row+oy+.5)/raster
            crosses = (y > v) != (ny > v)
            intersections = x[crosses] + (v-y[crosses])*(nx[crosses]-x[crosses])/(ny[crosses]-y[crosses])
            edges = np.clip(np.ceil(np.sort(intersections)*raster-.5).astype(int)-ox, x0, x1)-x0
            for left, right in zip(edges[::2], edges[1::2]):
                result[row-y0,left:right] = True
    return result


def tile(surface, rect, shape):
    y0, y1, x0, x1 = bounds(surface, rect)
    if 'coverage' in shape:
        pixels = surface.selection_image[1][y0:y1,x0:x1]
    elif not shape.get('feather'):
        return polygon(surface, rect, shape)
    else:
        pixels = polygon(surface, rect, shape).astype(np.uint8)*255
    feather = shape.get('feather', 0)
    if not feather:
        return pixels
    top, bottom, left, right = bounds(surface, rect, feather)
    padded = np.zeros((bottom-top, right-left), dtype=np.uint8)
    padded[y0-top:y1-top,x0-left:x1-left] = pixels
    return np.asarray(Image.fromarray(padded).filter(ImageFilter.GaussianBlur(feather*surface.uv_shape[1]/4096)))


def weights(surface, ids, rect, shape):
    h, w = surface.uv_shape
    rows, columns = np.divmod(ids, w)
    if not (shape.get('feather') or any(key in shape for key in ('coverage','polygon','regions'))):
        raster, ox, oy = getattr(surface, 'uv_window', (w, 0, 0))
        u = (columns+ox+.5)/raster
        v = 1-(rows+oy+.5)/(raster if surface.window else h)
        left, bottom, right, top = rect
        return (u>=left)&(u<right)&(v>=bottom)&(v<top)
    y0, y1, x0, x1 = bounds(surface, rect, shape.get('feather', 0))
    cover = tile(surface, rect, shape)
    inside = (rows>=y0)&(rows<y1)&(columns>=x0)&(columns<x1)
    selected = cover[rows[inside]-y0,columns[inside]-x0]
    result = np.zeros(ids.shape,dtype=np.bool_ if cover.dtype==np.bool_ else np.float32)
    result[inside] = selected if cover.dtype==np.bool_ else selected/255
    return result


def stroke(surface, shape):
    rect = shape['rect']
    y0, y1, x0, x1 = bounds(surface, rect, shape.get('feather', 0))
    h, w = surface.uv_shape
    cover = tile(surface, rect, shape)
    rows, cols = np.nonzero(surface.allowed.reshape(h,w)[y0:y1,x0:x1]& (cover>0))
    ids = ((rows+y0)*w+cols+x0).astype(np.int32)
    opacity = np.full(len(ids),shape['opacity'],dtype=np.float32)
    if cover.dtype!=np.bool_:
        opacity *= cover[rows,cols]/255
    return ids,opacity
