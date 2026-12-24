"""Fixtures that mirror how Arachne writes `arachneFaceGroups`.

A quad `a,b,c,d` is exported as triangles `[a,b,d]` and `[b,c,d]`, both tagged with
the authored face id (workbench/console/native-paint/primitive_glb.rs). Two variants:

  clean  the two triangles share vertices, like a mesh that never hit a seam split
  split  the shared edge has separate vertices, like a real GLB export with
         per-corner normals or UV seams

The split variant is the honest default for Arachne output, so the merge refuses it
and reports why instead of welding by position behind the user's back.
"""

from glb_fixture import quad_tris, write_glb


def quad(x, y, z=0.0, size=1.0):
    return [(x, y, z), (x + size, y, z), (x + size, y + size, z), (x, y + size, z)]


def _primitive(positions, tris, groups, material=0, uvs=None):
    return dict(positions=positions, uvs=uvs or [(0.0, 0.0)] * len(positions),
                tris=tris, groups=groups, material=material)


def write_clean(path):
    positions = quad(0, 0) + quad(1, 0)
    tris, groups = [], []
    for index, (a, b, c, d) in enumerate([(0, 1, 2, 3), (4, 5, 6, 7)]):
        for triangle in quad_tris(a, b, c, d):
            tris.append(triangle)
            groups.append(index)
    first = _primitive(positions, tris, groups, 0)
    triangle = _primitive([(0, 3, 0), (1, 3, 0), (0, 4, 0)], [(0, 1, 2)], [2], 0)
    second = _primitive(quad(3, 0), quad_tris(0, 1, 2, 3), [0, 0], 1)
    write_glb(path, [first, triangle, second], name="FixtureMesh")
    return path


def write_split(path):
    # a,b,d / b',c,d' with b' and d' at the same positions as b and d
    positions = [(0, 0, 0), (1, 0, 0), (0, 1, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0)]
    tris = [(0, 1, 2), (3, 4, 5)]
    write_glb(path, [_primitive(positions, tris, [0, 0], 0)], name="SplitMesh")
    return path


if __name__ == "__main__":
    print(write_clean("fixture_clean.glb"))
    print(write_split("fixture_split.glb"))
