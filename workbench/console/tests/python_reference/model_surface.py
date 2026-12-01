"""Surface assembly shared by the Python projection workers."""

from tests.python_reference.paint_kernel import registration_surface_kernel


def surface(model, *, frames_only=False, settings=None):
    assemble = registration_surface_kernel()
    if assemble is None:
        raise ValueError('生成模型表面需要新版 Rust 内核，请重新构建原生库或更新桌面版')
    return assemble(model.primitives,model.worlds(),model.nodes,settings or {},frames_only)
