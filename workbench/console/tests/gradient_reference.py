"""Independent NumPy reference for document gradient coverage and color."""

import math

import numpy as np

def gradient_amount(surface,gradient,ids,coords=None):
    x, y = gradient['start']
    dx, dy = np.asarray(gradient['end']) - (x, y)
    length_squared = dx*dx + dy*dy
    u, v = surface._texel_uv(ids) if coords is None else coords
    if gradient['kind'] == 'radial':
        t = np.sqrt(((u-x)**2 + (v-y)**2)/length_squared)
    else:
        t = ((u-x)*dx + (v-y)*dy)/length_squared
    return np.clip(t,0,1).astype(np.float32)


def gradient_tiles(surface, gradient, color, transform=None):
    size = surface.uv_shape[0]
    first, last = (np.r_[color(ink)*alpha, alpha].astype(np.float32)
                   for ink, alpha in zip(gradient['colors'], gradient['alpha']))
    rect = gradient.get('clip', (0, 0, 1, 1))
    shaped = 'polygon' in gradient or 'regions' in gradient or 'coverage' in gradient or gradient.get('feather')
    if transform is None:
        row0, row1, col0, col1 = surface._selection_bounds(rect, gradient)
    else:
        a,b,d,e,x,y = transform
        determinant = a*e-b*d
        row0,row1,col0,col1 = 0,size,0,size
        if 'clip' in gradient:
            low,high,left,right = surface._selection_bounds(rect, gradient)
            u,v = np.meshgrid([(left-.5)/size,(right+.5)/size],[1-(high+.5)/size,1-(low-.5)/size])
            mapped_x,mapped_y = a*u+d*v+x,b*u+e*v+y
            row0,row1 = max(0,math.floor((1-mapped_y.max())*size)),min(size,math.ceil((1-mapped_y.min())*size))
            col0,col1 = max(0,math.floor(mapped_x.min()*size)),min(size,math.ceil(mapped_x.max()*size))
    if row0>=row1 or col0>=col1:
        return
    selection = None
    if transform is not None and 'clip' in gradient:
        # Work in the authored selection once, then sample its coverage from
        # the destination. Soft edges stay editable after a layout transform.
        y0,y1,x0,x1 = surface._selection_bounds(rect, gradient)
        tile = surface._feathered_selection(rect,gradient) if gradient.get('feather') else surface._selection_bytes(rect,gradient)
        selection = (y0,y1,x0,x1,tile)
    cols = np.arange(col0, col1)
    rows_per_tile = max(1, 131072 // max(1, len(cols)))
    for start in range(row0, row1, rows_per_tile):
        rows = np.arange(start, min(start+rows_per_tile, row1))
        ids = (rows[:, None]*size + cols).ravel()
        weight = 1
        coords = None
        if transform is not None:
            u,v = surface._texel_uv(ids)
            dx,dy = u-x,v-y
            u,v = coords = ((e*dx-d*dy)/determinant,(-b*dx+a*dy)/determinant)
            if selection is not None:
                y0,y1,x0,x1,tile = selection
                px,py = u*size-.5,(1-v)*size-.5
                left,top = np.floor(px).astype(int),np.floor(py).astype(int)
                fx,fy = px-left,py-top
                coverage = np.zeros(len(ids),dtype=np.float32)
                for row,wy in ((top,1-fy),(top+1,fy)):
                    for col,wx in ((left,1-fx),(left+1,fx)):
                        valid = (row>=y0)&(row<y1)&(col>=x0)&(col<x1)
                        coverage[valid] += tile[row[valid]-y0,col[valid]-x0]*wy[valid]*wx[valid]/255
                keep = coverage>0
                ids,coords,weight = ids[keep],(u[keep],v[keep]),coverage[keep,None]
        elif shaped:
            coverage = surface._selection_weights(ids, rect, gradient)
            keep = coverage>0
            ids = ids[keep]
            weight = coverage[keep, None]
        t = gradient_amount(surface,gradient,ids,coords)[:, None]
        yield ids, (first + (last-first)*t)*weight
