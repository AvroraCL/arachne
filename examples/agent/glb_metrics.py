"""Bounded read-back of a delivered static GLB. No Blender, third-party modules or URI fetching."""
from collections import Counter, defaultdict
import hashlib
import json
import math
import struct

MAX_BYTES = 12 * 1024**2
MAX_VERTICES = 100_000
MAX_INDICES = 300_000


def _require(ok):
    if not ok:
        raise ValueError("unsupported GLB")


def _transform(p, node):
    if "matrix" in node:
        m = node["matrix"]
        _require(len(m) == 16 and not any(k in node for k in ("scale", "rotation", "translation")))
        _require(all(isinstance(x, (float, int)) for x in m))
        return tuple(sum(m[i+4*k]*v for k, v in enumerate((*p, 1))) for i in range(3))
    scale = node.get("scale", [1, 1, 1])
    offset = node.get("translation", [0, 0, 0])
    x, y, z, w = node.get("rotation", [0, 0, 0, 1])
    _require(len(scale) == len(offset) == 3)
    _require(all(isinstance(a, (float, int)) for a in (*scale, *offset, x, y, z, w)))
    _require(abs(x*x+y*y+z*z+w*w-1) < 1e-4)
    a, b, c = (float(u)*v for u, v in zip(p, scale))
    s, t, u = 2*(y*c-z*b), 2*(z*a-x*c), 2*(x*b-y*a)
    rotated = (a+w*s+y*u-z*t, b+w*t+z*s-x*u, c+w*u+x*t-y*s)
    return tuple(v+d for v, d in zip(rotated, offset))


def _repeats(points):
    """Largest strict rotational symmetry order for this ring, with a small numeric tolerance."""
    if len(points) < 2:
        return 1
    angles = sorted(math.atan2(z, x) for x, z in points)
    n = len(angles)
    for offset in range(1, n):
        if n % offset == 0 and all(abs((angles[i+offset]-angles[i])-math.tau*offset/n) < 2e-5
                                   for i in range(n-offset)):
            return n // offset
    return 1


