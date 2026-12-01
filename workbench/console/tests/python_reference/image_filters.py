"""Spatial filters for linear premultiplied drawing-document pixels."""
import numpy as np
from tests.python_reference.paint_kernel import alpha_bounds_kernel, gaussian_blur_kernel, gaussian_box_kernel


def gaussian_box(radius):
    return gaussian_box_kernel()(radius)


def alpha_bounds(alpha, padding):
    # Compositor alpha is finite and normalized. Borrow packed masks and
    # alpha channels of interleaved RGBA, including the reversed PNG view.
    if (alpha.size and alpha.flags.aligned and alpha.dtype in (np.float32,np.uint8) and
            alpha.strides[1] in (alpha.itemsize,4*alpha.itemsize) and
            (native := alpha_bounds_kernel()) is not None):
        top,bottom,left,right = native(alpha)
        if bottom==0:
            return None
        return (max(0,top-padding),min(alpha.shape[0],bottom+padding),
                max(0,left-padding),min(alpha.shape[1],right+padding))
    rows = np.flatnonzero(alpha.max(axis=1) > 0)
    if not len(rows):
        return None
    columns = np.flatnonzero(alpha.max(axis=0) > 0)
    return (max(0, rows[0] - padding), min(alpha.shape[0], rows[-1] + padding + 1),
            max(0, columns[0] - padding), min(alpha.shape[1], columns[-1] + padding + 1))


def blur_gaussian(pixels, half, edge):
    if not pixels.size:
        return
    blur = gaussian_blur_kernel()
    if blur is None:
        raise RuntimeError('高斯滤镜需要新版 Rust 内核，请重新构建工作台')
    if pixels.dtype!=np.float32 or pixels.ndim!=3 or not pixels.flags.writeable:
        raise ValueError('高斯滤镜输入像素格式无效')
    contiguous = np.require(pixels,requirements=('C','A'))
    blur(contiguous,half,edge)
    if contiguous is not pixels:
        pixels[...] = contiguous
