"""Selection compatibility oracles for the native drawing regression tests."""
import math

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

from tests.python_reference.image_filters import alpha_bounds
from tests.python_reference.image_color_spaces import encode
from tests.python_reference.image_raster_tools import connected_area
from tests.python_reference.paint_kernel import path_selection_kernel, selection_mask_kernels


def rgba_bytes(alpha, premult, encode):
    rgb = np.divide(premult, alpha[:, None], out=np.zeros_like(premult), where=alpha[:, None]>0)
    if encode:
        rgb = encode(rgb)
    return np.rint(np.clip(np.column_stack((rgb, alpha)), 0, 1)*255).astype(np.int16)


def flood_matches(affected,alpha,premult,width,bounds,seed,tolerance,space):
    row0,row1,col0,col1 = bounds
    transfer = None if space=='linear' else lambda rgb: encode(rgb,space)
    sample = np.zeros(4, dtype=np.int16)
    index = np.searchsorted(affected, seed)
    if alpha is not None and index < len(affected) and affected[index] == seed:
        sample = rgba_bytes(alpha[index:index+1], premult[index:index+1], transfer)[0]
    matching = np.full((row1-row0,col1-col0),np.max(np.abs(sample))<=tolerance,dtype=bool)
    if alpha is not None:
        first,last = np.searchsorted(affected,[row0*width,row1*width])
        for start in range(first,last,131072):
            stop = min(start+131072,last)
            rows,columns = np.divmod(affected[start:stop],width)
            valid = (columns>=col0)&(columns<col1)
            colors = rgba_bytes(alpha[start:stop][valid],premult[start:stop][valid],transfer)
            matching[rows[valid]-row0,columns[valid]-col0] = (np.abs(colors-sample)<=tolerance).all(axis=1)
    return matching


def flood_samples(matching,selection,weighted,width,top,left,row,column,opacity,contiguous):
    if selection is not None:
        matching &= selection > 0
    if contiguous:
        matching = connected_area(matching,row,column)
    rows,columns = np.divmod(np.flatnonzero(matching),matching.shape[1])
    ids = ((rows+top)*width+columns+left).astype(np.int32)
    weights = np.full(len(ids),opacity,dtype=np.float32)
    if weighted:
        weights *= selection[rows,columns]/255
    return ids,weights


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


def grow_selection(pixels, radius, expand):
    combine = np.maximum if expand else np.minimum
    for axis in (0,1):
        lines = np.moveaxis(pixels,axis,0)
        padded = np.pad(lines,((radius,radius),(0,0)),mode='edge')
        length = 2*radius+1
        base,span = padded,1
        while span*2 <= length:
            base = combine(base[:-span],base[span:])
            span *= 2
        count = len(lines)
        pixels = np.moveaxis(combine(base[:count],base[length-span:length-span+count]),0,axis)
    return pixels


def feather_selection_pixels(pixels,radius):
    return np.asarray(Image.fromarray(pixels).filter(ImageFilter.GaussianBlur(radius)))


