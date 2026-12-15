#!/usr/bin/env python3
"""Small AEP renderer. Static triangle meshes, flat lighting, no dependencies."""
import json
import math
import struct
import sys
import zlib
from pathlib import Path


def sub(a, b):
    return tuple(x - y for x, y in zip(a, b))


def dot(a, b):
    return sum(x * y for x, y in zip(a, b))


def unit(v):
    length = math.sqrt(dot(v, v)) or 1
    return tuple(x / length for x in v)


def cross(a, b):
    x, y, z = a
    u, v, w = b
    return y*w-z*v, z*u-x*w, x*v-y*u


def transform(node, p):
    if "matrix" in node:
        m = node["matrix"]
        return tuple(dot(m[i::4], (*p, 1)) for i in range(3))
    p = tuple(a*b for a, b in zip(p, node.get("scale", (1, 1, 1))))
    q = node.get("rotation", (0, 0, 0, 1))
    r = cross(q[:3], p)
    return tuple(x + 2*(q[3]*a+b) + t for x, a, b, t in
                 zip(p, r, cross(q[:3], r), node.get("translation", (0, 0, 0))))


def geometry(file, visibility):
    with open(file, "rb") as src:
        header = src.read(20)
        size, = struct.unpack_from("<I", header, 12)
        gltf = json.loads(src.read(size))
        src.read(8)
        data = src.read()

    def decode(index):
        acc = gltf["accessors"][index]
        view = gltf["bufferViews"][acc["bufferView"]]
        fmt = struct.Struct("<" + {5126:"fff", 5121:"B", 5123:"H", 5125:"I"}[acc["componentType"]])
        start = view.get("byteOffset", 0) + acc.get("byteOffset", 0)
        stride = view.get("byteStride", fmt.size)
        for i in range(acc["count"]):
            yield fmt.unpack_from(data, start + i*stride)

    def walk(i, parents):
        node = gltf["nodes"][i]
        if visibility.get(node.get("name")) is False:
            return
        chain = [node, *parents]
        for child in node.get("children", []):
            yield from walk(child, chain)
        if "mesh" not in node:
            return
        for prim in gltf["meshes"][node["mesh"]]["primitives"]:
            if prim.get("mode", 4) != 4:
                continue
            vertices = []
            for p in decode(prim["attributes"]["POSITION"]):
                for n in chain:
                    p = transform(n, p)
                vertices.append(p)
            ids = ([i for i, in decode(prim["indices"])] if "indices" in prim
                   else list(range(len(vertices))))
            for a, b, c in zip(*[iter(ids)]*3):
                yield vertices[a], vertices[b], vertices[c]

    for root in gltf["scenes"][gltf.get("scene", 0)]["nodes"]:
        yield from walk(root, [])


def render(params):
    w, h = params["width"], params["height"]
    triangles = list(geometry(params["scene"], params["visibility"]))
    if not triangles:
        raise ValueError("No visible triangles")
    cam = params["camera"]
    if not cam:
        bounds = [(min(axis), max(axis)) for axis in zip(*(p for t in triangles for p in t))]
        target = tuple((a+b)/2 for a, b in bounds)
        radius = math.sqrt(sum((a-b)**2 for a, b in bounds))/2
        eye = [x+v*radius*3.1*max(1, h/w) for x, v in zip(target, unit((1, .55, 1.2)))]
        cam = dict(eye=eye, target=target, up=(0, 1, 0), fov=40)
    forward = unit(sub(cam["target"], cam["eye"]))
    right = unit(cross(forward, cam["up"]))
    up = cross(right, forward)
    ortho = cam.get("projection") == "orthographic"
    scale = h/cam["orthoHeight"] if ortho else h/(2*math.tan(math.radians(cam["fov"])/2))

    def project(p):
        d = sub(p, cam["eye"])
        z = dot(forward, d)
        k = scale if ortho else scale/max(z, 1e-6)
        return w/2+k*dot(right, d), h/2-k*dot(up, d), z if ortho else -1/max(z, 1e-6)

    pixels = bytearray(bytes((34, 41, 52))*(w*h))
    depth = [math.inf]*(w*h)
    light = unit((-.4, 1, .6))
    for a, b, c in triangles:
        if any(dot(forward, sub(p, cam["eye"])) <= 0 for p in (a, b, c)):
            continue
        x, y, z = project(a)
        u, v, s = sub(project(b), (x, y, z))
        m, n, t = sub(project(c), (x, y, z))
        area = u*n-v*m
        if abs(area) < 1e-8:
            continue
        normal = unit(cross(sub(b, a), sub(c, a)))
        lum = int(104 + 130*max(0, dot(normal, light)) + 18*normal[1])
        color = bytes((lum-10, lum, min(255, lum+9)))
        for j in range(max(0, int(y+min(0, v, n))), min(h, 1+int(y+max(0, v, n)))):
            dy = j+.5-y
            for i in range(max(0, int(x+min(0, u, m))), min(w, 1+int(x+max(0, u, m)))):
                dx = i+.5-x
                f, g = (dx*n-dy*m)/area, (dy*u-dx*v)/area
                if min(f, g, 1-f-g) < 0:
                    continue
                idx = j*w+i
                d = z+s*f+t*g
                if d < depth[idx]:
                    depth[idx] = d
                    pixels[3*idx:3*idx+3] = color

    def chunk(tag, data):
        return struct.pack(">I", len(data))+tag+data+struct.pack(">I", zlib.crc32(tag+data))

    rows = b"".join(b"\0"+pixels[i:i+3*w] for i in range(0, len(pixels), 3*w))
    Path(params["output"]).write_bytes(b"\x89PNG\r\n\x1a\n" +
        chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) +
        chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b""))


request = json.load(sys.stdin)
reply = dict(jsonrpc="2.0", id=request["id"])
try:
    render(request["params"])
    reply["result"] = {"rendered": True}
except Exception as exc:
    reply["error"] = {"code": -32000, "message": str(exc)}
print(json.dumps(reply))
