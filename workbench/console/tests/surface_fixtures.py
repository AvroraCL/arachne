"""In-memory geometry for testing surface operations independently of NPZ."""
from types import SimpleNamespace

import numpy as np
from tests.python_reference.paint_surface import Surface


def surface_from_arrays(positions, valid, normals, objects, xyz, owner, allowed, *,
                        polygons=None, protected=None, edges_path=None):
    mesh = SimpleNamespace(
        positions=positions, valid=valid, target=positions[valid], normals=normals,
        objects=objects, polygons=polygons, protected=protected,
        bounds=(positions.min(axis=(0, 1)), positions.max(axis=(0, 1))),
    )
    return Surface(mesh, xyz, owner, allowed, np.flatnonzero(allowed).astype(np.int32),
                   edges_path=edges_path, uv_shape=None)
