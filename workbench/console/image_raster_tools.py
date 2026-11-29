"""Raster operations that sample the active pixel layer at the time of the edit."""
import numpy as np
from image_color_spaces import encode
from paint_kernel import (bucket_coverage_kernel, clone_sampling_kernel, clone_staging_kernel, clone_writeback_kernel, connected_area_kernel,
                          heal_tone_kernel, repair_staging_kernel, sparse_flood_kernel, spot_repair_kernel)


def rgba_bytes(alpha, premult, encode):
    rgb = np.divide(premult, alpha[:, None], out=np.zeros_like(premult), where=alpha[:, None]>0)
    if encode:
        rgb = encode(rgb)
    return np.rint(np.clip(np.column_stack((rgb, alpha)), 0, 1)*255).astype(np.int16)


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


def flood_matches(affected,alpha,premult,width,bounds,seed,tolerance,space):
    row0,row1,col0,col1 = bounds
    if alpha is not None and (native := sparse_flood_kernel()) is not None:
        matching = native(affected,alpha,premult,width,bounds,seed,tolerance,space)
        if matching is not None:
            return matching
    transfer = None if space=='linear' else lambda rgb: encode(rgb,space)
    sample = np.zeros(4, dtype=np.int16)
    index = np.searchsorted(affected, seed)
    if alpha is not None and index < len(affected) and affected[index] == seed:
        sample = rgba_bytes(alpha[index:index+1], premult[index:index+1], transfer)[0]
    matching = np.full((row1-row0,col1-col0),np.max(np.abs(sample))<=tolerance,dtype=bool)
    if alpha is not None:
        first,last = np.searchsorted(affected,[row0*width,row1*width])
        for start in range(first,last,131072):
            stop = min(start+131072,last)
            rows,columns = np.divmod(affected[start:stop],width)
            valid = (columns>=col0)&(columns<col1)
            colors = rgba_bytes(alpha[start:stop][valid],premult[start:stop][valid],transfer)
            matching[rows[valid]-row0,columns[valid]-col0] = (np.abs(colors-sample)<=tolerance).all(axis=1)
    return matching


def flood_samples(matching,selection,weighted,width,top,left,row,column,opacity,contiguous):
    if (native := bucket_coverage_kernel()) is not None:
        result = native(matching,selection,weighted,width,top,left,row,column,opacity,contiguous)
        if result is not None:
            return result
    if selection is not None:
        matching &= selection > 0
    if contiguous:
        matching = connected_area(matching,row,column)
    rows,columns = np.divmod(np.flatnonzero(matching),matching.shape[1])
    ids = ((rows+top)*width+columns+left).astype(np.int32)
    weights = np.full(len(ids),opacity,dtype=np.float32)
    if weighted:
        weights *= selection[rows,columns]/255
    return ids,weights


def flood_layer(surface, affected, paint, stroke, color, space):
    flood = stroke['flood']
    height, width = surface.uv_shape
    u, v = flood['point']
    column = min(width-1, int(u*width))
    row = height-1-min(height-1, int(v*height))
    seed = row*width+column
    rect = stroke.get('clip', (0, 0, 1, 1))
    row0, row1, col0, col1 = surface._selection_bounds(rect, stroke)
    if not (row0<=row<row1 and col0<=column<col1):
        return affected, paint
    tolerance = flood['tolerance']
    alpha, premult = paint.get('color', (None, None))
    matching = flood_matches(affected,alpha,premult,width,(row0,row1,col0,col1),seed,tolerance,space)
    selection,weighted = None,False
    if stroke.get('feather'):
        selection,weighted = surface._feathered_selection(rect,stroke),True
    elif 'coverage' in stroke:
        selection,weighted = surface._selection_bytes(rect,stroke),True
    elif 'polygon' in stroke or 'regions' in stroke:
        selection = surface._selection_tile(rect,stroke)
    ids,weights = flood_samples(matching,selection,weighted,width,row0,col0,row-row0,column-col0,
                                stroke['opacity'],flood['contiguous'])
    return surface._paint_strokes([(stroke, ids, weights)], {'color':True}, color, affected, paint)


