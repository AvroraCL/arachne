"""Geometry-only reader for Camo's static binary Painter.fbx (FBX 7.4+).

Preserve model names, material assignments and per-corner normals/UDIMs. Only
the geometry, transform and connection records below are read. In particular
neither embedded media nor paths supplied by the FBX are opened or extracted.
"""

from array import array
from collections import defaultdict
import json
import math
from pathlib import Path
import struct
import sys
import zlib


MAGIC = b"Kaydara FBX Binary  \x00\x1a\x00"
LIMIT = 128 * 1024**2
FIELDS = set("""
GlobalSettings Properties70 P Objects Connections C Model Geometry Material Deformer
Vertices PolygonVertexIndex MappingInformationType ReferenceInformationType
LayerElementNormal Normals NormalsIndex NormalIndex LayerElementUV UV UVIndex
LayerElementMaterial Materials
""".split())
SCALARS = {key: struct.Struct("<" + code) for key, code in
           {"Y": "h", "I": "i", "L": "q", "C": "b", "D": "d", "F": "f", "B": "b"}.items()}


def check(condition, message="二进制记录不完整"):
    if not condition:
        raise ValueError("Painter.fbx " + message)


class Node:
    def __init__(self, args=()):
        self.args = args
        self.children = defaultdict(list)

    def first(self, name):
        matches = self.children.get(name)
        return matches[0] if matches else None

    def value(self, name):
        child = self.first(name)
        check(child and len(child.args) == 1, "缺少或损坏 " + name)
        return child.args[0]

    def properties(self):
        props = self.first("Properties70")
        return {p.args[0]: p.args[4:] for p in props.children["P"]} if props else {}


class Reader:
    def __init__(self, data):
        check(data[:23] == MAGIC and len(data) >= 27, "需要 Camo 导出的二进制 FBX")
        version, = struct.unpack_from("<I", data, 23)
        check(7400 <= version < 8000, "仅支持二进制 FBX 7.4 至 7.x")
        self.header = struct.Struct("<IIIB" if version < 7500 else "<QQQB")
        self.data = memoryview(data)
        self.remaining = 4 * LIMIT
        self.nodes = 0

    def attrs(self, pos, end, count):
        check(count <= 64)
        data = self.data
        for _ in range(count):
            check(pos < end)
            kind = chr(data[pos])
            pos += 1
            if kind in SCALARS:
                typ = SCALARS[kind]
                yield typ.unpack_from(data, pos)[0]
                pos += typ.size
            elif kind == "S":
                length, = struct.unpack_from("<I", data, pos)
                pos += 4
                check(pos + length <= end)
                yield bytes(data[pos:pos + length]).decode("utf-8")
                pos += length
            else:
                check(kind in ("d", "f", "i", "l"), "不支持的属性类型")
                n, encoding, length = struct.unpack_from("<III", data, pos)
                pos += 12
                values = array("q" if kind == "l" else kind)
                expected = n * values.itemsize
                self.remaining -= expected
                check(self.remaining >= 0 and pos + length <= end and encoding in (0, 1), "数组超限或编码无效")
                raw = data[pos:pos + length]
                if encoding:
                    stream = zlib.decompressobj()
                    raw = stream.decompress(raw, expected + 1)
                    check(stream.eof and not stream.unused_data, "压缩数据无效")
                check(len(raw) == expected, "数组长度无效")
                values.frombytes(raw)
                if sys.byteorder == "big":
                    values.byteswap()
                yield values
                pos += length
        check(pos == end)

    def read(self, parent, pos=27, limit=None, depth=0):
        check(depth < 64, "节点嵌套过深")
        limit = len(self.data) if limit is None else limit
        while pos < limit:
            self.nodes += 1
            check(self.nodes <= 200000 and pos + self.header.size <= limit)
            end, count, length, size = self.header.unpack_from(self.data, pos)
            pos += self.header.size
            if not (end or count or length or size):
                check(depth == 0 or pos == limit)
                return
            tail = pos + size + length
            check(pos < tail <= end <= limit)
            key = bytes(self.data[pos:pos + size]).decode("ascii")
            if key in FIELDS:
                node = Node(tuple(self.attrs(pos + size, tail, count)))
                parent.children[key].append(node)
                if key != "Material":
                    self.read(node, tail, end, depth + 1)
            pos = end
        check(depth > 0, "缺少结束标记")


