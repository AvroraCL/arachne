from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import gc
import os
import sys

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from tests.python_reference.material_graph import MaterialImages, PreviewImages
from tests.paint_mask_generators_reference import preview_generator, surface_noise


with TemporaryDirectory(prefix='arachne-preview-cache-') as temp:
    first = Path(temp) / '材质 1.png'
    second = Path(temp) / '材质 2.png'
    Image.new('RGBA', (4, 4), (12, 25, 51, 128)).save(first)
    Image.new('RGBA', (4, 4), (71, 92, 18, 192)).save(second)
    cache = PreviewImages(budget=64)
    with MaterialImages({'image': first}, preview=cache) as material:
        image = material.load('image')
    with MaterialImages({'image': first}, preview=cache) as material:
        assert np.shares_memory(material.load('image'), image)
    assert not image.flags.writeable
    assert tuple(image[0, 0]) == (12, 25, 51, 128)
    cache.load(second)
    assert cache.stats() == (64, 1)
    assert not np.shares_memory(cache.load(first), image)
    replacement = first.with_name('替换.png')
    Image.new('RGBA', (4, 4), (31, 17, 125, 64)).save(replacement)
    when = first.stat()
    os.utime(replacement, ns=(when.st_atime_ns, when.st_mtime_ns))
    replacement.replace(first)
    assert tuple(cache.load(first)[0, 0]) == (31, 17, 125, 64)
    reduced = cache.load(first, max_edge=2)
    with Image.open(first) as source:
        source = source.convert('RGBA')
        source.thumbnail((2, 2), Image.Resampling.BILINEAR)
        np.testing.assert_array_equal(reduced, np.asarray(source))
    assert cache.stats()[0] <= cache.budget
    retained = reduced[:, :, :3]
    del reduced, cache
    gc.collect()
    np.testing.assert_array_equal(retained, np.asarray(source)[:, :, :3])

    third = Path(temp) / 'third.png'
    Image.new('RGBA', (4, 4), (32, 64, 96, 128)).save(third)
    cache = PreviewImages(budget=1024, max_entries=2)
    a,b = cache.load(first),cache.load(second)
    assert np.shares_memory(cache.load(first),a)
    cache.load(third)
    assert cache.stats() == (128,2)
    assert np.shares_memory(cache.load(first),a)
    assert not np.shares_memory(cache.load(second),b)

    raster = np.random.default_rng(507).integers(0, 256, (131, 97, 4), dtype=np.uint8)
    raster[::13, ::7, 3] = 0
    Image.fromarray(raster).save(first)
    cache = PreviewImages()
    for mode in ('L', 'RGB', 'RGBA'):
        for side in (None, 73, 22):
            expected = Image.fromarray(raster).convert(mode)
            if side is not None:
                expected.thumbnail((side, side), Image.Resampling.BILINEAR)
            np.testing.assert_array_equal(cache.load(first, mode, max_edge=side), np.asarray(expected))

xyz = np.random.default_rng(123).random((65536, 3), dtype=np.float32)
allowed = np.ones(len(xyz), dtype=bool)
allowed[::7] = False
surface = SimpleNamespace(xyz=xyz, allowed=allowed, high=xyz.max(axis=0), low=xyz.min(axis=0))
eligible = np.flatnonzero(allowed)
effect = dict(kind='surfaceNoise', scale=12, seed=9, threshold=.48, softness=.35, opacity=.7, blend='subtract')
np.testing.assert_array_equal(preview_generator(surface, eligible[:12000], effect),
                              surface_noise(surface, eligible[:12000], effect))
np.testing.assert_array_equal(preview_generator(surface, eligible[-150:], {**effect, 'opacity': .3, 'blend': 'max'}),
                              surface_noise(surface, eligible[-150:], effect))
assert len(surface.preview_generators) == 1, 'Opacity and blend must reuse the underlying generator'
next_effect = {**effect, 'seed': 34}
np.testing.assert_array_equal(preview_generator(surface, eligible[:12000], next_effect),
                              surface_noise(surface, eligible[:12000], next_effect))
assert len(surface.preview_generators) == 2, 'A changed generator parameter requires a new map'
print('PASS bounded preview caches, replaced asset invalidation and exact procedural samples')
