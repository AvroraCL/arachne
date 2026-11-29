"""Bake mesh data in registered UV space; outputs are ordinary project PNGs."""
import hashlib
import json
import sys
from pathlib import Path

import numpy as np

from paint_mask_generators import crease_angles, extent
from paint_kernel import ambient_occlusion_kernel, mesh_atlases_kernel, mesh_id_palette_kernel, mesh_mask_png_kernel, write_mesh_png
from paint_worker import geometry
from native_worker_lock import watch_parent


def ambient_occlusion(surface):
    bake = ambient_occlusion_kernel()
    if bake is None:
        raise ValueError('网格贴图烘焙需要新版 Rust 内核，请重新构建原生库或更新桌面版')
    return bake(surface)


def face_colors(surface, source, mode):
    if mode == 'material':
        # Only the registered material has writable UVs in this texture set.
        rgb = np.frombuffer(hashlib.sha256(source['material'].encode('utf-8')).digest()[:3], np.uint8)
        return np.broadcast_to(rgb, (len(surface.objects), 3))
    if mode != 'object' and source.get('format') != 'glb':
        raise ValueError('顶点色 ID 需要原生 GLB 工程')
    palette = mesh_id_palette_kernel()
    if palette is None:
        raise ValueError('网格贴图烘焙需要新版 Rust 内核，请重新构建原生库或更新桌面版')
    return palette(surface, None if mode == 'object' else source['reviewSource'])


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
    write_mesh_png(dest/'id.png', id_map)
    write_mesh_png(dest/'curvature.png', curvature)
    del id_map, curvature
    write_mesh_png(dest/'ao.png', ambient_occlusion(surface))


def extract_mask(source, mode, color):
    extract = mesh_mask_png_kernel()
    if extract is None:
        raise ValueError('网格蒙版提取需要新版 Rust 内核，请重新构建原生库或更新桌面版')
    return extract(source, mode, color)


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
            (folder/'mask.png').write_bytes(extract_mask(config['file'],config['mode'],config.get('color')))
    except ValueError as error:
        sys.exit(str(error))
