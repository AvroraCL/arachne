"""Fixtures that mirror how Arachne writes `arachneFaceGroups`.

A quad `a,b,c,d` is exported as triangles `[a,b,d]` and `[b,c,d]`, both tagged with
the authored face id (workbench/console/native-paint/primitive_glb.rs). Two variants:

  clean  the two triangles share vertices, like a mesh that never hit a seam split
  split  the shared edge has separate vertices, like a real GLB export with
         per-corner normals or UV seams

The split variant is the honest default for Arachne output, so the merge refuses it
and reports why instead of welding by position behind the user's back.
"""

from glb_fixture import quad_tris, write_glb, write_glb_scene


def quad(x, y, z=0.0, size=1.0):
    return [(x, y, z), (x + size, y, z), (x + size, y + size, z), (x, y + size, z)]


def _primitive(positions, tris, groups, material=0, uvs=None, uv_layers=None):
    return dict(positions=positions, uvs=uvs or [(0.0, 0.0)] * len(positions),
                uv_layers=uv_layers, tris=tris, groups=groups, material=material)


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


def write_double_uv(path):
    """Two UV layers on one quad pair: a base map plus a second sheet.

    Layer 1 holds a scaled and offset copy of layer 0, so both layers have four
    distinct coordinates per quad. A merge that writes only the active layer leaves
    layer 1 collapsed at (0,0), which is the reported regression.
    """
    positions = quad(0, 0) + quad(1, 0)
    tris, groups = [], []
    for index, (a, b, c, d) in enumerate([(0, 1, 2, 3), (4, 5, 6, 7)]):
        for triangle in quad_tris(a, b, c, d):
            tris.append(triangle)
            groups.append(index)
    corners = [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)]
    layer0 = corners + [(u + 0.5, v) for u, v in corners]
    layer1 = [(0.25 + 0.5 * u, 0.25 + 0.5 * v) for u, v in layer0]
    write_glb(path, [_primitive(positions, tris, groups, 0, uvs=layer0, uv_layers=[layer0, layer1])],
              name="DoubleUvMesh")
    return path


def write_multi(path):
    """Two separate meshes, like a real Arachne scene export.

    QuadA: two quads in one primitive.
    QuadB: one quad plus one authored triangle, in two primitives.
    Polygon indices are per mesh, so a shared cursor across primitives would land
    QuadB's groups on QuadA's polygons.
    """
    positions = quad(0, 0) + quad(1, 0)
    tris, groups = [], []
    for index, (a, b, c, d) in enumerate([(0, 1, 2, 3), (4, 5, 6, 7)]):
        for triangle in quad_tris(a, b, c, d):
            tris.append(triangle)
            groups.append(index)
    first = dict(name="QuadA", primitives=[_primitive(positions, tris, groups, 0)])

    quad_tris_b = quad_tris(0, 1, 2, 3)
    triangle_b = [(0, 9, 0), (1, 9, 0), (0, 10, 0)]
    second = dict(name="QuadB", primitives=[
        _primitive(quad(0, 5), quad_tris_b, [7, 7], 0),
        _primitive(triangle_b, [(0, 1, 2)], [8], 0),
    ])
    write_glb_scene(path, [first, second])
    return path


def write_scene(path, count=4, size=20):
    """Several meshes, each a dense quad grid: the per-mesh cursor at a size worth measuring."""
    meshes = []
    row = size + 1
    for index in range(count):
        positions = [(float(x), float(y), float(index)) for y in range(row) for x in range(row)]
        tris, groups = [], []
        for y in range(size):
            for x in range(size):
                a, b = y * row + x, y * row + x + 1
                c, d = (y + 1) * row + x + 1, (y + 1) * row + x
                for triangle in quad_tris(a, b, c, d):
                    tris.append(triangle)
                groups.extend([y * size + x] * 2)
        meshes.append(dict(name="Grid%d" % index,
                           primitives=[_primitive(positions, tris, groups, 0)]))
    write_glb_scene(path, meshes)
    return path


if __name__ == "__main__":
    print(write_clean("fixture_clean.glb"))
    print(write_split("fixture_split.glb"))
    print(write_multi("fixture_multi.glb"))
