"""Project high-poly GLB shading normals onto the registered low mesh's UV atlas."""
from pathlib import Path

import numpy as np

from model_glb import Model, normalize
from model_surface import world_triangle_frames, xyz
from paint_kernel import normal_atlas_kernel, read_registration_cache, write_mesh_png


class HighSurface:
    def __init__(self, model):
        bake = normal_atlas_kernel()
        if bake is None:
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
        self.bake = bake(triangles, shading, np.asarray(bounds, np.float64),
                         np.asarray(nodes, np.uintp), np.asarray(faces, np.uintp))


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


def normal_map(surface, source, high_file, front, rear, out, steps=()):
    high = HighSurface(Model(high_file))
    glb = source.get('format')=='glb'
    identity = ('object_ids','polygon_ids') if glb else ()
    cache = read_registration_cache(Path(source['bundle'])/'surfaces.npz','uv_valid','shading_normals','uv',*identity)
    valid = cache['uv_valid'].astype(bool)
    shading,uv = cache['shading_normals'][valid],cache['uv'][valid]
    frames = (authored_frames(source['reviewSource'],steps,cache['object_ids'][valid],cache['polygon_ids'][valid])
              if glb else None)
    del cache
    pixels, hits = high.bake(surface, shading, uv, frames, front, rear)
    if not hits:
        raise ValueError('没有命中高模，请检查两个模型的坐标与投射距离')
    write_mesh_png(out, pixels)
    return dict(hits=hits,valid=len(surface.ids))