def _analyze(raw):
    magic, version, length, block, kind = struct.unpack_from("<4sIII4s", raw)
    _require((magic, version, length, kind) == (b"glTF", 2, len(raw), b"JSON") and block <= 1024**2)
    doc = json.loads(raw[20:20+block])
    size, kind = struct.unpack_from("<I4s", raw, 20+block)
    start = 28+block
    _require(len(raw) == start+size and kind == b"BIN\0" and doc["asset"]["version"] == "2.0")
    _require(len(doc["buffers"]) == 1 and "uri" not in doc["buffers"][0] and not doc.get("animations"))
    valid_bytes = doc["buffers"][0]["byteLength"]
    _require(0 <= size-valid_bytes < 4 and not doc.get("extensionsRequired"))

    def at(entries, index):
        _require(type(index) is int and 0 <= index < len(entries))
        return entries[index]

    def reader(index, vector, remaining):
        item = at(doc["accessors"], index)
        _require("sparse" not in item and not item.get("normalized"))
        view = at(doc["bufferViews"], item["bufferView"])
        _require(view["buffer"] == 0 and "extensions" not in view)
        if vector:
            _require(item["componentType"] == 5126 and item["type"] == "VEC3")
            layout = struct.Struct("<3f")
        else:
            _require(item["type"] == "SCALAR")
            layout = struct.Struct({5121: "<B", 5123: "<H", 5125: "<I"}[item["componentType"]])
        count = item["count"]
        stride = view.get("byteStride", layout.size)
        offset, inner = view.get("byteOffset", 0), item.get("byteOffset", 0)
        _require(all(type(v) is int and v >= 0 for v in (count, stride, offset, inner, view["byteLength"])))
        _require(0 < count <= remaining and layout.size <= stride <= 252)
        _require(inner+(count-1)*stride+layout.size <= view["byteLength"] <= valid_bytes-offset)
        return [layout.unpack_from(raw, start+offset+inner+i*stride) for i in range(count)]

    scene = at(doc["scenes"], doc.get("scene", 0))
    queue = [(root, ()) for root in scene.get("nodes", [])]
    seen, positions, edges = set(), set(), Counter()
    meshes = vertices = indices = degenerate = operations = duplicate = 0
    faces, bias = set(), Counter()
    while queue:
        index, parents = queue.pop()
        _require(index not in seen and len(seen) < 1024 and len(parents) < 32)
        seen.add(index)
        node = at(doc["nodes"], index)
        _require("skin" not in node and "weights" not in node and "EXT_mesh_gpu_instancing" not in node.get("extensions", {}))
        chain = (node, *parents)
        queue.extend((child, chain) for child in node.get("children", []))
        if "mesh" not in node:
            continue
        meshes += 1
        for prim in at(doc["meshes"], node["mesh"])["primitives"]:
            _require(prim.get("mode", 4) == 4 and not prim.get("targets"))
            pts = reader(prim["attributes"]["POSITION"], True, MAX_VERTICES-vertices)
            vertices += len(pts)
            operations += len(pts)*len(chain)
            _require(operations <= MAX_VERTICES*4)
            for part in chain:
                pts = [_transform(p, part) for p in pts]
            _require(all(math.isfinite(v) and abs(v) < 1e12 for p in pts for v in p))
            pts = [tuple(round(v, 6) or 0.0 for v in p) for p in pts]
            ids = ([a[0] for a in reader(prim["indices"], False, MAX_INDICES-indices)]
                   if "indices" in prim else list(range(len(pts))))
            indices += len(ids)
            _require(len(ids) % 3 == 0 and indices <= MAX_INDICES)
            for i in range(0, len(ids), 3):
                a, b, c = (pts[k] for k in ids[i:i+3])
                ab = [y-x for x, y in zip(a, b)]
                ac = [y-x for x, y in zip(a, c)]
                cross = [ab[i]*ac[(i+1) % 3]-ab[(i+1) % 3]*ac[i] for i in range(3)]
                if math.hypot(*cross) <= 1e-12:
                    degenerate += 1
                face = (meshes, *sorted((a, b, c)))
                if face in faces:
                    duplicate += 1
                faces.add(face)
                positions.update((a, b, c))
                for v, w in ((a, b), (b, c), (c, a)):
                    pair = (meshes, v, w) if v < w else (meshes, w, v)
                    edges[pair] += 1
                    bias[pair] += 1 if v < w else -1
    _require(positions)
    axes = list(zip(*positions))
    result = dict(read_back=True, meshes=meshes, triangles=indices//3, positions=len(positions),
                  min_xyz=list(map(min, axes)), max_xyz=list(map(max, axes)),
                  size_xyz=[round(max(a)-min(a), 6) for a in axes], degenerate_triangles=degenerate,
                  duplicate_triangles=duplicate, winding_conflicts=sum(edges[p] == 2 and b != 0 for p, b in bias.items()),
                  boundary_edges=sum(n == 1 for n in edges.values()), nonmanifold_edges=sum(n != 2 for n in edges.values()))
    if result["boundary_edges"]:
        radii = sorted({round(math.hypot(v[0], v[2]), 5) for (_, a, b), n in edges.items() if n == 1 for v in (a, b)})
        if len(radii) <= 8:
            result["boundary_radii_xz"] = radii
    rings = defaultdict(set)
    for x, y, z in positions:
        rings[round(y, 5), round(math.hypot(x, z), 5)].add((x, z))
        if len(rings) > 16:
            break
    else:
        result["rings_y"] = [[y, r, len(p), _repeats(p)] for (y, r), p in sorted(rings.items())]
        result["ring_fields"] = ["y", "radius_xz", "points", "rotational_order"]
    return result


def inspect_glb(path, sha256):
    """File integrity and supported geometry are independent parts of the receipt."""
    if path.is_symlink() or not path.is_file() or path.resolve() != path:
        raise ValueError("无效的 GLB 路径")
    with path.open("rb") as f:
        payload = f.read(MAX_BYTES+1)
    if len(payload) > MAX_BYTES:
        return {"read_back": False, "reason": "size_limit"}
    if hashlib.sha256(payload).hexdigest() != sha256:
        raise ValueError("回读时 SHA-256 已变化")
    try:
        return _analyze(payload)
    except (ValueError, LookupError, AttributeError, TypeError, OverflowError, RecursionError, struct.error):
        return {"read_back": False, "reason": "invalid_or_unsupported_static_glb"}
