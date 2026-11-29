"""Selection compatibility oracles for the native drawing regression tests."""
import math

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

from image_documents import feather_selection_pixels
from image_filters import alpha_bounds
from paint_kernel import path_selection_kernel, selection_mask_kernels


def selection_outline(pixels):
    size = len(pixels)
    native = selection_mask_kernels()
    if native is not None:
        bounds = alpha_bounds(pixels,0)
        if bounds is None:
            return None
        top,bottom,left,right = bounds
        return {'rect':[left/size,top/size,right/size,bottom/size],
                'outline':{'size':512,'path':native[0](pixels,top,left)}}
    ys = np.flatnonzero(np.any(pixels,axis=1))
    if not len(ys):
        return None
    xs = np.flatnonzero(np.any(pixels,axis=0))
    # Marching ants are a display proxy. The stored coverage keeps all 4K values.
    steps = 512
    proxy = np.asarray(Image.fromarray(pixels).resize((steps,steps),Image.Resampling.BOX))
    selected = proxy >= min(128,max(1,int(proxy.max())//2))
    if not selected.any():
        selected[min(steps-1,ys[0]*steps//size),min(steps-1,xs[0]*steps//size)] = True
    edges = []
    for axis,command in [(0,'H'),(1,'V')]:
        grid = selected if axis==0 else selected.T
        borders = np.diff(np.pad(grid,((1,1),(0,0))),axis=0)
        for line,row in enumerate(borders):
            corners = np.flatnonzero(np.diff(row,prepend=False,append=False))
            for start,end in zip(corners[::2],corners[1::2]):
                x,y = (start,line) if axis==0 else (line,start)
                edges.append(f'M{x} {y}{command}{end}')
    return {'rect':[xs[0]/size,ys[0]/size,(xs[-1]+1)/size,(ys[-1]+1)/size],
            'outline':{'size':steps,'path':''.join(edges)}}


def combine_selection_pixels(base, sampled, operation):
    native = selection_mask_kernels()
    if native is not None:
        return native[1](base,sampled,operation)
    if operation=='invert':
        return 255-base
    if operation=='add':
        return np.maximum(base,sampled)
    if operation=='subtract':
        return np.minimum(base,255-sampled)
    if operation=='subtractCoverage':
        return base-np.minimum(base,sampled)
    return np.minimum(base,sampled)


def smooth_selection_pixels(pixels,radius):
    native = selection_mask_kernels()
    if native is not None:
        return native[2](pixels,radius)
    filtered = Image.fromarray(pixels).filter(ImageFilter.BoxBlur(radius))
    return np.clip((np.asarray(filtered).astype(np.int16)-96)*4,0,255).astype(np.uint8)


def path_selection(vertices, size, feather):
    if (native := path_selection_kernel()) is not None:
        result = native(vertices,size)
        return feather_selection_pixels(result,feather) if feather else result
    # Supersample the curved boundary in strips to keep the 4K mask's edges
    # independent of the editor zoom and bound the temporary allocation.
    scale = 4
    points = [(x*size*scale,y*size*scale) for x,y in vertices]
    result = np.zeros((size,size),dtype=np.uint8)
    top = max(0,math.floor(min(y for _,y in points)/scale))
    bottom = min(size,math.ceil(max(y for _,y in points)/scale))
    for start in range(top,bottom,128):
        height = min(128,bottom-start)
        tile = Image.new('L',(size*scale,height*scale))
        ImageDraw.Draw(tile).polygon([(x,y-start*scale) for x,y in points],fill=255)
        result[start:start+height] = np.asarray(tile.resize((size,height),Image.Resampling.BOX))
    if feather:
        return feather_selection_pixels(result,feather)
    return result
