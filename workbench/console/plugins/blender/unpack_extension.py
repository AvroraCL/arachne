"""Extract one SHA-256-pinned Blender Extensions archive into a new private folder.

Invoked with the managed runtime's isolated Python. Never used for a user upload.
"""
import os
from pathlib import Path
import shutil
import stat
import sys
import tomllib
import zipfile


def unpack(archive, directory, expected_id, expected_version):
    directory.mkdir()
    with zipfile.ZipFile(archive) as package:
        entries = package.infolist()
        if len(entries) > 6144 or sum(info.file_size for info in entries) > 256 * 1024**2:
            raise ValueError("Extension too large")
        for info in entries:
            name = info.filename.removesuffix("/")
            parts = name.split("/")
            kind = stat.S_IFMT(info.external_attr >> 16)
            if (kind not in (0, stat.S_IFDIR, stat.S_IFREG) or len(parts) > 24 or
                    any(not part or part in (".", "..") or part[-1] in " ." or
                        any(ch in part for ch in '\\:*?"<>|') or
                        os.path.isreserved(part) for part in parts)):
                raise ValueError("Unexpected extension entry")
            dest = directory.joinpath(*parts)
            if info.is_dir():
                dest.mkdir(parents=True, exist_ok=True)
            else:
                dest.parent.mkdir(parents=True, exist_ok=True)
                with package.open(info) as source, dest.open("xb") as target:
                    shutil.copyfileobj(source, target)
    with (directory / "blender_manifest.toml").open("rb") as f:
        manifest = tomllib.load(f)
    if (manifest["id"] != expected_id or manifest["version"] != expected_version or
            manifest["type"] != "add-on" or not (directory / "__init__.py").is_file()):
        raise ValueError("Extension ID, version or type mismatch")


if __name__ == "__main__":
    unpack(Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3], sys.argv[4])
