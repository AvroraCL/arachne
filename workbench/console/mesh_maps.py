"""Bake high-poly normals in the registered low mesh's original UVs."""
import json
import sys
from pathlib import Path

from native_worker_lock import watch_parent
from normal_projection import normal_map
from paint_worker import geometry


if __name__ == '__main__':
    folder = Path(sys.argv[1])
    config = json.loads((folder/'input.json').read_bytes())
    watch_parent(config['ownerPid'])
    try:
        source = config['source']
        surface, *_ = geometry(source['cacheRun'], source['bundle'], source['material'],
                               'mesh-bake', 4096//config['resolution'], surface_only=True)
        report = normal_map(surface,source,config['highModel'],config['front'],config['rear'],folder/'normal.png',config['steps'])
        (folder/'coverage.json').write_text(json.dumps(report),encoding='utf-8')
    except ValueError as error:
        sys.exit(str(error))
