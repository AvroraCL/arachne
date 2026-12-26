"""All mutations, even when a test fails, stay in a throwaway checkout."""
import fcntl
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
import unittest
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().parents[1] / 'scripts' / 'dev-clean.py'
OBJECT = 'arachne_paint-0123456789abcdef.xzw98y.16djx.rcgu.o'
SESSION = 's-hp860oj00m-1vig9sq-7c24n16jxexcrkv0v2mt1dryk'


def write(path, age=0):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b'x' * 16384)
    os.utime(path, (time.time() - age * 86400,) * 2)
    return path


class DevCache(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        scripts = self.root / 'scripts'
        scripts.mkdir()
        script = Path(shutil.copy(SCRIPT, scripts))
        spec = importlib.util.spec_from_file_location('dev_clean', script)
        self.c = c = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(c)
        self.assertEqual(c.ROOT, self.root)
        env = patch.dict(os.environ, {'PATH': '/usr/bin:/bin', 'HOME': str(self.root)}, clear=True)
        env.start()
        self.addCleanup(env.stop)
        self.deps = c.DEBUG / 'deps'
        self.inc = c.DEBUG / 'incremental'
        self.inc.mkdir(parents=True)
        self.deps.mkdir()
        for lock in c.LOCKS:
            (c.DEBUG / lock).touch()
        (c.TARGET / 'CACHEDIR.TAG').write_text('Signature: 8a477f597d28d172789f06886806bc55')
        self.old = write(self.deps / OBJECT, 2)
        subprocess.run(['/usr/bin/git', 'init', '-q', str(self.root)], check=True)

    def crate(self, name='sample', age=5):
        folder = self.inc / (name + '-1is2ual4re3a1')
        write(folder / SESSION / 'query-cache.bin', age)
        write(folder / 's-hp860oj00m-1vig9sq.lock', age)
        for d in (folder / SESSION, folder):
            os.utime(d, (time.time() - age * 86400,) * 2)
        return folder

    def test_preview_and_apply(self):
        old = self.crate()
        recent = self.crate('recent', 1)
        project = write(self.root / 'data/projects/id/project.json', 7)
        release = write(self.c.TARGET / 'release' / OBJECT, 5)
        other = write(self.deps / 'important.o', 8)
        fresh = write(self.deps / 'arachne.new.x.rcgu.o')
        unsafe = self.crate('unknown')
        note = write(unsafe / SESSION / 'project.json', 7)
        active = self.crate('active')
        (active / SESSION).rename(active / 's-hp860oj00m-1vig9sq-working')
        for d in (unsafe / SESSION, active):
            os.utime(d, (time.time() - 5 * 86400,) * 2)
        self.c.run('preview')
        self.assertTrue(self.old.exists() and old.exists())
        self.assertFalse(self.c.LOG.exists())
        # Unit tests don't need unsandboxed visibility into host processes.
        with patch.object(self.c, 'idle', return_value=True):
            self.c.run('apply')
        self.assertFalse(self.old.exists() or old.exists())
        for p in (recent, active, project, release, note, other, fresh):
            self.assertTrue(p.exists(), str(p))
        report = json.loads(self.c.LOG.read_text())
        self.assertEqual((report['objects'], report['crates']), (1, 1))

    def test_pressure_and_hardlinks(self):
        os.link(self.old, self.deps / 'another.x.y.rcgu.o')
        snapshot = self.c.scan(time.time())
        self.assertEqual(snapshot[0], self.old.stat().st_blocks * 512)
        self.assertEqual(self.c.plan(snapshot, True, self.c.WARN), ([], 0))
        with patch.object(self.c, 'HIGH', 1), patch.object(self.c, 'LOW', 0):
            self.assertEqual(self.c.plan(snapshot, True, self.c.WARN)[1], snapshot[0])
        self.assertEqual(self.c.plan(snapshot, True, 0)[1], snapshot[0])
        os.link(self.old, self.root / 'keep')
        self.assertEqual(self.c.plan(self.c.scan(time.time()), False, 0)[1], 0)

    def test_parallel_and_redirect(self):
        with patch.object(self.c, 'idle', return_value=False):
            self.c.run('apply')
        self.assertTrue(self.old.exists())
        with (self.c.DEBUG / '.cargo-build-lock').open('r+b') as busy:
            fcntl.flock(busy, fcntl.LOCK_EX)
            with patch.object(self.c, 'idle', return_value=True):
                self.c.run('apply')
            self.assertTrue(self.old.exists())
        with patch.dict(os.environ, {'ARACHNE_DATA_DIR': str(self.deps)}):
            self.assertFalse(self.c.validate())
        keep = self.root / 'keep'
        self.deps.rename(keep)
        self.deps.symlink_to(keep)
        self.assertFalse(self.c.validate())
        self.assertTrue((keep / OBJECT).exists())

    def test_replaced_after_scan(self):
        folder = self.crate()
        chosen, _ = self.c.plan(self.c.scan(time.time()), False, 0)
        self.old.rename(self.root / 'keep')
        write(self.old, 9)
        (folder / SESSION).rename(self.root / 'external')
        (folder / SESSION).symlink_to(self.root / 'external')
        self.c.remove(chosen, dict(objects=0, crates=0))
        self.assertTrue(self.old.exists())
        self.assertTrue((self.root / 'external/query-cache.bin').exists())

    def test_auto_and_cooldown(self):
        with patch.object(self.c, 'HIGH', 1), patch.object(self.c, 'LOW', 0), patch.object(self.c, 'idle', return_value=True):
            self.c.run('auto')
            self.assertFalse(self.old.exists())
            write(self.old, 2)
            self.c.run('auto')
            self.assertTrue(self.old.exists())

    def test_git_protection(self):
        subprocess.run(['/usr/bin/git', 'add', '-f', str(self.old)], cwd=self.root, check=True)
        with patch.object(self.c, 'idle', return_value=True):
            self.c.run('apply')
        self.assertTrue(self.old.exists())


if __name__ == '__main__':
    unittest.main()
