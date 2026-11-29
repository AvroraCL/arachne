"""Project high-poly GLB shading normals onto the registered low mesh's UV atlas."""
from pathlib import Path

import numpy as np
from PIL import Image

from model_glb import Model, normalize
from model_surface import world_triangle_frames, xyz
from paint_kernel import high_normal_projection_kernel


class HighSurface:
    def __init__(self, model):
        project = high_normal_projection_kernel()
        if project is None:
            raise ValueError('高低模法线烘焙需要新版 Rust 内核，请重新构建原生库或更新桌面版')
        worlds = model.worlds()
        frames = [world_triangle_frames(part, worlds[part['node']]) for part in model.primitives]
        if not frames:
            raise ValueError('高模中没有三角面')
        points = np.concatenate([part[0] for part in frames])
        shading = np.concatenate([part[2] for part in frames]).astype(np.float32)
        del frames
        lower, upper = points.min(axis=1), points.max(axis=1)
        centers = (lower+upper)*.5
        triangles = np.ascontiguousarray(points)
        triangles[:,1:] -= points[:,:1]
        bounds, nodes, faces = [], [], []

        def build(ids):
            node = len(nodes)
            bounds.append((lower[ids].min(axis=0), upper[ids].max(axis=0)))
            nodes.append(None)
            first = end = 0
            if len(ids) <= 8:
                first = len(faces)
                faces.extend(ids)
                end = len(faces)
            else:
                spread = np.ptp(centers[ids], axis=0)
                half = len(ids)//2
                order = np.argpartition(centers[ids,np.argmax(spread)], half)
                # The previous traversal popped the right subtree first.
                # Preserve that order for triangles at equal ray distances.
                build(ids[order[half:]])
                build(ids[order[:half]])
            nodes[node] = (len(nodes), first, end)

        build(np.arange(len(triangles)))
        self._project = project(triangles, shading, np.asarray(bounds, np.float64),
                                np.asarray(nodes, np.uintp), np.asarray(faces, np.uintp))

    def project(self, origins, directions, distance):
        return self._project(origins, directions, distance)


def authored_frames(model_file, steps, objects, polygons):
    """Align explicit glTF tangents to the low cache's node and polygon IDs."""
    model = Model(model_file)
    if not any('TANGENT' in primitive['attributes'] for mesh in model.scene['meshes'] for primitive in mesh['primitives']):
        return None
    if steps:
        model.edit(steps)
    worlds = model.worlds()
    frames = np.zeros((len(objects),3,4),dtype=np.float32)
    offsets = {}
    for part in model.primitives:
        node,indices = part['node'],part['indices']
        mesh,prim = map(int,part['key'].split(':'))
        attribute = model.scene['meshes'][mesh]['primitives'][prim]['attributes'].get('TANGENT')
        start = offsets.get(node,0)
        offsets[node] = start+len(indices)
        if attribute is None:
            continue
        ids = np.flatnonzero((objects==node)&(polygons>=start)&(polygons<offsets[node]))
        if not len(ids):
            continue
        tangents = model.accessor(attribute,'VEC4')
        if len(tangents)!=len(part['positions']) or not np.isin(tangents[:,3],[-1,1]).all():
            raise ValueError('低模 TANGENT 与顶点或手性不一致')
        linear = worlds[node][:3,:3]
        corners = indices[polygons[ids]-start]
        frames[ids,:,:3] = normalize(xyz(tangents[:,:3] @ linear.T))[corners]
        frames[ids,:,3] = tangents[corners,3]*np.sign(np.linalg.det(linear))
    return frames


def low_basis(triangles, corner_normals, atlas_uv, positions, frames=None):
    e1,e2 = triangles[:,1]-triangles[:,0],triangles[:,2]-triangles[:,0]
    cross = np.cross(e1,e2)
    area = np.einsum('ij,ij->i',cross,cross)
    delta = positions-triangles[:,0]
    u = np.einsum('ij,ij->i',np.cross(delta,e2),cross)/area
    v = np.einsum('ij,ij->i',np.cross(e1,delta),cross)/area
    n0,n1,n2 = corner_normals.transpose(1,0,2)
    normal = normalize(n0+u[:,None]*(n1-n0)+v[:,None]*(n2-n0))
    # GLB viewport textures use the original top-down V; atlas caches store bottom-up V.
    du1,dv1 = (atlas_uv[:,1]-atlas_uv[:,0]).T
    du2,dv2 = (atlas_uv[:,2]-atlas_uv[:,0]).T
    det = du2*dv1-du1*dv2
    tangent = (e2*dv1[:,None]-e1*dv2[:,None])*np.sign(det)[:,None]
    tangent = normalize(tangent-normal*np.einsum('ij,ij->i',normal,tangent)[:,None])
    raw_bitangent = (e2*du1[:,None]-e1*du2[:,None])*np.sign(det)[:,None]
    bitangent = np.cross(normal,tangent)
    handed = np.sign(np.einsum('ij,ij->i',bitangent,raw_bitangent))
    if frames is not None:
        explicit = frames[:,0,3]!=0
        d = frames[explicit,:,:3]
        interpolated = d[:,0]+u[explicit,None]*(d[:,1]-d[:,0])+v[explicit,None]*(d[:,2]-d[:,0])
        n = normal[explicit]
        tangent[explicit] = normalize(interpolated-n*np.einsum('ij,ij->i',n,interpolated)[:,None])
        bitangent[explicit] = np.cross(n,tangent[explicit])
        handed[explicit] = frames[explicit,0,3]
    return tangent,bitangent*handed[:,None],normal


def normal_map(surface, source, high_file, front, rear, out, steps=()):
    high = HighSurface(Model(high_file))
    with np.load(Path(source['bundle'])/'surfaces.npz') as cache:
        valid = cache['uv_valid'].astype(bool)
        shading,uv = cache['shading_normals'][valid],cache['uv'][valid]
        frames = (authored_frames(source['reviewSource'],steps,cache['object_ids'][valid],cache['polygon_ids'][valid])
                  if source.get('format')=='glb' else None)
    pixels = np.empty((*surface.uv_shape,3),dtype=np.uint8)
    pixels[:] = [128,128,255]
    canvas = pixels.reshape(-1,3)
    hits = 0
    for start in range(0,len(surface.ids),16384):
        ids = surface.ids[start:start+16384]
        owner = surface.owner[ids]
        xyz = surface.xyz[ids].astype(float)
        tangent,bitangent,normal = low_basis(surface.target_triangles[owner].astype(float),shading[owner],uv[owner],xyz,
                                              frames[owner] if frames is not None else None)
        found,detail = high.project(xyz+normal*front,-normal,front+rear)
        if found.any():
            projected = np.stack([np.einsum('ij,ij->i',detail[found],axis[found]) for axis in (tangent,bitangent,normal)],axis=-1)
            canvas[ids[found]] = np.rint(np.clip(normalize(projected)*.5+.5,0,1)*255).astype(np.uint8)
            hits += int(found.sum())
    if not hits:
        raise ValueError('没有命中高模，请检查两个模型的坐标与投射距离')
    Image.fromarray(pixels[::-1]).save(out)
    return dict(hits=hits,valid=len(surface.ids))
