"""Previous Python mask stack used to compare coverage with the native worker."""
import numpy as np
from tests.material_mask_kernel_reference import (material_mask_blend_kernel, material_mask_geometry_kernel,
    material_mask_levels_kernel, material_mask_strokes_kernel, material_mask_tile_kernels)
from tests.paint_mask_generators_reference import preview_generator, smooth
from tests.python_reference.paint_worker import sample


def at_range(ids, start, end):
    return slice(*np.searchsorted(ids,[start,end]))


def mask_strokes(initial, surface_mask, ids):
    if surface_mask is None or not len(ids):
        return initial
    native = material_mask_strokes_kernel()
    if native is not None and native(initial,surface_mask,ids):
        return initial
    indexes, opacity, value = surface_mask
    span = at_range(indexes,ids[0],ids[-1]+1)
    wanted = indexes[span]
    local = np.searchsorted(ids,wanted)
    match = (local<len(ids))&(ids[np.minimum(local,len(ids)-1)]==wanted)
    selected = local[match]
    initial[selected] = initial[selected]*(1-opacity[span][match])+value[span][match]
    return initial


def blend_mask_value(previous, value, mode):
    if mode=='multiply':
        return previous*value
    if mode=='add':
        return np.minimum(1,previous+value)
    if mode=='subtract':
        return np.maximum(0,previous-value)
    if mode=='max':
        return np.maximum(previous,value)
    if mode=='min':
        return np.minimum(previous,value)
    return value


def mask_effects(coverage, effects, generated, surface, ids, read_anchor=None):
    tile = material_mask_tile_kernels()
    gathered = tile[0](coverage, surface.allowed, ids) if tile is not None else None
    if gathered is None:
        eligible = surface.allowed[ids]
        selected = ids[eligible]
        previous = coverage[eligible]
    else:
        eligible, selected, previous = gathered
    if not len(selected):
        return np.zeros_like(coverage) if generated else coverage
    native = material_mask_blend_kernel()
    levels = material_mask_levels_kernel()
    geometry = material_mask_geometry_kernel()
    for effect in effects:
        kind = effect['kind']
        if kind=='invert':
            value = None
        elif kind=='anchor':
            value = read_anchor(effect, selected)
        elif kind=='levels':
            black,white = effect['black'],effect['white']
            span, power = white-black, 1/effect['gamma']
            value = levels(previous,black,span,power) if levels is not None else None
            if value is None:
                value = np.clip((previous-black)/span,0,1)**power
        elif kind in ('edgeWear','surfaceNoise'):
            value = preview_generator(surface, selected, effect)
        else:
            axis = 'xyz'.index(effect['axis'][-1])
            reverse = effect['axis'].startswith('-')
            center, feather = effect['center'], effect['feather']
            if kind=='height':
                low, high = surface.low[axis], surface.high[axis]
                span = max(1e-6,high-low)
                source, owners = surface.xyz, None
            else:
                low, span = 0, 1
                source, owners = surface.normals, surface.owner
            value = geometry(source,owners,selected,axis,reverse,low,span,center,feather) if geometry is not None else None
            if value is None:
                value = (source[selected,axis]-low)/span if owners is None else (source[owners[selected],axis]+1)*.5
                value = smooth(((1-value if reverse else value)-center)/feather+.5)
        mode, opacity = effect.get('blend'), effect['opacity']
        combined = native(previous,value,mode,opacity) if native is not None else None
        if combined is None:
            value = blend_mask_value(previous,1-previous if kind=='invert' else value,mode)
            combined = previous*(1-opacity)+value*opacity
        previous = combined
    if gathered is None:
        coverage[eligible] = previous
        if generated:
            coverage[~eligible] = 0
    else:
        tile[1](coverage, eligible, previous, generated)
    return coverage


def mask_coverage(prepared, surface, ids, u, v, read_anchor=None):
    image, strokes, base, effects, after, generated = prepared
    coverage = sample(image,u,v,'mask') if image is not None else np.full(len(ids),base,dtype=np.float32)
    if not after:
        coverage = mask_strokes(coverage, strokes, ids)
    if effects:
        coverage = mask_effects(coverage, effects, generated, surface, ids, read_anchor)
    if after and strokes is not None:
        coverage = mask_strokes(coverage, strokes, ids)
        if generated:
            coverage[~surface.allowed[ids]] = 0
    return coverage
