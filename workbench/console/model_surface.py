"""Rebuild UV, visibility, and guide caches without Blender."""
import json
import shutil
import sys
import tempfile
from pathlib import Path

import numpy as np
from PIL import Image

from model_glb import Model, checksum
from native_worker_lock import cache_lock, watch_parent
from paint_kernel import (registration_atlas_kernel, registration_cache_writer,
                          registration_guides_kernel, registration_surface_kernel,
                          registration_topology_kernels, registration_view_kernel,
                          read_registration_cache)

def read(path):
    return json.loads(Path(path).read_bytes())


def save(path, value):
    Path(path).write_text(json.dumps(value,ensure_ascii=False),encoding='utf-8')


def stage(label):
    print('ARACHNE_MODEL_STAGE '+json.dumps({'stage':label},ensure_ascii=False),flush=True)


def surface(model, *, frames_only=False, settings=None):
    assemble = registration_surface_kernel()
    if assemble is None:
        raise ValueError('生成模型表面需要新版 Rust 内核，请重新构建原生库或更新桌面版')
    return assemble(model.primitives,model.worlds(),model.nodes,settings or {},frames_only)


def material_atlas(points, uv, protected_faces, selection, baseline=None):
    rasterize = registration_atlas_kernel()
    if rasterize is None:
        raise ValueError('原 UV 缓存重建需要新版 Rust 内核，请重新构建原生库或更新桌面版')
    if baseline is None:
        return rasterize(points, uv, protected_faces, selection)
    original = read_registration_cache(baseline,'protected','collision',atlas=True)
    return rasterize(points, uv, protected_faces, selection, original['protected'], original['collision'])


def build(config, out, model):
    source = config['source']
    native = source.get('format')=='glb'
    edited = bool(config['modeling'])
    registered = read(Path(source['reviewSource']).parent/'registration.json') if native else None
    if native:
        cameras,settings = registered['cameras'],registered['settings']
        uv_digest = model.uv_digest()
        if uv_digest!=source['uvSha256']:
            raise ValueError('GLB UV 指纹与登记记录不一致')
    else:
        cameras = read(Path(source['bundle'])/'cameras.json')
        settings = read(Path(source['cacheRun'])/'resolved_config.json')
        uv_digest = read(Path(source['cacheRun'])/'geometry_report.json')['uv_before_sha256']
    baseline = None
    if edited:
        base = Path(source['cacheRun'])
        record = read(base/'geometry_report.json')
        stem = next(m['file'] for m in record['materials'] if m['name']==source['material'])
        baseline = base/'mapping'/f'{stem}.npz'
        model.edit(config['modeling']['steps'])
    (points,shading,normals,uv,objects,polygons,materials,valid,protected,
     centers,material_ids,_) = surface(model,settings=settings)
    cache, guides = out/'cache',out/'guides'
    mapping = cache/'mapping'
    mapping.mkdir(parents=True)
    guides.mkdir()
    save(cache/'resolved_config.json',settings)
    save(guides/'cameras.json',cameras)
    save_cache = registration_cache_writer()
    if save_cache is None:
        raise ValueError('写入模型缓存需要新版 Rust 内核，请重新构建原生库或更新桌面版')
    save_cache(guides/'surfaces.npz',positions=points,shading_normals=shading,
        polygon_normals=normals,object_ids=objects,polygon_ids=polygons,protected=protected,uv_valid=valid,uv=uv.astype(np.float32))
    geometry,norm,tex,ids,slots,excludes,centers = (v[valid] for v in
        (points,normals,uv,objects,materials,protected,centers))
    topology = registration_topology_kernels()
    raster_guides = registration_guides_kernel()
    project_view = registration_view_kernel()
    if topology is None or raster_guides is None or project_view is None:
        raise ValueError('原 UV 拓扑重建需要新版 Rust 内核，请重新构建原生库或更新桌面版')
    adjacency, choose_views = topology
    edges,seams = adjacency(geometry,tex,norm,ids,slots)
    save_cache(mapping/'edges.npz',faces=edges,seam=seams)
    scores = np.zeros((len(geometry),len(settings['designs'])),dtype=np.float32)
    candidates = np.zeros_like(scores,dtype=np.uint8)
    partial = np.zeros_like(candidates)
    stage('计算投影与遮挡')
    cutoff = settings.get('min_projection_cos',0)
    for column,(name,options) in enumerate(settings['designs'].items()):
        view, scores[:,column], candidates[:,column], partial[:,column] = project_view(
            points,valid,norm,centers,excludes,cameras['center'],cameras['views'][name],cutoff)
        images,buffers = raster_guides(points,shading,normals,protected,valid,cameras,view,options,512,
                                      settings.get('guide',{}).get('facing_power',3),cutoff)
        folder = guides/name
        folder.mkdir()
        for filename,pixels in images.items():
            Image.fromarray(pixels).save(folder/f'{filename}.png')
        save_cache(folder/'raster.npz',**buffers)
    choices = choose_views(scores,candidates,edges,settings.get('mode','baseline'),settings.get('angle_margin',.08))
    save_cache(mapping/'faces.npz',centers=centers,projection_excluded=excludes,
                        candidates=candidates,partial=partial,scores=scores,choice=choices)
    stage('栅格化原 UV 并核对保护区')
    save_cache(mapping/'surface.npz', **material_atlas(
        geometry, tex, excludes, np.flatnonzero(slots==material_ids.get(source['material'],-1)), baseline))
    save(cache/'geometry_report.json',dict(engine='glb',uv_unchanged=True,uv_before_sha256=uv_digest,
         uv_after_sha256=uv_digest,materials=[dict(name=source['material'],file='surface')],
         view_names=list(settings['designs']),visible_faces=int((choices>=0).sum()),triangles=len(geometry)))


def rebuild(config):
    out = Path(config['out'])
    source = config['source']
    original = Path(source['reviewSource'])
    model_file = Path(config['model'])
    expected = source['files'][str(original)]
    if checksum(original)!=expected or checksum(model_file)!=config['modelSha256']:
        raise ValueError('原模型或登记 GLB 指纹变化')
    model = Model(model_file)
    with tempfile.TemporaryDirectory(prefix='surface-',dir=out) as work:
        work = Path(work)
        build(config,work,model)
        for name in ('cache','guides'):
            shutil.rmtree(out/name,ignore_errors=True)
            (work/name).replace(out/name)
        files = {file.relative_to(out).as_posix():checksum(file) for name in ('cache','guides')
                 for file in sorted((out/name).rglob('*')) if file.is_file()}
        save(work/'report.json',dict(sourceSha256=expected,modelFingerprint=config['modelFingerprint'],
            modelSha256=config['modelSha256'],uvUnchanged=True,files=files))
        (work/'report.json').replace(out/'report.json')


if __name__=='__main__':
    try:
        config = read(sys.argv[2])
        watch_parent(config.get('ownerPid'))
        with cache_lock(config['out']):
            rebuild(config)
    except (ValueError,KeyError,IndexError,TypeError,RecursionError) as error:
        sys.exit(str(error))
