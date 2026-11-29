"""NumPy and Pillow reference for the editable RGBA layer styles."""
import math

import numpy as np
from PIL import Image, ImageFilter

from tests.selection_reference import grow_selection


def alpha_bounds(alpha, _padding):
    rows, cols = np.nonzero(alpha > 0)
    if len(rows):
        return int(rows.min()), int(rows.max()+1), int(cols.min()), int(cols.max()+1)


def shadow_mask(mask, offset, blur):
    shifted = Image.new('L',mask.size)
    shifted.paste(mask,offset)
    return shifted.filter(ImageFilter.GaussianBlur(blur))


def gradient_axes(x,y,bounds,angle):
    l,t,r,b = bounds
    angle = math.radians(angle)
    dx,dy = math.cos(angle),math.sin(angle)
    span = max(1,abs(dx)*(r-l)+abs(dy)*(b-t))
    return (x-(l+r-1)/2)*dx/span, (y-(t+b-1)/2)*dy/span


def style_mask_planes(buffer,size,bounds,inner,outer,shadow):
    top,bottom,left,right = bounds
    mask = np.rint(buffer[:,3].reshape(size,size)[top:bottom,left:right]*255).astype(np.uint8)
    def edge(radius,expand):
        steps = int(radius)
        near = grow_selection(mask,steps,expand) if steps else mask
        fraction = radius-steps
        if not fraction:
            return near
        far = grow_selection(mask,steps+1,expand)
        return np.rint(near*(1-fraction)+far*fraction).astype(np.uint8)
    eroded = edge(inner,False) if inner else None
    expanded = edge(outer,True) if outer else None
    shade = None
    if shadow is not None:
        x,y,blur = shadow
        shade = np.asarray(shadow_mask(Image.fromarray(expanded if expanded is not None else mask),(x,y),blur))
    return mask,eroded,expanded,shade


def styled_tiles(buffer, surface, styles, color):
    size = surface.uv_shape[0]
    active = {key:value for key,value in styles.items() if value['enabled']}
    outline, shadow = active.get('outline'), active.get('shadow')
    scale = surface.nominal_size/4096
    width = outline['width']*scale if outline else 0
    padding = math.ceil(width + (max(abs(shadow['x']),abs(shadow['y']))+3*shadow['blur'])*scale) if shadow else math.ceil(width)
    alpha = buffer[:,3].reshape(size,size)
    bounds = alpha_bounds(alpha,0)
    if bounds is None:
        return
    top,bottom,left,right = bounds
    y0,y1 = max(0,top-padding),min(size,bottom+padding)
    x0,x1 = max(0,left-padding),min(size,right+padding)
    # Keep morphology in 8-bit mask space. Layer content remains premultiplied
    # float, including subpixel alpha at opaque and antialiased edges.
    inner,outer = (width,0) if outline and outline['position']=='inside' else (0,width)
    if outline and outline['position']=='center':
        inner = outer = width/2
    shift = (round(shadow['x']*scale),-round(shadow['y']*scale),shadow['blur']*scale) if shadow else None
    mask,eroded,expanded,shade = (style_mask_planes(buffer,size,(y0,y1,x0,x1),inner,outer,shift)
                                  if outline or shadow else (None,None,None,None))
    tint = color(active['overlay']['color']) if 'overlay' in active else None
    edge_color = color(outline['color']) if outline else None
    shade_color = color(shadow['color']) if shadow else None
    xs = np.arange(x0,x1)
    gradient = active.get('gradient')
    if gradient:
        gx,gy = gradient_axes(xs,np.arange(-y0,-y1,-1),(left,1-bottom,right,1-top),gradient['angle'])
        start,end = color(gradient['start']),color(gradient['end'])
    step = max(1,131072//len(xs))
    for start_y in range(y0,y1,step):
        end_y = min(y1,start_y+step)
        ids = np.arange(start_y,end_y)[:,None]*size+xs
        pixels = buffer[ids]
        a = pixels[:,:,3]
        region = slice(start_y-y0,end_y-y0)
        if gradient:
            mix = np.clip(.5+gy[region,None]+gx[None,:],0,1)
            pixels[:,:,:3] = (start+mix[:,:,None]*(end-start))*a[:,:,None]
        elif tint is not None:
            pixels[:,:,:3] = tint*a[:,:,None]
        if eroded is not None:
            delta = np.clip((mask[region].astype(np.float32)-eroded[region])/255,0,a)
            amount = np.divide(delta,a,out=np.zeros_like(delta),where=a>0)
            pixels[:,:,:3] += edge_color*delta[:,:,None]-pixels[:,:,:3]*amount[:,:,None]
        if expanded is not None:
            delta = np.minimum((expanded[region].astype(np.float32)-mask[region])/255,1-a)
            pixels[:,:,:3] += delta[:,:,None]*edge_color
            a += delta
        if shade is not None:
            delta = shade[region]*(shadow['opacity']/25500)*(1-a)
            pixels[:,:,:3] += delta[:,:,None]*shade_color
            a += delta
        keep = a > 0
        if keep.any():
            yield ids[keep],pixels[keep]
