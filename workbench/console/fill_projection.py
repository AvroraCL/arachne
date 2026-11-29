"""Model-space fill projection. UV masks and document overlays are composed by the caller."""
import numpy as np

from paint_channels import RGB
from paint_kernel import fill_geometry_kernel, fill_plane_kernel, registered_fill_frames_kernel, uv_gutter_kernel


def projection_geometry(surface, source, normals_needed):
    cached = getattr(surface,'fill_projection_geometry',None)
    if cached is not None and (not normals_needed or cached[2] is not None):
        return cached
    load = registered_fill_frames_kernel()
    if load is None:
        raise ValueError('三平面投影需要新版 Rust 内核，请重新构建工作台')
    surface.fill_projection_geometry = load(surface.mesh,source,normals_needed)
    return surface.fill_projection_geometry


def projected_channels(surface, geometry, ids, settings, channels, read_plane):
    """Evaluate only contributing axes on this tile; mix light in linear space."""
    project = fill_geometry_kernel()
    blend = fill_plane_kernel()
    if project is None or blend is None:
        raise ValueError('三平面投影需要新版 Rust 内核，请重新构建工作台')
    accumulate, finalize = blend
    t,bitangent,project_axis = project(surface,geometry,ids,settings['rotation'],settings['scale'],
                                       settings['blend'],'normal' in channels)
    values = {key:np.zeros((len(ids),3) if key in RGB else len(ids),np.float32) for key in channels}
    alphas = {}
    for axis in range(3):
        indices,u,v,sign,weight = project_axis(axis)
        if not len(indices):
            continue
        for key,field in read_plane(indices,u,v).items():
            alpha = coverage = None
            if isinstance(field,tuple):
                field,alpha = field
                if key not in alphas:
                    alphas[key] = np.zeros(len(ids),np.float32)
                coverage = alphas[key]
            normal_map = key=='normal'
            if not accumulate(values[key],indices,weight,field,alpha,coverage,axis,
                              sign if normal_map else None,t if normal_map else None,
                              bitangent if normal_map else None):
                raise ValueError('三平面投影的材质通道采样格式无效')
    for key in alphas.keys() | ({'normal'} if 'normal' in channels else set()):
        finalize(values[key],alphas.get(key),key=='normal')
    return values,alphas


def extend_uv_gutter(owner, allowed, protected, conflict, shape, radius, *buffers):
    """Extend finished texels into unowned UV space for texture filtering.

    Copy a single donor, including its encoded tangent normal; blending donors
    from different UV islands could cancel the tangent-space slope.
    """
    if radius<=0 or not buffers:
        return
    if (extend := uv_gutter_kernel()) is not None and extend(owner,allowed,protected,conflict,shape,radius,buffers):
        return
    height,width = shape
    empty = ((owner < 0) & ~protected & ~conflict).reshape(shape)
    near = np.zeros(shape,bool)
    near[1:] |= empty[:-1]
    near[:-1] |= empty[1:]
    near[:,1:] |= empty[:,:-1]
    near[:,:-1] |= empty[:,1:]
    frontier = np.flatnonzero(near.ravel() & allowed)
    available = empty.ravel()
    for _ in range(radius):
        if not len(frontier):
            break
        y,x = np.divmod(frontier,width)
        outer = []
        for dy,dx in ((0,1),(0,-1),(1,0),(-1,0),(1,1),(1,-1),(-1,1),(-1,-1)):
            inside = (x+dx>=0)&(x+dx<width)&(y+dy>=0)&(y+dy<height)
            donor = frontier[inside]
            dest = donor+dy*width+dx
            keep = available[dest]
            donor,dest = donor[keep],dest[keep]
            available[dest] = False
            for pixels in buffers:
                pixels[dest] = pixels[donor]
            outer.append(dest)
        frontier = np.concatenate(outer)
