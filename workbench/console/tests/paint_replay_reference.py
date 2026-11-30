"""NumPy reference for ordered sparse paint replay."""
import numpy as np
from paint_channels import RGB, DEFAULTS, channel_value
from paint_surface import iter_strokes, paint_pixel_indices, unique_paint_pixels


def reindex_paint(affected,paint,combined):
    if not len(affected):
        return combined,{}
    if len(combined)==len(affected):
        return affected,paint
    indices = np.searchsorted(combined,affected)
    expanded = {}
    for name,(alpha,value) in paint.items():
        a = np.zeros(len(combined),dtype=np.float32)
        v = np.zeros((len(combined),value.shape[1]),dtype=np.float32)
        a[indices],v[indices] = alpha,value
        expanded[name] = a,v
    return combined,expanded


def replay_reference(self, samples, channels, color, affected, paint):
    # Each channel has its own stroke opacity and premultiplied value.
    if not samples:
        return affected,paint
    expanding = [ids for stroke,ids,_ in samples if not stroke.get('preserveAlpha')]
    if expanding:
        combined = unique_paint_pixels([affected,*expanding],len(self.allowed))
        affected,paint = reindex_paint(affected,paint,combined)
    for stroke, ids, opacity in samples:
        if not len(ids) or not len(affected):
            continue
        if stroke.get('preserveAlpha'):
            lookup = np.minimum(len(affected)-1, paint_pixel_indices(affected,ids))
            found = affected[lookup] == ids
            ids, opacity = lookup[found], opacity[found]
        else:
            ids = paint_pixel_indices(affected,ids)
        for name, enabled in stroke['channels'].items():
            if not enabled or name not in channels:
                continue
            count = 3 if name in RGB else 1
            if name not in paint:
                paint[name] = (np.zeros(len(affected),dtype=np.float32),
                               np.zeros((len(affected),count),dtype=np.float32))
            alpha, premult = paint[name]
            lock_alpha = bool(stroke.get('preserveAlpha'))
            erase = not lock_alpha and stroke['erase']
            value = None if erase else channel_value(name,stroke['values'].get(name,DEFAULTS[name]),color)
            if lock_alpha:
                premult[ids] = premult[ids]*(1-opacity[:,None])+alpha[ids,None]*opacity[:,None]*value
                continue
            premult[ids] *= 1-opacity[:,None]
            alpha[ids] *= 1-opacity
            if not erase:
                premult[ids] += opacity[:,None]*value
                alpha[ids] += opacity
    return affected,paint


def mask_reference(self, strokes, *, reference=None):
    if not strokes:
        return None
    def source_for(stroke):
        return self if reference is None else reference(stroke)
    def sample(stroke, source):
        ids, opacity = source.stroke(stroke)
        if source is self:
            return ids, opacity
        keep = self.allowed[ids]
        return ids[keep], opacity[keep]

    if any('region' in stroke or 'strokeBlock' in stroke for stroke in strokes):
        alpha = np.zeros(len(self.allowed),dtype=np.float32)
        value = np.zeros_like(alpha)
        for stroke in iter_strokes(strokes):
            source = source_for(stroke)
            ids,opacity = sample(stroke, source)
            value[ids] = value[ids]*(1-opacity)+stroke['value']*opacity
            alpha[ids] = alpha[ids]*(1-opacity)+opacity
        affected = np.flatnonzero(alpha).astype(np.int32)
        return affected,alpha[affected],value[affected]
    samples = [(stroke,*sample(stroke,source_for(stroke))) for stroke in strokes]
    affected = unique_paint_pixels([ids for _,ids,_ in samples],len(self.allowed))
    alpha = np.zeros(len(affected),dtype=np.float32)
    value = np.zeros_like(alpha)
    for stroke, ids, opacity in samples:
        ids = paint_pixel_indices(affected,ids)
        value[ids] = value[ids]*(1-opacity)+stroke['value']*opacity
        alpha[ids] = alpha[ids]*(1-opacity)+opacity
    return affected,alpha,value
