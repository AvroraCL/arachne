"""Measure actual exported surfaces and vertices against #15, without reading source recipes."""
import json
import math
import struct
import sys
from pathlib import Path
from OCP import (BRep, BRepAdaptor, BRepCheck, BRepGProp, GeomAbs, GProp, IFSelect,
                 IGESControl, STEPControl, TopAbs, TopExp, TopoDS)

root = Path(sys.argv[1])
center = (23, 34, -18)
x, y, z = map(math.radians, [23, 37, 69])
cx, cy, cz = map(math.cos, [x, y, z])
sx, sy, sz = map(math.sin, [x, y, z])
axis = (cz*sy*sx - sz*cx, sz*sy*sx + cz*cx, cy*sx)
measurements = {}


def check(label, points):
    radii, depths = [], []
    for p in points:
        offset = [a-b for a, b in zip(p, center)]
        depth = sum(i*j for i, j in zip(axis, offset))
        depths.append(depth)
        radii.append(math.sqrt(sum((i-depth*j)**2 for i, j in zip(offset, axis))))
    actual = [min(radii)*2, max(radii)*2, min(depths), max(depths)]
    error = max(abs(a-b) for a, b in zip(actual, [12, 30, -2, 2]))
    assert error < 0.001, (label, actual)
    assert all(min(abs(d-6), abs(d-15)) < .001 for d in radii)
    measurements[label] = dict(bore=actual[0], outer=actual[1], thickness=actual[3]-actual[2],
                               samples=len(points), maxDeviationMm=error)


def glb():
    raw = (root/'Washer.glb').read_bytes()
    length, = struct.unpack_from('<I',raw,12)
    g = json.loads(raw[20:20+length])
    node = next(n for n in g['nodes'] if n.get('name') == 'Washer')
    matrix = node['matrix']
    prim = g['meshes'][node['mesh']]['primitives'][0]
    a = g['accessors'][prim['attributes']['POSITION']]
    assert a['componentType'] == 5126 and a['type'] == 'VEC3'
    v = g['bufferViews'][a['bufferView']]
    start = length+28+v.get('byteOffset',0)+a.get('byteOffset',0)
    points = []
    for i in range(a['count']):
        p = struct.unpack_from('<3f',raw,start+i*v.get('byteStride',12)) + (1,)
        points.append([1000*sum(p[c]*matrix[c*4+r] for c in range(4)) for r in range(3)])
    check('GLB',points)


def elements(shape, kind):
    it = TopExp.TopExp_Explorer(shape,kind)
    while it.More():
        yield it.Current()
        it.Next()


def read(file):
    r = STEPControl.STEPControl_Reader() if file.endswith('.step') else IGESControl.IGESControl_Reader()
    assert r.ReadFile(str(root/file)) == IFSelect.IFSelect_RetDone and r.TransferRoots()
    return r.OneShape()


def cad(ext):
    result = read('Washer.'+ext)
    points = []
    walls = 0
    for f in elements(result,TopAbs.TopAbs_FACE):
        a = BRepAdaptor.BRepAdaptor_Surface(TopoDS.TopoDS.Face(f))
        if a.GetType()==GeomAbs.GeomAbs_Plane:
            continue
        assert a.GetType() in (GeomAbs.GeomAbs_Cylinder,GeomAbs.GeomAbs_SurfaceOfRevolution)
        walls += 1
        for i in range(16):
            u = a.FirstUParameter()+(a.LastUParameter()-a.FirstUParameter())*i/16
            for v in (a.FirstVParameter(),a.LastVParameter()):
                points.append(a.Value(u,v).Coord())
    assert walls==2
    check(ext.upper(),points)
    if ext=='step':
        assert BRepCheck.BRepCheck_Analyzer(result).IsValid()
        assert len(list(elements(result,TopAbs.TopAbs_SOLID)))==1
        assert all(BRep.BRep_Tool.IsClosed_s(s) for s in elements(result,TopAbs.TopAbs_SHELL))
        p = GProp.GProp_GProps()
        BRepGProp.BRepGProp.VolumeProperties_s(result,p)
        assert abs(p.Mass()-math.pi*(15**2-6**2)*4)<1e-5
        assert math.dist(p.CentreOfMass().Coord(),center)<1e-5
        measurements['STEP']['volumeMm3']=p.Mass()


cad('step')
cad('iges')
glb()
assembly=read('Assembly.step')
assert len(list(elements(assembly,TopAbs.TopAbs_SOLID)))==2
assert any(abs(s.Cylinder().Radius()-6)<.0001 for f in elements(assembly,TopAbs.TopAbs_FACE)
           if (s:=BRepAdaptor.BRepAdaptor_Surface(TopoDS.TopoDS.Face(f))).GetType()==GeomAbs.GeomAbs_Cylinder)
text=(root/'Assembly.step').read_text()
assert 'Housing' in text and 'Dial' in text and text.count('NEXT_ASSEMBLY_USAGE_OCCURRENCE')>=2
sleeve = read('Sleeve.step')
props = GProp.GProp_GProps()
BRepGProp.BRepGProp.VolumeProperties_s(sleeve, props)
assert abs(props.Mass()-math.pi*20**2*10) < 1e-5
measurements['Sleeve.step'] = dict(volumeMm3=props.Mass())

# Two 20 mm cubes centered at X=±15 mm form the cutter collection.
# Check the actual surfaces even for IGES, which carries no closed solids.
for operation, limits in [('difference', [(-5, 5)]), ('union', [(-25, 25)]),
                          ('intersection', [(-10, -5), (5, 10)])]:
    expected_area = sum(2 * (400 + 40 * (b-a)) for a, b in limits)
    expected_volume = sum(400 * (b-a) for a, b in limits)
    for ext in ['step', 'iges']:
        name = f'Collection-{operation}.{ext}'
        shape = read(name)
        assert BRepCheck.BRepCheck_Analyzer(shape).IsValid(), name
        props = GProp.GProp_GProps()
        BRepGProp.BRepGProp.SurfaceProperties_s(shape, props)
        assert abs(props.Mass()-expected_area) < 1e-5, (name, props.Mass())
        assert math.dist(props.CentreOfMass().Coord(), (0, 0, 0)) < 1e-5
        vertices = [BRep.BRep_Tool.Pnt_s(TopoDS.TopoDS.Vertex(v)).Coord()
                    for v in elements(shape, TopAbs.TopAbs_VERTEX)]
        xs = {round(p[0], 5) for p in vertices}
        assert all(a in xs and b in xs for a, b in limits), (name, xs)
        assert all(any(a <= x <= b for a, b in limits) for x in xs), (name, xs)
        assert all(abs(abs(c)-10) < 1e-5 for p in vertices for c in p[1:])
        measurements[name] = dict(surfaceMm2=props.Mass(), xBounds=sorted(xs))
        if ext == 'step':
            assert len(list(elements(shape, TopAbs.TopAbs_SOLID))) == len(limits)
            BRepGProp.BRepGProp.VolumeProperties_s(shape, props)
            assert abs(props.Mass()-expected_volume) < 1e-5
            measurements[name]['volumeMm3'] = props.Mass()
print(json.dumps(measurements,indent=2))
(root/'measurements.json').write_text(json.dumps(measurements,indent=2))
