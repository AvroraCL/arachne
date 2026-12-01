"""Read embedded GLB buffers for the remaining Python modeling workers."""
import json

from tests.python_reference.paint_kernel import glb_binary_kernels


def glb_binary():
    kernels = glb_binary_kernels()
    if kernels is None:
        raise ValueError('读写 GLB 需要新版 Rust 内核，请重新构建原生库或更新桌面版')
    return kernels


def glb_parts(data):
    json_end, binary_start = glb_binary()[0](data)
    metadata = data[20:json_end]
    scene = json.loads(metadata)
    binary_size = len(data)-binary_start
    buffers = scene.get('buffers', [])
    if (len(buffers) != 1 or 'uri' in buffers[0] or
            not binary_size - 3 <= buffers[0]['byteLength'] <= binary_size or
            any('uri' in image for image in scene.get('images', []))):
        raise ValueError('请使用不依赖外部文件的登记 GLB')
    return scene, memoryview(data)[binary_start:], metadata
