"""Project high-poly GLB shading normals onto the registered low mesh's UV atlas."""
from pathlib import Path

import numpy as np

from model_glb import Model
from model_surface import surface
from paint_kernel import normal_atlas_kernel, read_registration_cache, registration_tangent_kernel, write_mesh_png


class HighSurface:
    def __init__(self, model):
        bake = normal_atlas_kernel()
        if bake is None:
            raise ValueError('高低模法线烘焙需要新版 Rust 内核，请重新构建原生库或更新桌面版')
        self.bake = bake(*surface(model,frames_only=True))


def authored_frames(model_file, steps, objects, polygons):
    """Align explicit glTF tangents to the low cache's node and polygon IDs."""
    model = Model(model_file)
    if not any('TANGENT' in primitive['attributes'] for mesh in model.scene['meshes'] for primitive in mesh['primitives']):
        return None
    scatter = registration_tangent_kernel()
    if scatter is None:
        raise ValueError('计算低模切线需要新版 Rust 内核，请重新构建原生库或更新桌面版')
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
        if len(tangents)!=len(part['positions']):
            raise ValueError('低模 TANGENT 与顶点数量不一致')
        scatter(tangents,indices,ids,polygons,start,worlds[node],frames)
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