def clone_layer(surface, affected, paint, stroke, source=None, *, backdrop=None):
    if source is None and (not len(affected) or 'color' not in paint):
        return affected, paint
    if stroke.get('preserveAlpha') and not len(affected):
        return affected, paint
    ids, brush = surface.stroke(stroke)
    if not len(ids):
        return affected, paint
    spec = stroke['clone']
    repair = spec.get('kind')
    native_stage = repair_staging_kernel() if repair else clone_staging_kernel()
    staged = None
    if native_stage is not None:
        height,width = surface.uv_shape
        raster_x,ox,oy = getattr(surface,'uv_window',(width,0,0))
        raster_y = raster_x if hasattr(surface,'uv_window') else height
        frame = (width,height,raster_x,raster_y,ox,oy)
        if repair:
            occupied = spot_occupied_ids(surface,stroke) if repair=='spot' else None
            staged = native_stage(frame,stroke,ids,brush,source,backdrop,occupied)
        else:
            staged = native_stage(frame,spec['offset'],ids,brush,affected,paint.get('color'),source)
    if staged is None:
        healing = healing_inputs(surface,stroke,source,backdrop) if repair else None
        samples = clone_sample_batches(surface,affected,paint,stroke,source,healing,ids,brush)
    else:
        samples = [staged] if len(staged[0]) else []
    if not samples:
        return affected, paint
    preserve = bool(stroke.get('preserveAlpha'))
    if not preserve:
        targets = samples[0][0] if len(samples)==1 else np.concatenate([tile[0] for tile in samples])
        affected, paint = surface._expand_paint(affected, paint, targets)
    if 'color' not in paint:
        paint['color'] = (np.zeros(len(affected), dtype=np.float32), np.zeros((len(affected), 3), dtype=np.float32))
    alpha, premult = paint['color']
    native = clone_writeback_kernel()
    for targets, opacity, color in samples:
        if native is not None and native(affected,alpha,premult,targets,opacity,color,preserve):
            continue
        index = np.searchsorted(affected, targets)
        if preserve:
            index = np.minimum(len(affected)-1, index)
            keep = affected[index] == targets
            index, opacity, color = index[keep], opacity[keep], color[keep]
            premult[index] = premult[index]*(1-opacity[:, None])+color*alpha[index, None]
        else:
            premult[index] = premult[index]*(1-opacity[:, None])+color
            alpha[index] = alpha[index]*(1-opacity)+opacity
    return affected, paint


def clone_sample_batches(surface, affected, paint, stroke, source, healing, ids, brush):
    dx, dy = stroke['clone']['offset']
    if source is None:
        active_color = paint['color']
        sample_active = surface._uv_paint_sampler(affected, active_color[0]>0, {'color':active_color})
    samples = []
    # Sample the entire stroke before writing any pixel. When source and
    # destination overlap, the brush cannot pick up its own new pixels.
    for start in range(0, len(ids), 131072):
        end = start+131072
        batch, coverage = ids[start:end], brush[start:end]
        u, v = surface._texel_uv(batch)
        if healing is not None:
            alpha, premult = healing(u,v)
        elif source is None:
            _, sampled = sample_active(u+dx, v+dy)
            alpha, premult = sampled['color']
        else:
            alpha, premult = sample_clone_source(surface, source, u+dx, v+dy)
        keep = alpha > 0
        if np.any(keep):
            weight = coverage[keep]
            samples.append((batch[keep], alpha[keep]*weight, premult[keep]*weight[:, None]))
    return samples


def sample_bilinear(height, width, pixels, u, v):
    x, y = u*width-.5, (1-v)*height-.5
    left, top = np.floor(x).astype(int), np.floor(y).astype(int)
    fx, fy = x-left, y-top
    result = np.zeros((len(u), 4), dtype=np.float32)
    for col, wx in ((left, 1-fx), (left+1, fx)):
        for row, wy in ((top, 1-fy), (top+1, fy)):
            valid = (col>=0)&(col<width)&(row>=0)&(row<height)
            result[valid] += pixels(row[valid],col[valid]) * (wx[valid]*wy[valid])[:, None]
    return result[:, 3], result[:, :3]


def sample_clone_source(surface, source, u, v):
    height,width = surface.uv_shape
    if (native := clone_sampling_kernel()) is not None and (sample := native(source,height,width,u,v)) is not None:
        return sample
    return sample_bilinear(height,width,lambda row,col:source[row*width+col],u,v)


