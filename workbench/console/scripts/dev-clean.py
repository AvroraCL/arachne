"""Developer-only Cargo cache maintenance. No configurable deletion roots."""
import argparse
import contextlib
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
TARGET = ROOT / 'native-paint' / 'target'
DEBUG = TARGET / 'debug'
LOG = TARGET / 'dev-clean.jsonl'
GIB = 1024 ** 3
DAY = 86400
HIGH, LOW, WARN = 30 * GIB, 15 * GIB, 50 * GIB
LOCKS = ('.cargo-lock', '.cargo-artifact-lock', '.cargo-build-lock')
OBJECT = re.compile(r'[a-zA-Z0-9_]+(?:-[a-f0-9]{16})?\.[a-z0-9]+\.[a-z0-9]+\.rcgu\.o')
CRATE = re.compile(r'[a-zA-Z0-9_]+-[a-z0-9]{10,16}')
SESSION = re.compile(r's-[a-z0-9]+-[a-z0-9]+-(?!working$)[a-z0-9]{16,}')
CACHE_FILE = re.compile(r'[0-9a-z]{16,}\.o|(?:query-cache|dep-graph|work-products)\.bin|metadata\.rmeta')
DIR_FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW


def stamp(s):
    return s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns


def validate():
    if TARGET.resolve() != TARGET or not DEBUG.is_dir():
        return False
    for path in (TARGET, DEBUG, DEBUG / 'deps', DEBUG / 'incremental'):
        s = path.lstat()
        if not stat.S_ISDIR(s.st_mode) or s.st_uid != os.getuid() or s.st_dev != TARGET.stat().st_dev:
            return False
    tag = TARGET / 'CACHEDIR.TAG'
    if not stat.S_ISREG(tag.lstat().st_mode) or tag.stat().st_size > 4096 or not tag.read_bytes().startswith(
            b'Signature: 8a477f597d28d172789f06886806bc55'):
        return False
    for key in ('ARACHNE_DATA_DIR', 'ARACHNE_USER_DATA_DIR'):
        if os.getenv(key):
            data = Path(os.environ[key]).resolve()
            if data == TARGET or TARGET in data.parents or data in TARGET.parents:
                return False
    return True


def scan(now):
    # Count physical blocks once and only credit space after the last link is gone.
    counts, sizes, candidates = {}, {}, []
    def account(s):
        key = (s.st_dev, s.st_ino)
        counts[key] = s.st_nlink
        sizes[key] = s.st_blocks * 512
        return key

    for e in os.scandir(DEBUG / 'deps'):
        s = e.stat(follow_symlinks=False)
        if not stat.S_ISREG(s.st_mode):
            continue
        key = account(s)
        if OBJECT.fullmatch(e.name) and s.st_uid == os.getuid() and s.st_mtime <= now - DAY:
            candidates.append((s.st_mtime, Path(e.path), stamp(s), [key]))

    for crate in (DEBUG / 'incremental').iterdir():
        if not CRATE.fullmatch(crate.name) or not stat.S_ISDIR(crate.lstat().st_mode):
            continue
        entries = inventory(crate)
        if entries:
            keys = [account(s) for name, s in entries.items() if stat.S_ISREG(s.st_mode)]
            newest = max(s.st_mtime for s in entries.values())
            if newest <= now - 3 * DAY:
                candidates.append((newest, crate, {p: stamp(s) for p, s in entries.items()}, keys))
    return sum(sizes.values()), counts, sizes, sorted(candidates)


def inventory(crate):
    # Only complete rustc sessions. Unknown entries, unfinished builds and links veto a crate.
    entries = {}
    for base, dirs, files, fd in os.fwalk(crate, follow_symlinks=False):
        parent = Path(base).relative_to(crate)
        s = os.fstat(fd)
        if s.st_uid != os.getuid() or s.st_dev != DEBUG.stat().st_dev:
            return
        entries[parent] = s
        if dirs and (parent.parts or any(not SESSION.fullmatch(d) or
                not stat.S_ISDIR(os.stat(d, dir_fd=fd, follow_symlinks=False).st_mode) for d in dirs)):
            return
        for name in files:
            s = os.stat(name, dir_fd=fd, follow_symlinks=False)
            if not stat.S_ISREG(s.st_mode) or s.st_uid != os.getuid():
                return
            if parent.parts:
                if not CACHE_FILE.fullmatch(name):
                    return
            elif not re.fullmatch(r's-[a-z0-9]+-[a-z0-9]+\.lock', name):
                return
            entries[parent / name] = s
    return entries


def plan(snapshot, automatic, free):
    total, counts, sizes, candidates = snapshot
    goal = LOW if automatic else 0
    if automatic and total < HIGH and free >= WARN:
        return [], 0
    chosen, reclaim = [], 0
    remaining = counts.copy()
    for _, path, identity, keys in candidates:
        if automatic and total - reclaim <= goal and free + reclaim >= WARN:
            break
        chosen.append((path, identity))
        for key in keys:
            remaining[key] -= 1
            if not remaining[key]:
                reclaim += sizes[key]
    return chosen, reclaim


def idle():
    # Check editor, test and standalone rustc handles in addition to Cargo's locks.
    result = subprocess.run(['/usr/sbin/lsof', '-nP', '-u', str(os.getuid()), '-Fpn'],
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=8)
    if result.returncode or not result.stdout:
        return False
    prefix = b'n' + os.fsencode(DEBUG)
    return not any(line == prefix or line.startswith(prefix + b'/') for line in result.stdout.splitlines())


