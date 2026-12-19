"""Explicit, per-package setup. No downloads when opening a project or running an export."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import venv

parser = argparse.ArgumentParser()
parser.add_argument("package", type=Path, help="cad-bridge.arcplugin")
parser.add_argument("--wheels", type=Path, help="offline directory with OCP and proxy wheels")
args = parser.parse_args()
package = json.loads(args.package.read_bytes())
digest = hashlib.sha256(package["payload"].encode("utf-8")).hexdigest()
payload = json.loads(package["payload"])
if digest != package["digest"] or payload["manifest"]["id"] != "cad-bridge":
    sys.exit("Invalid CAD Bridge package")
if sys.version_info[:2] not in ((3, 11), (3, 12), (3, 13)):
    sys.exit("Use Python 3.11–3.13")
root = Path.home()/".arachne"/"aep-python"/digest
print("CAD Bridge runtime", root, flush=True)
if root.is_symlink():
    sys.exit("Refusing a symlinked runtime directory")
venv.create(root, with_pip=True, symlinks=False)
python = root/("Scripts/python.exe" if os.name == "nt" else "bin/python")
options = ["--no-index", "--find-links", str(args.wheels.resolve())] if args.wheels else []
subprocess.run([str(python), "-I", "-m", "pip", "install", "--only-binary=:all:",
                *options, "cadquery-ocp-novtk==7.9.3.1.1", "cadquery-ocp-proxy==7.9.3.1.1"], check=True)
subprocess.run([str(python), "-I", "-c", "from OCP import STEPCAFControl, IGESControl"], check=True)
print("Runtime ready. Install the matching .arcplugin and review its permissions in Arachne.")