# Row-major matrices internally. FBX distances use UnitScaleFactor centimetres.
I = (1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)


def mul(a, b):
    return tuple(sum(a[i + k] * b[k * 4 + j] for k in range(4))
                 for i in (0, 4, 8, 12) for j in range(4))


def axes(settings):
    scale = settings.get("UnitScaleFactor", (1,))[0] / 100
    check(math.isfinite(scale) and scale > 0, "长度单位无效")
    result = [0] * 15 + [1]
    columns = set()
    for i, key in enumerate(("CoordAxis", "UpAxis", "FrontAxis")):
        axis = settings.get(key, (i,))[0]
        sign = settings.get(key + "Sign", (1,))[0]
        check(axis in (0, 1, 2) and axis not in columns and sign in (-1, 1), "坐标轴无效")
        result[4 * i + axis] = scale * sign
        columns.add(axis)
    return result


def transform(props, geometric=False):
    prefix = "Geometric" if geometric else "Lcl "
    scaling = props.get(prefix + "Scaling", (1, 1, 1))
    translation = props.get(prefix + "Translation", (0, 0, 0))
    angles = props.get(prefix + "Rotation", (0, 0, 0))
    order = props.get("RotationOrder", (0,))[0]
    check(order in range(6) and len(angles) == len(translation) == len(scaling) == 3
          and all(scaling), "无效的变换")
    # Refuse unsupported rig/constraint pivots instead of dropping them silently.
    for key in ("PreRotation", "PostRotation", "RotationOffset", "RotationPivot", "ScalingOffset", "ScalingPivot"):
        check(not any(props.get(key, ())), "请先烘焙非标准旋转或缩放枢轴")
    m = list(I)
    m[0], m[5], m[10] = scaling
    for axis in ("012", "021", "120", "102", "201", "210")[order]:
        i = int(axis)
        a = math.radians(angles[i])
        if a:
            x, y = (i + 1) % 3, (i + 2) % 3
            rot = list(I)
            rot[5 * x] = rot[5 * y] = math.cos(a)
            rot[4 * x + y], rot[4 * y + x] = -math.sin(a), math.sin(a)
            m = list(mul(rot, m))
    m[3], m[7], m[11] = translation
    return m


def attribute(layer, name, width):
    data = layer.value(name)
    # Match the original Painter import: round UVs to the float32 vertex
    # domain before the glTF V-axis conversion, including higher UDIM rows.
    if name == "UV":
        data = array("f", data)
    mapping = layer.value("MappingInformationType")
    ref = layer.value("ReferenceInformationType")
    check(ref in ("Direct", "IndexToDirect") and len(data) % width == 0, name + " 数据无效")
    indices = None
    if ref == "IndexToDirect":
        key = name + "Index"
        indices = layer.value("NormalIndex" if name == "Normals" and not layer.first(key) else key)
    check(mapping in ("ByPolygonVertex", "ByVertice", "ByVertex", "ByPolygon", "AllSame"), name + " 映射不受支持")

    def sample(point, corner, face):
        if mapping == "ByPolygonVertex":
            i = corner
        elif mapping == "ByPolygon":
            i = face
        else:
            i = 0 if mapping == "AllSame" else point
        if indices is not None:
            i = indices[i]
        offset = width * i
        check(0 <= offset and offset + width <= len(data), name + " 索引越界")
        return data[offset:offset + width]

    return sample


def unit(v):
    length = math.hypot(*v)
    check(math.isfinite(length) and length > 0, "法线无效")
    return v[0] / length, v[1] / length, v[2] / length


def face_normal(a, b, c):
    x, y, z = (b[i] - a[i] for i in range(3))
    u, v, w = (c[i] - a[i] for i in range(3))
    return unit((y * w - z * v, z * u - x * w, x * v - y * u))


