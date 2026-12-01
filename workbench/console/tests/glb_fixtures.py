"""Small helpers for authoring and inspecting GLB test fixtures."""
import io
import json

from tests.python_reference.glb_io import glb_binary, glb_parts


def read_glb(data):
    scene,binary,_ = glb_parts(data)
    return scene,bytearray(binary)


def append_texture(scene, binary, png, name):
    binary.extend(b'\0' * (-len(binary) % 4))
    offset = len(binary)
    binary.extend(png)
    binary.extend(b'\0' * (-len(binary) % 4))
    views = scene['bufferViews']
    views.append({'buffer': 0, 'byteOffset': offset, 'byteLength': len(png)})
    images = scene.setdefault('images', [])
    images.append({'name': name, 'bufferView': len(views) - 1, 'mimeType': 'image/png'})
    textures = scene.setdefault('textures', [])
    textures.append({'source': len(images) - 1})
    return {'index': len(textures) - 1}


def png_bytes(image):
    output = io.BytesIO()
    image.save(output, format='PNG')
    return output.getvalue()


def write_glb(file, scene, binary):
    scene['buffers'][0]['byteLength'] = len(binary)
    metadata = json.dumps(scene, ensure_ascii=False, separators=(',', ':')).encode()
    glb_binary()[1](file,metadata,binary)
