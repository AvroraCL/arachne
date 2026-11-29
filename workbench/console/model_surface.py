"""Surface assembly shared by the Python projection workers."""

from paint_kernel import registration_atlas_kernel, registration_surface_kernel, read_registration_cache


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
