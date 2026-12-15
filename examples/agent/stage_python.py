"""Build resources/runtime/python from a verified Windows x64 CPython ZIP and local wheels.

Build-time only. Supply the official archive below and a Python 3.12 x64 environment
with examples/camo-translator/requirements.txt installed. No network or pip at runtime.
"""

import argparse
import base64
import hashlib
from importlib import metadata
import io
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
import zipfile


URL = "https://www.python.org/ftp/python/3.12.10/python-3.12.10-embed-amd64.zip"
# SHA-256 published at URL + ".spdx.json" and in URL + ".sigstore".
SHA256 = "4acbed6dd1c744b0376e3b1cf57ce906f9dc9e95e68824584c8099a63025a3c3"
SITE = Path(__file__).resolve().parents[1] / "camo-translator/.venv/Lib/site-packages"
CORE = """
    python.exe python3.dll python312.dll python312.zip LICENSE.txt
    vcruntime140.dll vcruntime140_1.dll libcrypto-3.dll libffi-8.dll libssl-3.dll sqlite3.dll
    pyexpat.pyd select.pyd unicodedata.pyd winsound.pyd _asyncio.pyd _bz2.pyd _ctypes.pyd
    _decimal.pyd _elementtree.pyd _hashlib.pyd _lzma.pyd _msi.pyd _multiprocessing.pyd
    _overlapped.pyd _queue.pyd _socket.pyd _sqlite3.pyd _ssl.pyd _uuid.pyd _wmi.pyd _zoneinfo.pyd
""".split()

# No "import site", ambient script directory, registry or PYTHONPATH. Paths resolve
# from python312.dll even when a caller starts Arachne from another working directory.
SEARCH = """python312.zip
.
Lib/site-packages
../../workspace/examples/camo-translator
../../workspace/examples/agent
"""

PACKAGES = {name: (name.replace("-", "_"),) for name in """
    annotated-types anyio certifi click cryptography h11 httpcore httpx httpx-sse idna
    jsonschema jsonschema-specifications mcp pycparser pydantic pydantic-core
    pydantic-settings referencing sse-starlette starlette typing-inspection uvicorn
""".split()}
PACKAGES.update({
    "attrs": ("attrs", "attr"),
    "cffi": ("cffi", "_cffi_backend.cp312-win_amd64.pyd"),
    "pillow": ("PIL",),
    "pyjwt": ("jwt",),
    "python-dotenv": ("dotenv",),
    "python-multipart": ("multipart", "python_multipart"),
    "pywin32": (),
    "rpds-py": ("rpds",),
    "typing-extensions": ("typing_extensions.py",),
})
# MCP stdio uses Win32 job objects. Keep the required modules, with the dependent
# DLL next to python.exe, without registering COM objects or running pywin32.pth.
WIN32 = {
    "win32/_win32sysloader.pyd", "win32/win32api.pyd", "win32/win32job.pyd",
    "win32/lib/pywintypes.py", "win32/lib/win32con.py", "pywin32_system32/pywintypes312.dll",
}


def destination(name, file):
    parts = file.parts
    if file.is_absolute() or ".." in parts or any(":" in part for part in parts):
        return None
    site = Path("Lib/site-packages")
    if parts[0].endswith(".dist-info"):
        if file.name in ("METADATA", "WHEEL") or parts[1] == "licenses" or file.name.startswith(("LICENSE", "COPYING", "NOTICE")):
            return site / file
    if name == "pywin32" and file.as_posix() in WIN32:
        return Path(file.name) if file.suffix == ".dll" else site / file.name
    if parts[0] not in PACKAGES[name] or {"tests", "test", "benchmarks", "__pycache__"}.intersection(parts):
        return None
    if (file.suffix in (".py", ".pyd") or file.as_posix() == "certifi/cacert.pem"
            or parts[:2] == ("jsonschema_specifications", "schemas")):
        return site / file
    return None


def copy_packages(source, target):
    installed = {d.name.lower().replace("_", "-"): d for d in metadata.distributions(path=[str(source)])}
    missing = PACKAGES.keys() - installed.keys()
    if missing:
        raise ValueError("Missing runtime distributions: " + ", ".join(sorted(missing)))
    for name in PACKAGES:
        dist = installed[name]
        for file in dist.files or ():
            relative = destination(name, file)
            if relative is None:
                continue
            original = source / file
            if original.resolve(strict=True) != original or not file.hash or file.hash.mode != "sha256":
                raise ValueError(f"Unverified wheel file: {file}")
            data = original.read_bytes()
            digest = base64.urlsafe_b64encode(hashlib.sha256(data).digest()).rstrip(b"=").decode()
            if digest != file.hash.value:
                raise ValueError(f"Wheel RECORD checksum mismatch: {file}")
            out = target / relative
            out.parent.mkdir(parents=True, exist_ok=True)
            with out.open("xb") as handle:
                handle.write(data)
    return {key: installed[key].version for key in sorted(PACKAGES)}


def publish(source, output):
    """The just-closed Windows interpreter may briefly keep its directory open."""
    for attempt in range(12):
        if output.exists():
            raise FileExistsError(f"Refusing to overwrite {output}")
        try:
            source.rename(output)
            return
        except PermissionError:
            if attempt == 11:
                raise
            time.sleep(min(1, 0.1 * (attempt + 1)))


def stage(resources, archive, site):
    payload = archive.read_bytes()
    if hashlib.sha256(payload).hexdigest() != SHA256:
        raise ValueError(f"SHA-256 mismatch for {URL}")
    if os.name != "nt":
        raise ValueError("Staging requires a Windows x64 host for the runtime check.")
    runtime = resources.resolve() / "runtime"
    runtime.mkdir(parents=True, exist_ok=True)
    output = runtime / "python"
    if output.exists():
        raise FileExistsError(f"Refusing to overwrite {output}")
    with tempfile.TemporaryDirectory(prefix="stage-python-", dir=runtime) as folder:
        target = Path(folder)
        with zipfile.ZipFile(io.BytesIO(payload)) as embedded:
            for file in CORE:
                (target / file).write_bytes(embedded.read(file))
        (target / "python312._pth").write_text(SEARCH, encoding="ascii")
        packages = copy_packages(site.resolve(strict=True), target)
        manifest = {"url": URL, "sha256": SHA256, "distributions": packages}
        (target / "runtime.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
        subprocess.run(
            [target / "python.exe", "-B", "-X", "utf8", "-c",
             "import sys, ssl, win32job, pywintypes, httpx, jwt, pydantic_core, rpds;"
             "from PIL import Image; from cryptography.hazmat.primitives import hashes;"
             "from mcp.server.fastmcp import FastMCP; from mcp.client.stdio import stdio_client;"
             "assert sys.flags.isolated and sys.version_info[:3] == (3,12,10) and sys.maxsize > 2**32"],
            cwd=runtime, env=dict(os.environ, PATH=""), check=True, timeout=60,
        )
        publish(target, output)
    return output


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("resources", type=Path, help="Root containing runtime/ and workspace/")
    parser.add_argument("--archive", type=Path, required=True, help=URL)
    parser.add_argument("--site-packages", type=Path, default=SITE, help="Build-time wheel installation")
    args = parser.parse_args()
    try:
        output = stage(args.resources, args.archive, args.site_packages)
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        parser.error(str(exc))
    print(output / "python.exe")


if __name__ == "__main__":
    main()
