"""Raster operations that sample the active pixel layer at the time of the edit."""
import numpy as np
from tests.python_reference.paint_kernel import (bucket_fill_kernel, clone_staging_kernel, clone_writeback_kernel,
                          connected_area_kernel, repair_staging_kernel)


def connected_area(matching, row, column):
    if not matching[row, column]:
        return np.zeros_like(matching)
    if matching.all():
        return matching
    if (native := connected_area_kernel()) is not None:
        return native(matching,row,column)
    reached = np.zeros_like(matching)
    run_cache = {}
    todo = []

    def visit(y, left, right):
        if y not in run_cache:
            edges = np.flatnonzero(np.diff(matching[y], prepend=False, append=False))
            run_cache[y] = edges[::2], edges[1::2]
        starts, ends = run_cache[y]
        first = np.searchsorted(ends, left, side='right')
        stop = np.searchsorted(starts, right)
        for start, end in zip(starts[first:stop], ends[first:stop]):
            if not reached[y, start]:
                reached[y, start:end] = True
                todo.append((y, start, end))

    visit(row, column, column+1)
    while todo:
        y, left, right = todo.pop()
        if y > 0:
            visit(y-1, left, right)
        if y+1 < len(matching):
            visit(y+1, left, right)
    return reached


def flood_layer(surface, affected, paint, stroke, color, space):
    flood = stroke['flood']
    height, width = surface.uv_shape
    u, v = flood['point']
    column = min(width-1, int(u*width))
    row = height-1-min(height-1, int(v*height))
    rect = stroke.get('clip', (0, 0, 1, 1))
    row0, row1, col0, col1 = surface._selection_bounds(rect, stroke)
    if not (row0<=row<row1 and col0<=column<col1):
        return affected, paint
    alpha, premult = paint.get('color', (None, None))
    selection,weighted = None,False
    if stroke.get('feather'):
        selection,weighted = surface._feathered_selection(rect,stroke),True
    elif 'coverage' in stroke:
        selection,weighted = surface._selection_bytes(rect,stroke),True
    elif 'polygon' in stroke or 'regions' in stroke:
        selection = surface._selection_tile(rect,stroke)
    fill = bucket_fill_kernel()
    if fill is None:
        raise RuntimeError('油漆桶需要新版 Rust 内核，请重新构建工作台')
    ids,weights = fill(affected,alpha,premult,width,(row0,row1,col0,col1),row,column,
                       flood['tolerance'],space,selection,weighted,stroke['opacity'],flood['contiguous'])
    return surface._paint_strokes([(stroke, ids, weights)], {'color':True}, color, affected, paint)


def clone_layer(surface, affected, paint, stroke, source=None, *, backdrop=None):
    if source is None and (not len(affected) or 'color' not in paint):
        return affected, paint
    preserve = bool(stroke.get('preserveAlpha'))
    if preserve and not len(affected):
        return affected, paint
    ids, brush = surface.stroke(stroke)
    if not len(ids):
        return affected, paint

    spec = stroke['clone']
    repair = spec.get('kind')
    stage = repair_staging_kernel() if repair else clone_staging_kernel()
    writeback = clone_writeback_kernel()
    if stage is None or writeback is None:
        raise RuntimeError('仿制和修复需要新版 Rust 内核，请重新构建工作台')
    height,width = surface.uv_shape
    raster_x,ox,oy = getattr(surface,'uv_window',(width,0,0))
    raster_y = raster_x if hasattr(surface,'uv_window') else height
    frame = width,height,raster_x,raster_y,ox,oy
    if repair:
        occupied = spot_occupied_ids(surface,stroke) if repair=='spot' else None
        samples = stage(frame,stroke,ids,brush,source,backdrop,occupied)
    else:
        samples = stage(frame,spec['offset'],ids,brush,affected,paint.get('color'),source)
    if samples is None:
        raise ValueError('仿制或修复的像素缓冲区无效')
    targets,opacity,color = samples
    if not len(targets):
        return affected, paint

    if not preserve:
        affected,paint = surface._expand_paint(affected,paint,targets)
    alpha,premult = paint.get('color',(None,None))
    if alpha is None:
        alpha = np.zeros(len(affected),dtype=np.float32)
        premult = np.zeros((len(affected),3),dtype=np.float32)
    else:
        alpha = np.require(alpha,np.float32,('C','A','W'))
        premult = np.require(premult,np.float32,('C','A','W'))
    if not writeback(affected,alpha,premult,targets,opacity,color,preserve):
        raise ValueError('无法写入仿制或修复的像素')
    paint['color'] = alpha,premult
    return affected,paint


def spot_occupied_ids(surface,stroke):
    footprint = {key:value for key,value in stroke.items() if key not in ('clip','coverage','regions','polygon','feather')}
    return surface.stroke(footprint)[0]
