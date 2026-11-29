"""NumPy reference for ordered sparse paint replay."""
import numpy as np
from paint_channels import RGB, DEFAULTS, channel_value
from paint_surface import paint_pixel_indices, unique_paint_pixels


def replay_reference(self, samples, channels, color, affected, paint):
    # Each channel has its own stroke opacity and premultiplied value.
    if not samples:
        return affected,paint
    expanding = [ids for stroke,ids,_ in samples if not stroke.get('preserveAlpha')]
    if expanding:
        combined = unique_paint_pixels([affected,*expanding],len(self.allowed))
        affected,paint = self._reindex_paint(affected,paint,combined)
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
