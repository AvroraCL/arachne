"""Bounded-memory source checks shared by the native render and blend export."""
from hashlib import sha256
from blender_uv import uv_chunks


def sha256_file(file):
    digest = sha256()
    buffer = bytearray(1024 * 1024)
    view = memoryview(buffer)
    with open(file, 'rb') as source:
        while size := source.readinto(buffer):
            digest.update(view[:size])
    return digest.hexdigest()


def uv_fingerprint(scene):
    digest = sha256()
    for chunk in uv_chunks(item for item in scene.objects if item.type == 'MESH'):
        digest.update(chunk)
    return digest.hexdigest()