@contextlib.contextmanager
def exclusive():
    with contextlib.ExitStack() as stack:
        for name in LOCKS:
            fd = os.open(DEBUG / name, os.O_RDWR | os.O_NOFOLLOW)
            stack.callback(os.close, fd)
            s = os.fstat(fd)
            if not stat.S_ISREG(s.st_mode) or s.st_uid != os.getuid() or s.st_nlink != 1:
                raise OSError('unexpected Cargo lock')
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def remove_crate(inc, path, identity):
    if not stat.S_ISDIR(os.stat(path.name, dir_fd=inc, follow_symlinks=False).st_mode):
        return False
    current = inventory(path)
    if not current or {p: stamp(s) for p, s in current.items()} != identity:
        return False
    # Open relative to pinned parents. Only unlink individually verified rustc files.
    with contextlib.ExitStack() as stack:
        fd = os.open(path.name, DIR_FLAGS, dir_fd=inc)
        stack.callback(os.close, fd)
        if stamp(os.fstat(fd)) != identity[Path('.')]:
            return False
        parents = {Path('.'): fd}
        for entry, s in current.items():
            if entry.parts and stat.S_ISDIR(s.st_mode):
                child = os.open(entry.name, DIR_FLAGS, dir_fd=fd)
                stack.callback(os.close, child)
                if stamp(os.fstat(child)) != identity[entry]:
                    return False
                parents[entry] = child
        for entry, s in current.items():
            if stat.S_ISREG(s.st_mode):
                parent = parents[entry.parent]
                if stamp(os.stat(entry.name, dir_fd=parent, follow_symlinks=False)) != identity[entry]:
                    raise OSError('cache entry changed')
                os.unlink(entry.name, dir_fd=parent)
        for folder in parents:
            if folder.parts:
                os.rmdir(folder.name, dir_fd=fd)
        os.rmdir(path.name, dir_fd=inc)
    return True


def remove(chosen, report):
    # Never hold Cargo locks over the initial scan. Yield between short batches.
    objects = [(p, ident) for p, ident in chosen if p.parent == DEBUG / 'deps']
    for index in range(0, len(objects), 512):
        with exclusive():
            if not validate():
                raise OSError('cache path changed')
            deps = os.open(DEBUG / 'deps', DIR_FLAGS)
            try:
                for path, identity in objects[index:index + 512]:
                    s = os.stat(path.name, dir_fd=deps, follow_symlinks=False)
                    if stat.S_ISREG(s.st_mode) and stamp(s) == identity:
                        os.unlink(path.name, dir_fd=deps)
                        report['objects'] += 1
            finally:
                os.close(deps)
    for path, identity in chosen:
        if path.parent != DEBUG / 'incremental':
            continue
        with exclusive():
            if not validate():
                raise OSError('cache path changed')
            inc = os.open(DEBUG / 'incremental', DIR_FLAGS)
            try:
                if remove_crate(inc, path, identity):
                    report['crates'] += 1
            finally:
                os.close(inc)


def history():
    if not LOG.exists() and not LOG.is_symlink():
        return []
    s = LOG.lstat()
    if not stat.S_ISREG(s.st_mode) or s.st_nlink != 1 or s.st_size > 128 * 1024:
        raise OSError('unexpected maintenance log')
    return LOG.read_text().splitlines()[-63:]


def run(mode):
    auto = mode == 'auto'
    if os.getenv('CARGO_TARGET_DIR') or not validate():
        print('跳过：无本地调试缓存或路径不受管理')
        return
    now = time.time()
    records = history()
    if auto and records and 0 <= now - json.loads(records[-1])['time'] < 21600:
        return
    free = shutil.disk_usage(TARGET).free
    if free < WARN:
        print('阿拉克涅开发盘剩余空间不足 50 GiB', file=sys.stderr)
    snapshot = scan(now)
    chosen, estimate = plan(snapshot, auto, free)
    report = dict(time=int(now), mode=mode, cacheBytes=snapshot[0], candidates=len(chosen),
                  reclaimableBytes=estimate, objects=0, crates=0)
    if mode == 'preview':
        print(json.dumps(report))
        return
    # No tracked artifacts, no open files. A failed check must leave the cache alone.
    if chosen:
        tracked = subprocess.check_output(['/usr/bin/git', '--no-optional-locks', 'ls-files',
                                          '--', 'native-paint/target/'], cwd=ROOT, timeout=5)
        if tracked or not idle():
            print('跳过：调试目录正在使用或包含受版本控制的文件')
            return
    before = shutil.disk_usage(TARGET).free
    try:
        remove(chosen, report)
    except OSError as e:
        report['stopped'] = str(e)[:170]
    report['freeDeltaBytes'] = shutil.disk_usage(TARGET).free - before
    line = json.dumps(report, ensure_ascii=False)
    print(line)
    if validate():
        with tempfile.NamedTemporaryFile(mode='w', dir=TARGET, delete=False) as tmp:
            tmp.write('\n'.join(records + [line]) + '\n')
        os.replace(tmp.name, LOG)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    args = parser.add_mutually_exclusive_group()
    args.add_argument('--auto', action='store_true')
    args.add_argument('--apply', action='store_true')
    options = parser.parse_args()
    if sys.platform != 'darwin' or (options.auto and os.getenv('ARACHNE_DEV_CLEAN') == '0'):
        sys.exit(0)
    try:
        run('auto' if options.auto else 'apply' if options.apply else 'preview')
    except (OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
        print('跳过开发缓存维护:', error, file=sys.stderr)
        sys.exit(0 if options.auto else 1)