class Primitive:
    def __init__(self):
        self.cache = {}
        self.vertices = bytearray()
        self.indices = bytearray()
        self.low = [math.inf] * 3
        self.high = [-math.inf] * 3

    def add(self, point, pos, normal, uv):
        u, v = uv
        packed = struct.pack("<8f", *pos, *normal, u, 1 - v)
        # Keep UV seams and hard edges, and never weld separate control points.
        key = point, packed
        index = self.cache.get(key)
        if index is None:
            check(all(map(math.isfinite, (*pos, u, v))), "坐标或 UV 无效")
            index = len(self.cache)
            self.cache[key] = index
            self.vertices.extend(packed)
            for i, n in enumerate(pos):
                self.low[i] = min(self.low[i], n)
                self.high[i] = max(self.high[i], n)
        return index


def primitives(geometry, materials, remaining):
    points = array("f", geometry.value("Vertices"))
    corners = geometry.value("PolygonVertexIndex")
    check(len(points) % 3 == 0 and 0 < len(corners) <= remaining // 4, "顶点数据无效")
    check(geometry.first("LayerElementUV"), "缺少绘制 UV")
    uv = attribute(geometry.first("LayerElementUV"), "UV", 2)
    layer = geometry.first("LayerElementNormal")
    normal = attribute(layer, "Normals", 3) if layer else None
    layer = geometry.first("LayerElementMaterial")
    material = layer.value("Materials") if layer else [0]
    mode = layer.value("MappingInformationType") if layer else "AllSame"
    check(mode in ("AllSame", "ByPolygon") and materials and all(label for _, label in materials),
          "材质绑定无效")
    result = defaultdict(Primitive)
    face = 0
    polygon = []
    for corner, code in enumerate(corners):
        point = code if code >= 0 else ~code
        check(point * 3 + 2 < len(points) and len(polygon) < 4, "顶点索引无效或面不是三角形、四边形")
        polygon.append((point, points[point * 3:point * 3 + 3], corner))
        if code >= 0:
            continue
        check(len(polygon) >= 3, "多边形顶点不足")
        slot = material[face if mode == "ByPolygon" else 0]
        check(0 <= slot < len(materials), "材质索引越界")
        prim = result[materials[slot]]
        previous = len(prim.vertices) + len(prim.indices)
        flat = None
        indices = []
        for point, pos, at in polygon:
            # Some meshes use zero placeholders among valid split normals.
            authored = normal(point, at, face) if normal else None
            if authored is not None and any(authored):
                n = unit(authored)
            else:
                if flat is None:
                    flat = face_normal(*(p[1] for p in polygon[:3]))
                n = flat
            indices.append(prim.add(point, pos, n, uv(point, at, face)))
        # Use the same 0-2 diagonal as Camo's Cinema 4D snapshotter.
        prim.indices.extend(struct.pack("<III", *indices[:3]))
        if len(indices) == 4:
            prim.indices.extend(struct.pack("<III", indices[0], indices[2], indices[3]))
        remaining -= len(prim.vertices) + len(prim.indices) - previous
        check(remaining >= 0, "转换结果超过 128 MiB")
        face += 1
        polygon.clear()
    check(not polygon and face, "多边形数据不完整")
    return result


class GLB:
    def __init__(self):
        self.binary = bytearray()
        self.views, self.accessors, self.nodes, self.meshes, self.materials = [], [], [], [], []
        self.ids = {}

    def view(self, data, **attrs):
        check(len(self.binary) + len(data) <= LIMIT, "转换结果超过 128 MiB")
        self.views.append(dict(buffer=0, byteLength=len(data), byteOffset=len(self.binary), **attrs))
        self.binary.extend(data)
        return len(self.views) - 1

    def accessor(self, view, component, kind, count, offset=0, **attrs):
        self.accessors.append(dict(bufferView=view, componentType=component, type=kind,
                                   count=count, byteOffset=offset, **attrs))
        return len(self.accessors) - 1

    def mesh(self, name, matrix, groups):
        items = []
        for (material, label), prim in groups.items():
            if material not in self.ids:
                self.ids[material] = len(self.materials)
                self.materials.append(dict(name=label, doubleSided=True))
            v = self.view(prim.vertices, byteStride=32, target=34962)
            n = len(prim.vertices) // 32
            fields = dict(POSITION=self.accessor(v, 5126, "VEC3", n, min=prim.low, max=prim.high),
                          NORMAL=self.accessor(v, 5126, "VEC3", n, 12),
                          TEXCOORD_0=self.accessor(v, 5126, "VEC2", n, 24))
            idx = self.accessor(self.view(prim.indices, target=34963), 5125, "SCALAR", len(prim.indices) // 4)
            items.append(dict(material=self.ids[material], indices=idx, attributes=fields))
        self.nodes.append(dict(name=name, mesh=len(self.meshes), matrix=[matrix[i % 4 * 4 + i // 4] for i in range(16)]))
        self.meshes.append(dict(name=name, primitives=items))

    def write(self, destination):
        check(self.nodes, "没有可绘制网格")
        gltf = dict(asset=dict(version="2.0"), scene=0, scenes=[dict(nodes=list(range(len(self.nodes))))],
                    nodes=self.nodes, meshes=self.meshes, materials=self.materials,
                    accessors=self.accessors, bufferViews=self.views, buffers=[dict(byteLength=len(self.binary))])
        text = json.dumps(gltf, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")
        text += b" " * (-len(text) % 4)
        length = 28 + len(text) + len(self.binary)
        check(length <= LIMIT, "转换结果超过 128 MiB")
        with Path(destination).open("xb") as output:
            output.write(struct.pack("<4sIII4s", b"glTF", 2, length, len(text), b"JSON"))
            output.write(text)
            output.write(struct.pack("<I4s", len(self.binary), b"BIN\0"))
            output.write(self.binary)


def build(root):
    objects = root.first("Objects")
    connections = root.first("Connections")
    check(objects and connections and not objects.first("Deformer"), "需要静态模型及其材质连接")
    ids = [node.args[0] for name in ("Geometry", "Model", "Material") for node in objects.children[name]]
    check(all(type(i) is int and i != 0 for i in ids) and len(ids) == len(set(ids)), "物体标识无效或重复")
    models = {m.args[0]: m for m in objects.children["Model"]}
    geometry = {g.args[0]: g for g in objects.children["Geometry"] if g.args[2] == "Mesh"}
    labels = {m.args[0]: m.args[1].split("\0", 1)[0] for m in objects.children["Material"]}
    meshes, parents, slots = {}, {}, defaultdict(list)
    for link in connections.children["C"]:
        if link.args[0] != "OO":
            continue
        child, owner = link.args[1:3]
        if owner not in models:
            continue
        if child in models:
            check(child not in parents, "模型有多个父节点")
            parents[child] = owner
        elif child in geometry:
            check(owner not in meshes, "一个节点绑定了多个网格")
            meshes[owner] = geometry[child]
        elif child in labels:
            # FBX material connections use object IDs. Labels need not be unique.
            slots[owner].append((child, labels[child]))
    check(set(geometry.values()) == set(meshes.values()), "有网格未绑定到模型节点")
    settings = root.first("GlobalSettings")
    basis = axes(settings.properties() if settings else {})
    glb = GLB()
    # Put root meshes first, then meshes nested inside collection nodes.
    for key in sorted(meshes, key=parents.__contains__):
        chain = [key]
        while chain[-1] in parents:
            parent = parents[chain[-1]]
            check(parent not in chain and len(chain) < 64, "模型层级无效")
            chain.append(parent)
        matrix = basis
        for item in reversed(chain):
            matrix = mul(matrix, transform(models[item].properties()))
        model = models[key]
        matrix = mul(matrix, transform(model.properties(), geometric=True))
        name = model.args[1].split("\0", 1)[0] or f"Mesh {key}"
        glb.mesh(name, matrix, primitives(meshes[key], slots[key], LIMIT - len(glb.binary)))
    return glb


def convert(source, destination):
    source = Path(source)
    check(27 <= source.stat().st_size <= LIMIT, "输入为空或超过 128 MiB")
    try:
        tree = Node()
        Reader(source.read_bytes()).read(tree)
        build(tree).write(destination)
    except (IndexError, KeyError, TypeError, OverflowError, struct.error, zlib.error) as error:
        raise ValueError("Painter.fbx 数据损坏或引用无效") from error
