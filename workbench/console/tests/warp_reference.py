"""NumPy reference for regression tests of authored image warps."""

import numpy as np
from tests.python_reference.paint_kernel import bilinear_sampling_kernel


QUAD = ((0,0),(1,0),(1,1),(0,1))
MESH = tuple((i%3/2,i//3/2) for i in range(9))
MESH_TRIANGLES = ((0,1,4),(0,4,3),(1,2,5),(1,5,4),(3,4,7),(3,7,6),(4,5,8),(4,8,7))


def smooth_warp_parameters(warp):
    u_knots,v_knots = (np.asarray(warp[key]) for key in ('u','v'))
    points = np.asarray(warp['points']).reshape(len(v_knots),len(u_knots),2)
    if np.array_equal(points[:,:,0],np.broadcast_to(u_knots,points.shape[:2])) and\
       np.array_equal(points[:,:,1],np.broadcast_to(v_knots[:,None],points.shape[:2])):
        return None

    def basis(knots):
        i = np.arange(len(knots)-1)
        p,n = np.maximum(0,i-1),np.minimum(i+2,len(knots)-1)
        width = np.diff(knots)
        a = width[:,None]/(knots[i+1]-knots[p])[:,None]*np.array([0,1,-2,1])
        b = width[:,None]/(knots[n]-knots[i])[:,None]*np.array([0,0,-1,1])
        return np.stack((p,i,i+1,n),axis=-1),np.stack((-a,[1,0,-3,2]-b,[0,0,3,-2]+a,b),axis=-1)

    cols,x = basis(u_knots)
    rows,y = basis(v_knots)
    vertices = points[rows[:,None,:,None],cols[None,:,None,:]]
    coefficients = np.einsum('ikm,jln,ijmnd->ijkld',y,x,vertices,optimize=True)
    return u_knots,v_knots,coefficients


def smooth_warp_map(warp, inverse):
    parameters = smooth_warp_parameters(warp)
    if parameters is None:
        return warp_map(None,inverse)
    u_knots,v_knots,coefficients = parameters
    widths,heights = np.diff(u_knots),np.diff(v_knots)

    def evaluate(u,v):
        i = np.clip(np.searchsorted(u_knots,u,side='right')-1,0,len(widths)-1)
        j = np.clip(np.searchsorted(v_knots,v,side='right')-1,0,len(heights)-1)
        w,h = widths[i,None],heights[j,None]
        x = (u[:,None]-u_knots[i,None])/w
        y = (v[:,None]-v_knots[j,None])/h
        a,b,c,d = (coefficients[j,i,:,power] for power in range(4))
        t = x[:,None]
        rows = a+t*(b+t*(c+t*d))
        slope = b+t*(2*c+t*(3*d))
        result,du,dv = rows[:,0].copy(),slope[:,0].copy(),rows[:,1].copy()
        result += y*(rows[:,1]+y*(rows[:,2]+y*rows[:,3]))
        du += y*(slope[:,1]+y*(slope[:,2]+y*slope[:,3]))
        dv += y*(2*rows[:,2]+y*(3*rows[:,3]))
        return result,du/w,dv/h

    def project(x,y):
        if not inverse:
            point,_,_ = evaluate(x,y)
            return *point.T,np.ones(len(x),dtype=bool)
        u,v = np.clip(x,0,1),np.clip(y,0,1)
        pending = np.arange(len(x))
        good = np.zeros(len(x),dtype=bool)
        for _ in range(16):
            point,du,dv = evaluate(u[pending],v[pending])
            ex,ey = x[pending]-point[:,0],y[pending]-point[:,1]
            done = np.hypot(ex,ey)<1e-8
            good[pending[done]] = True
            determinant = du[:,0]*dv[:,1]-dv[:,0]*du[:,1]
            move = ~done&(determinant>1e-10)
            if not np.any(move):
                break
            pending = pending[move]
            step_u = (ex*dv[:,1]-ey*dv[:,0])[move]/determinant[move]
            step_v = (du[:,0]*ey-du[:,1]*ex)[move]/determinant[move]
            limit = np.maximum(1,np.maximum(abs(step_u),abs(step_v))/.125)
            u[pending] = np.clip(u[pending]+step_u/limit,-.125,1.125)
            v[pending] = np.clip(v[pending]+step_v/limit,-.125,1.125)
        return u,v,good
    return project


def planar_warp_parameters(warp,inverse):
    points = np.asarray(warp['points'], dtype=np.float64)
    if warp['mode'] != 'mesh':
        rows, values = [], []
        for (x,y),(u,v) in zip(QUAD,points):
            rows.extend(([x,y,1,0,0,0,-u*x,-u*y],[0,0,0,x,y,1,-v*x,-v*y]))
            values.extend((u,v))
        matrix = np.append(np.linalg.solve(rows,values),1).reshape(3,3)
        return np.linalg.inv(matrix) if inverse else matrix

    source = np.asarray(MESH)
    domain,target = (points,source) if inverse else (source,points)
    triangles = []
    for a,b,c in MESH_TRIANGLES:
        first = domain[a]
        inv = np.linalg.inv(np.column_stack((domain[b]-first,domain[c]-first)))
        triangles.append((first,inv,target[a],target[b]-target[a],target[c]-target[a]))
    return triangles


def warp_map(warp,inverse):
    """Map between normalized source coordinates and the deformed layer."""
    if warp is None:
        return lambda u,v: (u,v,np.ones(len(u),dtype=bool))
    if warp['mode'] == 'smooth':
        return smooth_warp_map(warp,inverse)
    parameters = planar_warp_parameters(warp,inverse)
    if warp['mode'] != 'mesh':
        matrix = parameters
        def project(u,v):
            denom = matrix[2,0]*u+matrix[2,1]*v+matrix[2,2]
            good = np.abs(denom)>1e-10
            x = np.divide(matrix[0,0]*u+matrix[0,1]*v+matrix[0,2],denom,
                          out=np.full_like(u,-10),where=good)
            y = np.divide(matrix[1,0]*u+matrix[1,1]*v+matrix[1,2],denom,
                          out=np.full_like(v,-10),where=good)
            return x,y,good
        return project

    def project(u,v):
        x,y = np.full_like(u,-10),np.full_like(v,-10)
        found = np.zeros(len(u),dtype=bool)
        for (px,py),inv,base,du,dv in parameters:
            a = inv[0,0]*(u-px)+inv[0,1]*(v-py)
            b = inv[1,0]*(u-px)+inv[1,1]*(v-py)
            keep = ~found & (a>=-1e-9) & (b>=-1e-9) & (a+b<=1+1e-9)
            x[keep] = base[0]+a[keep]*du[0]+b[keep]*dv[0]
            y[keep] = base[1]+a[keep]*du[1]+b[keep]*dv[1]
            found |= keep
        return x,y,found
    return project


def warp_frame(surface,layer,width,height):
    warp = layer['warp']
    points = np.asarray(warp['points'])-.5
    if warp['mode']=='smooth':
        # Cubic Bézier derivative bounds enclose the continuous grid, including
        # overshoot between the control points.
        u,v = (np.asarray(warp[key]) for key in ('u','v'))
        domain = points.reshape(len(v),len(u),2)
        def controls(rows,knots):
            i = np.arange(len(knots)-1)
            before,after = np.maximum(0,i-1),np.minimum(i+2,len(knots)-1)
            scale = np.diff(knots)/3
            first,last = rows[i],rows[i+1]
            left = (scale/(knots[i+1]-knots[before])).reshape((-1,)+(1,)*(rows.ndim-1))
            right = (scale/(knots[after]-knots[i])).reshape((-1,)+(1,)*(rows.ndim-1))
            return np.stack((first,first+(last-rows[before])*left,last-(rows[after]-first)*right,last),axis=1)
        points = controls(controls(domain.transpose(1,0,2),u).transpose(2,0,1,3),v).reshape(-1,2)
    ratio = layer['scale']/max(width,height)
    w,h = np.array([width,height])*ratio*layer['stretch']
    angle = np.radians(layer['rotation'])
    c,s = np.cos(angle),np.sin(angle)
    cx,cy = layer['x'],layer['y']
    x,y = points[:,0]*w,points[:,1]*h
    x,y = cx+x*c-y*s,cy+x*s+y*c
    size = surface.uv_shape[0]
    bounds = np.clip((x.min()-1/size,y.min()-1/size,x.max()+1/size,y.max()+1/size),0,1)
    return (w,h,c,s,cx,cy),surface._uv_pixel_rect(bounds)


def warp_tiles(surface,layer,width,height):
    warp = layer['warp']
    size = surface.uv_shape[0]
    (w,h,c,s,cx,cy),(row0,row1,col0,col1) = warp_frame(surface,layer,width,height)
    columns = np.arange(col0,col1)
    budget = 32768 if warp['mode']=='smooth' else 131072
    stride = max(1,budget//max(1,len(columns)))
    inverse = warp_map(warp,True)
    for start in range(row0,row1,stride):
        rows = np.arange(start,min(start+stride,row1))
        ids = (rows[:,None]*size+columns).ravel()
        u,v = surface._texel_uv(ids)
        u,v = u-cx,v-cy
        x,y,valid = inverse(.5+(c*u+s*v)/w,.5+(-s*u+c*v)/h)
        valid &= (x>=0)&(x<=1)&(y>=0)&(y<=1)
        if np.any(valid):
            yield ids[valid],x[valid],y[valid]


def warped_image_tiles(surface, layer, raw):
    height,width = raw.shape[:2]
    warp = layer['warp']
    native = bilinear_sampling_kernel()
    sample = native(raw) if native is not None else None
    for ids,u,v in warp_tiles(surface,layer,width,height):
        if sample is not None:
            pixels,keep = sample(u,v)
            yield ids[keep],pixels[keep]
            continue
        x,y = np.clip(u*width-.5,0,width-1),np.clip(v*height-.5,0,height-1)
        x0,y0 = x.astype(int),y.astype(int)
        x1,y1 = np.minimum(x0+1,width-1),np.minimum(y0+1,height-1)
        fx,fy = (x-x0)[:,None],(y-y0)[:,None]
        pixels = (raw[y0,x0]*(1-fx)+raw[y0,x1]*fx)*(1-fy)+(raw[y1,x0]*(1-fx)+raw[y1,x1]*fx)*fy
        keep = pixels[:,3]>0
        yield ids[keep],pixels[keep].astype(np.float32)



def warped_shape_tiles(surface,layer,color):
    shape=layer['shape']
    width,height=shape['width'],shape['height']
    coordinates=((ids,(u-.5)*width,(v-.5)*height)
                 for ids,u,v in warp_tiles(surface,layer,width,height))
    yield from shape_pixels(surface,layer,color,coordinates)


def affine_shape_tiles(surface,layer,color):
    (row0,row1,col0,col1),placement=shape_placement(surface,layer)
    c,s,cx,cy,sx,sy,*_=placement
    cols=np.arange(col0,col1)
    step=max(1,131072//max(1,len(cols)))
    def coordinates():
        for start in range(row0,row1,step):
            ids=(np.arange(start,min(start+step,row1))[:,None]*surface.uv_shape[0]+cols).ravel()
            u,v=surface._texel_uv(ids)
            u,v=u-cx,v-cy
            yield ids,(c*u+s*v)/sx,(-s*u+c*v)/sy
    yield from shape_pixels(surface,layer,color,coordinates())


def shape_pixels(surface,layer,color,coordinates):
    shape=layer['shape']
    width,height=shape['width'],shape['height']
    hx,hy=width/2,height/2
    radius=min(shape['cornerRadius'],hx,hy)
    scale=layer['scale']/max(width,height)
    sx,sy=(surface.nominal_size*abs(scale*n) for n in layer['stretch'])
    axis_box=shape['kind']=='rectangle' and not radius and layer['rotation']%90==0

    def projected_width(nx,ny):
        # A unit normal transforms by the inverse transpose of the
        # placement. Rotation does not affect the length of that vector.
        if sx==sy:
            return max(.001,1/sx)
        length=np.hypot(nx,ny)
        return np.divide(np.hypot(nx/sx,ny/sy),length,out=np.full_like(length,1/sy),where=length>0)

    def overlap(center,half):
        return np.clip(np.minimum(center+.5,half)-np.maximum(center-.5,-half),0,1)

    sw=shape['strokeWidth'] if shape['stroke'] else 0
    blank=np.zeros(3,np.float32)
    fill=color(shape['fill']) if shape['fill'] else blank
    stroke=color(shape['stroke']) if sw else blank
    for ids,x,y in coordinates:
        if axis_box:
            # Intersect the pixel square with the outer and inner boxes.
            def coverage(inset):
                return (overlap(x*sx,(hx-inset)*sx)*overlap(y*sy,(hy-inset)*sy)).astype(np.float32)
            outer=coverage(0)
            inner=coverage(sw) if sw else outer
        else:
            if shape['kind']=='rectangle':
                x,y=np.abs(x)-hx+radius,np.abs(y)-hy+radius
                distance=np.minimum(np.maximum(x,y),0)+np.hypot(np.maximum(x,0),np.maximum(y,0))-radius
                corner=(x>0)&(y>0)
                aa=projected_width(np.where(corner,x,x>y),np.where(corner,y,y>=x))
            else:
                x,y=x/hx,y/hy
                distance=(x*x+y*y-1)/np.maximum(2*np.hypot(x/hx,y/hy),1e-8)
                aa=projected_width(x/hx,y/hy)
            outer=np.clip(.5-distance/aa,0,1).astype(np.float32)
            inner=np.clip(.5-(distance+sw)/aa,0,1).astype(np.float32) if sw else outer
        edge=outer-inner
        face=inner if shape['fill'] else np.zeros_like(inner)
        alpha=edge+face
        keep=alpha>0
        pixels=face[:,None]*fill+edge[:,None]*stroke
        yield ids[keep],np.column_stack((pixels[keep],alpha[keep]))

def shape_placement(surface, layer):
    shape = layer['shape']
    width, height = shape['width'], shape['height']
    half_width, half_height = width/2, height/2
    scale = layer['scale']/max(width, height)
    stretch_x, stretch_y = layer['stretch']
    a, b = half_width*scale*abs(stretch_x), half_height*scale*abs(stretch_y)
    angle = np.radians(layer['rotation'])
    c, s = np.cos(angle), np.sin(angle)
    size = surface.uv_shape[0]
    horizontal = abs(c)*a+abs(s)*b+1/surface.nominal_size
    vertical = abs(s)*a+abs(c)*b+1/surface.nominal_size
    cx, cy = layer['x'], layer['y']
    bounds = (max(0, cx-horizontal), max(0, cy-vertical), min(1, cx+horizontal), min(1, cy+vertical))
    aa = max(.001, 1/(surface.nominal_size*scale*min(abs(stretch_x), abs(stretch_y))))
    radius = min(shape['cornerRadius'], half_width, half_height)
    parameters = (c,s,cx,cy,scale*stretch_x,scale*stretch_y,half_width,half_height,radius,aa)
    return surface._uv_pixel_rect(bounds), parameters
