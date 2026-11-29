"""Model-space fill projection. UV masks and document overlays are composed by the caller."""
from pathlib import Path

import numpy as np

from model_glb import normalize
from paint_channels import RGB
from paint_kernel import fill_face_frames_kernel, fill_geometry_kernel, fill_plane_kernel, uv_gutter_kernel


def projection_geometry(surface, source, normals_needed):
    cached = getattr(surface,'fill_projection_geometry',None)
    if cached is not None and (not normals_needed or cached[2] is not None):
        return cached
    native = fill_face_frames_kernel()
    if native is None:
        raise ValueError('三平面投影需要新版 Rust 内核，请重新构建工作台')
    build, legacy_uv = native
    with np.load(Path(source['bundle'])/'surfaces.npz') as data:
        uv = None
        selected = False
        if normals_needed:
            if 'uv' in data:
                uv = data['uv']
            else:
                # Earlier native caches kept polygon IDs. Modeling replay does
                # not change the original UVs associated with those IDs.
                if source.get('format') != 'glb' or source.get('preservedSurface'):
                    raise ValueError('此旧表面缓存缺少法线投影所需的 UV 切线数据，请以原生 GLB 重新登记模型')
                uv = legacy_uv(source['reviewSource'],surface.objects,surface.polygons)
                selected = True
        surface.fill_projection_geometry = build(surface,data['shading_normals'],surface.triangle_valid,uv,selected)
    return surface.fill_projection_geometry


def rotation_basis(degrees):
    sx,sy,sz = np.sin(np.radians(degrees))
    cx,cy,cz = np.cos(np.radians(degrees))
    return np.array([[cz*cy,cz*sy*sx-sz*cx,cz*sy*cx+sz*sx],
                     [sz*cy,sz*sy*sx+cz*cx,sz*sy*cx-cz*sx],[-sy,cy*sx,cy*cx]],np.float32)


def projected_frame(surface, geometry, ids, basis, scale, blend, normal_map):
    if (native := fill_geometry_kernel()) is not None:
        frame = native(surface,geometry,ids,basis,scale,blend,normal_map)
        if frame is not None:
            return frame
    shading,gradients,tangents,handed = geometry
    faces = surface.owner[ids]
    points = surface.xyz[ids]
    delta = points-surface.target_triangles[faces,0]
    bary_b,bary_c = np.einsum('nji,ni->jn',gradients[faces],delta)
    corners = shading[faces]
    normal = normalize(corners[:,0]*(1-bary_b-bary_c)[:,None]+corners[:,1]*bary_b[:,None]+corners[:,2]*bary_c[:,None])
    coords = ((points-(surface.high+surface.low)*.5) @ basis)/(max(np.max(surface.high-surface.low),1e-12)*scale)
    n = normal @ basis
    weights = np.abs(n)
    if blend==0:
        weights = np.eye(3,dtype=np.float32)[np.argmax(weights,axis=1)]
    else:
        weights /= np.maximum(weights.max(axis=1,keepdims=True),1e-12)
        # An oblique plane compresses the pattern along one direction. Fade
        # projections with less than 2/3 of the best projected area, reaching
        # zero at 1/3. Equally facing axes retain the user's full blend.
        confidence = np.clip(3*weights-1,0,1)
        weights **= 1/blend
        weights *= confidence*confidence*(3-2*confidence)
        weights /= np.maximum(weights.sum(axis=1,keepdims=True),1e-12)
    t = bitangent = None
    if normal_map:
        t = tangents[faces]
        t = normalize(t-normal*np.sum(t*normal,axis=1,keepdims=True)) @ basis
        bitangent = np.cross(n,t)*handed[faces,None]

    def axis(index):
        indices = np.flatnonzero(weights[:,index]>0)
        a,b = (index+1)%3,(index+2)%3
        sign = np.where(n[indices,index]<0,-1.,1.)
        u = .5+sign*coords[indices,a]
        v = .5+coords[indices,b].astype(np.float64)
        return indices,u,v,sign,weights[indices,index]

    return t,bitangent,axis


def projected_channels(surface, geometry, ids, settings, channels, read_plane):
    """Evaluate only contributing axes on this tile; mix light in linear space."""
    basis = rotation_basis(settings['rotation'])
    t,bitangent,project_axis = projected_frame(surface,geometry,ids,basis,settings['scale'],
                                               settings['blend'],'normal' in channels)
    values = {key:np.zeros((len(ids),3) if key in RGB else len(ids),np.float32) for key in channels}
    alphas = {}
    accumulate, finalize = fill_plane_kernel() or (None,None)
    for axis in range(3):
        indices,u,v,sign,weight = project_axis(axis)
        if not len(indices):
            continue
        samples = read_plane(indices,u,v)
        for key,field in samples.items():
            alpha = coverage = None
            if isinstance(field,tuple):
                field,alpha = field
                if key not in alphas:
                    alphas[key] = np.zeros(len(ids),np.float32)
                coverage = alphas[key]
            normal_map = key=='normal'
            if accumulate is not None and accumulate(values[key],indices,weight,field,alpha,coverage,axis,
                                                       sign if normal_map else None,t if normal_map else None,
                                                       bitangent if normal_map else None):
                continue
            strength = weight
            if alpha is not None:
                strength = weight*alpha
                coverage[indices] += strength
            field = field.astype(np.float32,copy=False)
            if normal_map:
                a,b = (axis+1)%3,(axis+2)%3
                # Plane slopes expressed in the original UV tangent basis. A flat
                # tangent normal stays flat even on angled or mirrored UV islands.
                x,y,z = (field*2-1).T
                x = x*sign
                field = np.column_stack((x*t[indices,a]+y*t[indices,b],
                                         x*bitangent[indices,a]+y*bitangent[indices,b],z))
            values[key][indices] += field*(strength[:,None] if key in RGB else strength)
    if finalize is not None:
        for key in alphas.keys() | ({'normal'} if 'normal' in channels else set()):
            finalize(values[key],alphas.get(key),key=='normal')
    else:
        for key,alpha in alphas.items():
            divisor = alpha[:,None] if key in RGB else alpha
            np.divide(values[key],divisor,out=values[key],where=divisor>0)
        if 'normal' in channels:
            values['normal'] = normalize(values['normal'])*.5+.5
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
