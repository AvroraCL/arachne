"""Load the adjacent Rust library for the reference tests."""
import os
import sys
import ctypes as ct
from functools import lru_cache
from pathlib import Path


def native_paint_file():
    name = {'darwin':'libarachne_paint.dylib', 'win32':'arachne_paint.dll'}.get(sys.platform, 'libarachne_paint.so')
    configured = os.environ.get('ARACHNE_PAINT_KERNEL')
    file = Path(configured).resolve() if configured else Path(__file__).parents[2] / name
    return file if configured or file.is_file() else None


@lru_cache(maxsize=1)
def native_paint_library():
    file = native_paint_file()
    return ct.CDLL(str(file)) if file is not None else None