def sample_repair_source(source,u,v):
    pixels,decode = source
    height,width = pixels.shape[:2]
    if (native := clone_sampling_kernel()) is not None and (sample := native(pixels,height,width,u,v,decode)) is not None:
        return sample

    def premultiply(row,col):
        hits = pixels[row,col]
        alpha = hits[:,3].astype(np.float32)/255
        return np.column_stack((decode[hits[:,:3]]*alpha[:,None],alpha))

    return sample_bilinear(height,width,premultiply,u,1-v)


def spot_occupied_ids(surface,stroke):
    footprint = {key:value for key,value in stroke.items() if key not in ('clip','coverage','regions','polygon','feather')}
    return surface.stroke(footprint)[0]


def healing_inputs(surface, stroke, source, backdrop):
    kind = stroke['clone']['kind']
    radius = stroke['radius']
    if kind == 'heal':
        stamps = np.array([stamp[:2] for stamp in stroke['stamps']])
        dx,dy = stroke['clone']['offset']
        phase = np.linspace(0, 2*np.pi, 24, endpoint=False)
        ring = np.column_stack((np.cos(phase),np.sin(phase)))*radius*1.5
        center = np.mean(stamps,axis=0)
        u,v = (center+ring).T
        sampled_alpha,sampled = sample_repair_source(source,u+dx,v+dy)
        target_alpha,target = sample_repair_source(backdrop,u,v)
        valid = (sampled_alpha>.1)&(target_alpha>.1)
        correction = np.median(target[valid]/target_alpha[valid,None]-sampled[valid]/sampled_alpha[valid,None],axis=0) if valid.any() else np.zeros(3)
        native = heal_tone_kernel()
        correct = native(source,backdrop,(dx,dy),correction) if native is not None else None

        def heal(u,v):
            if correct is not None and (result := correct(u,v)) is not None:
                return result
            alpha,premult = sample_repair_source(source,u+dx,v+dy)
            target_alpha,_ = sample_repair_source(backdrop,u,v)
            rgb = np.divide(premult,alpha[:,None],out=np.zeros_like(premult),where=alpha[:,None]>0)
            # Restore local tone while preserving the sampled detail.
            weight = np.minimum(alpha,target_alpha)
            return weight,np.clip(rgb+correction,0,1)*weight[:,None]
        return heal

    # Find clean pixels on opposite sides of the stroke. Prefer the pair with
    # similar color, which follows existing stripes and edges where possible.
    ids = spot_occupied_ids(surface,stroke)
    height,width = surface.uv_shape
    occupied = np.zeros((height,width),dtype=bool)
    occupied.flat[ids] = True
    pixels,decode = source
    source_h,source_w = pixels.shape[:2]
    native = spot_repair_kernel()
    sample = native(pixels,decode,occupied,radius) if native is not None else None

    def nearby(u,v,dx,dy):
        color = np.zeros((len(u),3),dtype=np.float32)
        reach = np.zeros(len(u),dtype=np.float32)
        for step in (1,1.5,2.25,3.5,5):
            x,y = u+dx*step,v+dy*step
            col,row = np.floor(x*width).astype(int),np.floor((1-y)*height).astype(int)
            indices = np.flatnonzero((reach==0)&(col>=0)&(col<width)&(row>=0)&(row<height))
            indices = indices[~occupied[row[indices],col[indices]]]
            hits = pixels[np.floor(y[indices]*source_h).astype(int).clip(0,source_h-1),
                          np.floor(x[indices]*source_w).astype(int).clip(0,source_w-1)]
            visible = hits[:,3]>=26
            indices = indices[visible]
            color[indices] = decode[hits[visible,:3]]
            reach[indices] = step
            if np.all(reach>0):
                break
        return color,reach

    def spot(u,v):
        if sample is not None and (result := sample(u,v)) is not None:
            return result
        alpha,_ = sample_repair_source(source,u,v)
        score = np.full(len(u),np.inf,dtype=np.float32)
        result = np.zeros((len(u),3),dtype=np.float32)
        for x,y in ((1,0),(0,1),(.707,.707),(.707,-.707)):
            c,d = nearby(u,v,x*radius,y*radius)
            e,f = nearby(u,v,-x*radius,-y*radius)
            good = (d>0)&(f>0)
            cost = np.linalg.norm(c-e,axis=1)+.012*(d+f)
            keep = good&(cost<score)
            score[keep] = cost[keep]
            result[keep] = (c[keep]*f[keep,None]+e[keep]*d[keep,None])/(d[keep]+f[keep])[:,None]
        weight = alpha*np.isfinite(score)
        return weight,result*weight[:,None]
    return spot