def refine_local_edge(pixels, edge, rgba):
    size = len(pixels)
    points = np.asarray(edge['points'])*size
    radius,amount = edge['radius'],edge['amount']
    margin = radius+max(abs(amount),4)+8
    x0,y0 = np.maximum(0,np.floor(points.min(axis=0)-margin)).astype(int)
    x1,y1 = np.minimum(size,np.ceil(points.max(axis=0)+margin)).astype(int)
    crop = pixels[y0:y1,x0:x1]
    local = points-np.array([x0,y0])
    stencil = Image.new('L',(x1-x0,y1-y0))
    draw = ImageDraw.Draw(stencil)
    if len(local)>1:
        draw.line(list(map(tuple,local)),fill=255,width=max(1,round(radius*1.6)),joint='curve')
    for x,y in local:
        r = radius*.8
        draw.ellipse((x-r,y-r,x+r,y+r),fill=255)
    stencil = feather_selection_pixels(np.asarray(stencil),radius*.12)
    read = rgba if callable(rgba) else lambda x,y,w,h: rgba[y:y+h,x:x+w]
    tile = read(x0,y0,x1-x0,y1-y0)
    def swatch(key):
        if key not in edge:
            return (0,0,0,0)
        x,y = np.minimum(size-1,(np.asarray(edge[key])*size).astype(int))
        return read(x,y,1,1)[0,0]

    keys = ('foreground','background')
    anchors = [swatch(key) for key in keys]
    reach = max(2,abs(amount))
    interior = max(1,reach//3)
    blur = gaussian_box(max(3,reach*.65))
    weight = stencil.astype(np.float32)/255
    image = tile[:,:,:3].astype(np.float32)/255
    alpha = tile[:,:,3]
    original = crop.astype(np.float32)/255
    def reference(anchor,eligible):
        if anchor[3]:
            return anchor[:3].astype(np.float32)/255
        samples = image[(weight>.05)&(alpha>0)&eligible][::4]
        return np.median(samples,axis=0) if len(samples) else None
    foreground = reference(anchors[0],original>.90)
    background = reference(anchors[1],original<.10)
    if foreground is None or background is None:
        raise ValueError('请在原图取样前景和背景，再拖动需要细化的边缘')
    eroded = grow_selection(crop,interior,False)
    dilated = grow_selection(crop,interior,True)

    def local_reference(known, sample, anchored):
        weights = known.astype(np.float32)
        values = np.empty((*weights.shape,4),dtype=np.float32)
        values[:,:,:3] = image*weights[:,:,None]
        values[:,:,3] = weights
        blur_gaussian(values,*blur)
        prior = .045 if anchored else .015
        return (values[:,:,:3]+sample*prior)/(values[:,:,3:]+prior),values[:,:,3]

    fg,fg_support = local_reference((eroded>240)&(alpha>0),foreground,'foreground' in edge)
    bg,bg_support = local_reference((dilated<15)&(alpha>0),background,'background' in edge)
    axis = fg-bg
    norm = np.sum(axis*axis,axis=2)
    difference = image-bg
    blend = np.clip(np.sum(difference*axis,axis=2)/np.maximum(norm,1e-6),0,1)
    residual = np.linalg.norm(difference-blend[:,:,None]*axis,axis=2)
    band = grow_selection(crop,reach,True).astype(np.float32)-grow_selection(crop,reach,False)
    supported = np.clip(np.minimum(fg_support,bg_support)*18,0,1)
    contrast = np.clip((np.sqrt(norm)-.05)/.15,0,1)
    confidence = np.clip(1-residual/(.07+np.sqrt(norm)*.2),0,1)*supported*contrast
    # Estimate coverage from the original mixtures only within the swept
    # edge band. Model disagreement leaves the original alpha alone.
    weight *= (band/255)*confidence*(alpha>0)
    target = blend*255
    crop[:] = np.rint(crop+(target.astype(np.float32)-crop)*weight).astype(np.uint8)
    return pixels


def gaussian_box(radius):
    # Three extended box passes approximate a Gaussian. Fractional outer taps
    # match the requested variance and keep small radii smooth in live previews.
    variance = radius * radius / 3
    half = int((math.sqrt(1 + 12 * variance) - 1) / 2)
    width = 2 * half + 1
    inner_variance = half * (half + 1) / 3
    edge = width * (variance - inner_variance) / (2 * ((half + 1) ** 2 - variance))
    return half, min(1, max(0, edge))


def blur_gaussian(pixels, half, edge):
    padding = half + 1
    width = 2 * half + 1
    for _ in range(3):
        for axis in (0, 1):
            lines = np.moveaxis(pixels, axis, 0)
            length = len(lines)
            if length < 2:
                continue
            # Process independent scan lines in strips to keep scratch memory
            # small. Clamping at the canvas edge preserves solid backgrounds.
            for start in range(0, lines.shape[1], 32):
                strip = lines[:, start:start + 32]
                samples = np.pad(strip, ((padding, padding), (0, 0), (0, 0)), mode='edge')
                totals = np.cumsum(samples, axis=0, dtype=np.float64)
                core = totals[width:width + length] - totals[:length]
                outer = samples[:length] + samples[width + 1:width + 1 + length]
                strip[:] = (core + edge * outer) / (width + 2 * edge)


def edge_inspection_pixels(pixels,mask,view):
    if view == 'coverage':
        result = np.empty((*mask.shape,4), dtype=np.uint8)
        result[:,:,:3] = (209,42,49)
        result[:,:,3] = np.rint(mask*.58)
        return result
    from PIL import ImageChops
    rgba = Image.fromarray(pixels)
    coverage = Image.fromarray(mask)
    if view == 'overlay':
        red = Image.new('RGBA',rgba.size,(209,42,49,255))
        red.putalpha(ImageChops.invert(coverage).point(lambda n: n*.58))
        rgba.alpha_composite(red)
        return np.asarray(rgba)
    rgba.putalpha(ImageChops.multiply(rgba.getchannel('A'),coverage))
    background = Image.new('RGBA',rgba.size,'black' if view=='black' else 'white')
    background.alpha_composite(rgba)
    return np.asarray(background)


def selection_pixels(surface, shape):
    from tests.python_reference.image_documents import selection_tile

    size = surface.uv_shape[0]
    pixels = np.zeros((size,size), dtype=np.uint8)
    if shape is not None:
        tile,(x,y) = selection_tile(surface,shape)
        height,width = tile.shape
        pixels[y:y+height,x:x+width] = tile
    return pixels


def guided_document_reply(size, previous, edge, rgba, assets=None, frame=(0,0,4096,4096)):
    from io import BytesIO
    import json
    from unittest.mock import patch
    from tests.python_reference.image_documents import image_selection_sample

    read = rgba if callable(rgba) else lambda x,y,w,h: rgba[y:y+h,x:x+w]
    with patch('tests.python_reference.image_documents.edge_pixels',return_value=read):
        reply = image_selection_sample(
            {'colorSpace':'srgb','frame':frame},assets or {},
            dict(source='refine',operation='localEdge',previous=previous,edge=edge),size)
    length = int.from_bytes(reply[:4],'big')
    meta = json.loads(reply[4:4+length])
    if meta is None:
        assert len(reply)==8
        return np.zeros((size,size),np.uint8),meta
    with Image.open(BytesIO(reply[4+length:])) as mask:
        assert mask.mode=='L' and mask.size==(size,size)
        return np.asarray(mask),meta


def guided_bitmap_reply(mask, edge, rgba):
    from pathlib import Path
    from tempfile import TemporaryDirectory

    with TemporaryDirectory() as folder:
        path = Path(folder)/'coverage.png'
        Image.fromarray(mask).resize((4096,4096),Image.Resampling.NEAREST).save(path)
        pixels,_ = guided_document_reply(len(mask),dict(rect=[0,0,1,1],coverage='mask'),edge,rgba,{'mask':str(path)})
        return pixels
