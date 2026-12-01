"""Capture a Blender scene for the native projection guide builder."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'console'))
from blender_mesh import capture_scene


if __name__ == '__main__':
    capture_scene(Path(sys.argv[sys.argv.index('--') + 1]).resolve(), guides=True)
