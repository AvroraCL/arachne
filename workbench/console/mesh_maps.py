"""Bake mesh data in registered UV space; outputs are ordinary project PNGs."""
import hashlib
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

from model_glb import Model
from paint_mask_generators import crease_angles, extent
from paint_kernel import ambient_occlusion_kernel, mesh_atlases_kernel
from paint_worker import geometry
from native_worker_lock import watch_parent


def ambient_occlusion(surface):
    bake = ambient_occlusion_kernel()
    if bake is None:
        raise ValueError('网格贴图烘焙需要新版 Rust 内核，请重新构建原生库或更新桌面版')
    return bake(surface)


def face_colors(surface, source, mode):
    if mode == 'object':
        # Odd multiplier permutes 24-bit keys without palette collisions.
        keys = (surface.objects.astype(np.uint32)+1)*0x79b951
        return np.column_stack([keys >> 16, keys >> 8, keys]).astype(np.uint8)
    if mode == 'material':
        # Only the registered material has writable UVs in this texture set.
        rgb = np.frombuffer(hashlib.sha256(source['material'].encode('utf-8')).digest()[:3], np.uint8)
        return np.broadcast_to(rgb, (len(surface.objects), 3))
    if source.get('format') != 'glb':
        raise ValueError('顶点色 ID 需要原生 GLB 工程')
    model = Model(source['reviewSource'])
    palette = np.zeros((len(surface.objects), 3), np.uint8)
    by_node = {}
    for part in model.primitives:
        by_node.setdefault(part['node'], []).append(part)
    owners = np.unique(surface.owner[surface.ids])
    for node in np.unique(surface.objects[owners]):
        faces = owners[surface.objects[owners] == node]
        local = surface.polygons[faces]
        offset = 0
        for part in by_node[node]:
            stop = offset + len(part['indices'])
            included = (local >= offset) & (local < stop)
            if included.any():
                mesh, primitive = map(int, part['key'].split(':'))
                attributes = model.scene['meshes'][mesh]['primitives'][primitive]['attributes']
                if 'COLOR_0' not in attributes:
                    raise ValueError('目标材质缺少 COLOR_0 顶点色，请改用物体 ID 或材质槽 ID')
                key = attributes['COLOR_0']
                values = model.accessor(key, model.scene['accessors'][key]['type'])
                if values.shape[1] not in (3,4) or len(values) != len(part['positions']):
                    raise ValueError('目标模型的 COLOR_0 顶点色格式无效')
                rgb = np.rint(np.clip(values[:, :3],0,1)*255).astype(np.uint8)
                colors = rgb[part['indices'][local[included]-offset]]
                if (colors != colors[:, :1]).any():
                    raise ValueError('顶点色 ID 要求每个三角面颜色一致，渐变顶点色请改用物体 ID')
                palette[faces[included]] = colors[:,0]
            offset = stop
        if np.any(local >= offset):
            raise ValueError('当前几何与登记模型的面编号不一致')
    return palette


def mesh_atlases(surface, source, mode):
    bake = mesh_atlases_kernel()
    if bake is None:
        raise ValueError('网格贴图烘焙需要新版 Rust 内核，请重新构建原生库或更新桌面版')
    return bake(surface, crease_angles(surface), face_colors(surface, source, mode), .01 * extent(surface))


def bake(source, resolution, mode, dest):
    surface, *_ = geometry(source['cacheRun'], source['bundle'], source['material'],
                           'mesh-bake', 4096//resolution, surface_only=True)
    if not len(surface.ids):
        raise ValueError('当前分辨率没有可烘焙的有效 UV 像素')
    id_map, curvature = mesh_atlases(surface, source, mode)
    Image.fromarray(id_map).save(dest/'id.png')
    Image.fromarray(curvature).save(dest/'curvature.png')
    del id_map, curvature
    Image.fromarray(ambient_occlusion(surface)).save(dest/'ao.png')


def extract_mask(source, mode, color):
    with Image.open(source) as image:
        if mode == 'id':
            rgba = np.asarray(image.convert('RGBA'))
            selected = np.all(rgba[:,:,:3] == list(bytes.fromhex(color[1:])),axis=2) & (rgba[:,:,3] > 0)
            if not selected.any():
                raise ValueError('所选 ID 在贴图内没有有效像素')
            return Image.fromarray(selected.astype(np.uint8)*255)
        gray = image.convert('L')
        if mode == 'cavity':
            return gray.point([255-v for v in range(256)])
        if mode == 'convex':
            return gray.point([max(0,round((v-128)*255/127)) for v in range(256)])
        return gray.point([max(0,round((128-v)*255/128)) for v in range(256)])


if __name__ == '__main__':
    folder = Path(sys.argv[1])
    config = json.loads((folder/'input.json').read_bytes())
    watch_parent(config['ownerPid'])
    try:
        if 'highModel' in config:
            from normal_projection import normal_map
            source = config['source']
            surface, *_ = geometry(source['cacheRun'], source['bundle'], source['material'],
                                   'mesh-bake', 4096//config['resolution'], surface_only=True)
            report = normal_map(surface,source,config['highModel'],config['front'],config['rear'],folder/'normal.png',config['steps'])
            (folder/'coverage.json').write_text(json.dumps(report),encoding='utf-8')
        elif 'source' in config:
            bake(config['source'],config['resolution'],config['idSource'],folder)
        else:
            extract_mask(config['file'],config['mode'],config.get('color')).save(folder/'mask.png')
    except ValueError as error:
        sys.exit(str(error))
