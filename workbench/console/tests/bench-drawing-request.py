"""Compare cold native drawing requests without changing the input or an open project.

From workbench/console, generate local fixtures with:
  ARACHNE_KEEP_TEST_DATA=1 node tests/m01-mask-8k.mjs

For a short pan or an eyedropper drag, pass maskWindow.json or maskPoint.json
with --pan 12. For a perspective layer with a linked mask, pass warpedMaskWindow.json
or warpedMaskPoint.json. Each trial starts a fresh worker and includes its first decode.
For placed-image previews, compare thumbnail.json, bounds.json or hue.json
with --preview. Use nativeDetail.json --preview for a default 1280px detail tile
or nativeDetailBlur.json --preview to include a large adjustment halo.
Pass a trusted request (paths in its assets must still exist):
  python3 tests/bench-drawing-request.py path/to/after.json --tool ./arachne-paint-tools
  python3 tests/bench-drawing-request.py path/to/after.json --tool ./arachne-paint-tools \
    --baseline /tmp/old/arachne-paint-tools --grid 2048 2048 1 1 --blur 80.5
  python3 tests/bench-drawing-request.py path/to/after.json --tool ./arachne-paint-tools \
    --native 4096 1024 1 1

Default: image-export. Use --preview for a captured image-preview request.
Use --channel r, g, b or a for a raw 8-bit grayscale PNG from a board.
--grid uses 4096 editing coordinates; --native uses the high-resolution board.
Results include startup, asset reads and output writes. Peak RSS is available
on macOS and Linux. A changed output digest fails the comparison.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import statistics
import subprocess
import sys
import tempfile
import time


def measure(tool, command, request):
    with tempfile.TemporaryFile() as source, tempfile.TemporaryFile() as result:
        source.write(request)
        source.seek(0)
        started = time.monotonic()
        with subprocess.Popen([tool, command], stdin=source, stdout=result) as child:
            peak = None
            if hasattr(os, 'wait4') and sys.platform in ('linux', 'darwin'):
                _, status, stats = os.wait4(child.pid, 0)
                child.returncode = os.waitstatus_to_exitcode(status)
                peak = round(stats.ru_maxrss / (1024 ** (2 if sys.platform == 'darwin' else 1)), 1)
            if child.wait():
                raise SystemExit('Drawing command failed')
        elapsed = (time.monotonic() - started) * 1000
        length = result.tell()
        if not length:
            raise SystemExit('Empty response (unsupported region or stack)')
        if command == 'image-preview-worker':
            result.seek(0)
            for i in range(request.count(b'\n')):
                header = result.read(12)
                if len(header) != 12 or int.from_bytes(header[:8], 'little') != i + 1:
                    raise SystemExit('Missing drawing reply')
                field = int.from_bytes(header[8:], 'little')
                if not field or field >> 30:
                    raise SystemExit('Invalid drawing reply')
                result.seek(field, 1)
            if result.tell() != length:
                raise SystemExit('Invalid drawing reply length')
        result.seek(0)
        digest = hashlib.sha256()
        for block in iter(lambda: result.read(1024 * 1024), b''):
            digest.update(block)
        return elapsed, peak, length, digest.hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('request', type=Path)
    parser.add_argument('--tool', required=True, type=Path)
    parser.add_argument('--baseline', type=Path)
    parser.add_argument('--repeat', type=int, default=3)
    parser.add_argument('--pan', type=int, help='number of windows moving 4 editing pixels right each step')
    parser.add_argument('--blur', type=float, help='add a Gaussian adjustment in editing pixels')
    action = parser.add_mutually_exclusive_group()
    action.add_argument('--preview', action='store_true')
    action.add_argument('--channel', choices=tuple('rgba'))
    action.add_argument('--native', type=int, nargs=4, metavar=('X', 'Y', 'W', 'H'))
    action.add_argument('--grid', type=int, nargs=4, metavar=('X', 'Y', 'W', 'H'))
    args = parser.parse_args()
    if args.repeat < 1:
        parser.error('repeat must be positive')
    payload = json.loads(args.request.read_bytes())
    if args.blur is not None:
        if not 0 < args.blur <= 256:
            parser.error('blur must be in (0, 256]')
        board = payload['paint']['imageDocuments'][payload['imageDocumentId']]
        board['layers'].append(dict(kind='adjustment', id='bench-blur', visible=True,
                                    maskEnabled=False, maskBase=1, opacity=1, blend='normal',
                                    adjustment=dict(type='gaussianBlur', radius=args.blur)))
    if args.channel:
        payload.pop('pngDepth', None)
        payload['imageChannel'] = 'rgba'.index(args.channel)
    if args.grid or args.native:
        for key in ('imageWindow', 'imageWindowOnly', 'imageNativeRegion', 'imageExactSample',
                    'imagePng', 'exportDocument', 'pngDepth'):
            payload.pop(key, None)
        payload['liveResolution'] = 256
        if args.grid:
            payload.update(imageWindow=args.grid, imageWindowOnly=True)
        else:
            payload.update(imageNativeRegion=args.native, imageExactSample=True)
    if args.pan is not None:
        window = payload.get('imageWindow', [])
        if (not 2 <= args.pan <= 128 or len(window) not in (3, 4) or not payload.get('imageWindowOnly')
                or window[0] + window[2] + 4 * (args.pan - 1) > 4096
                or args.pan * window[2] * window[-1] > 256 * 1024 ** 2):
            parser.error('pan requires 2 to 128 editing windows wholly on the canvas and at most 1 GiB total')
        command = 'image-preview-worker'
        lines = []
        for i in range(args.pan):
            step = dict(payload, imageWindow=[window[0] + i * 4, *window[1:]])
            config = dict(command='image-preview', tileCacheBytes=32 << 20, input=step)
            lines.append(json.dumps(dict(id=i + 1, config=config), separators=(',', ':')).encode() + b'\n')
        request = b''.join(lines)
    else:
        request = json.dumps(payload, separators=(',', ':')).encode()
        command = 'image-preview' if args.preview or args.grid or args.native else 'image-export'
    tools = {key: tool.resolve(strict=True) for key, tool in
             [('baseline', args.baseline), ('current', args.tool)] if tool}
    runs = {key: [] for key in tools}
    for n in range(args.repeat):
        for key in (reversed(tools) if n % 2 else tools):
            runs[key].append(measure(tools[key], command, request))
    report = {}
    for name, data in runs.items():
        times, peaks, lengths, digests = zip(*data)
        if len(set(digests)) > 1:
            raise SystemExit(f'Inconsistent output from {name}')
        report[name] = dict(medianMs=round(statistics.median(times), 2),
                            peakMiB=max(peaks) if peaks[0] is not None else None,
                            bytes=lengths[0], sha256=digests[0])
    print(json.dumps(report, indent=2))
    if len({data['sha256'] for data in report.values()}) > 1:
        raise SystemExit('Native outputs differ')


if __name__ == '__main__':
    main()
