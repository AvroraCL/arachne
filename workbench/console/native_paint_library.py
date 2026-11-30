"""Load the adjacent Rust library from Blender or the reference tests."""
import os
import sys
from ctypes import CDLL
from functools import lru_cache
from pathlib import Path


@lru_cache(maxsize=1)
def native_paint_library():
    name = {'darwin':'libarachne_paint.dylib', 'win32':'arachne_paint.dll'}.get(sys.platform, 'libarachne_paint.so')
    configured = os.environ.get('ARACHNE_PAINT_KERNEL')
    file = Path(configured).resolve() if configured else Path(__file__).with_name(name)
    if not configured and not file.is_file():
        return None
    return CDLL(str(file))
