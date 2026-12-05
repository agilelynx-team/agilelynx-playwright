"""Inventory the same macOS bundle tree that App identifies, without following links."""

import hashlib
import json
import os
import stat
import sys
from pathlib import Path


def object_stamp(info):
    return info.st_dev, info.st_ino, info.st_mode, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def require_same(path, before, after):
    if object_stamp(before) != object_stamp(after):
        raise ValueError(f"bundle entry changed while reading: {path}")


def file_digest(path, metadata):
    digest = hashlib.sha256()
    count = 0
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as handle:
        require_same(path, metadata, os.fstat(handle.fileno()))
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
            count += len(block)
        require_same(path, metadata, os.fstat(handle.fileno()))
    if count != metadata.st_size:
        raise ValueError(f"bundle entry size changed: {path}")
    return digest.hexdigest()


def inventory(executable):
    exe = executable.resolve(strict=True)
    root = next((parent for parent in exe.parents if parent.suffix == ".app"), None)
    if root is None or not exe.is_file():
        raise ValueError("a macOS application bundle executable is required")
    entries = []

    def visit(path):
        relative = path.relative_to(root).as_posix()
        relative.encode("utf-8")
        metadata = path.lstat()
        if stat.S_ISLNK(metadata.st_mode):
            target = os.readlink(path)
            target.encode("utf-8")
            if os.path.isabs(target) or not path.resolve(strict=True).is_relative_to(root):
                raise ValueError(f"bundle link escapes the root: {relative}")
            entries.append({"path": relative, "type": "link", "target": target})
        elif stat.S_ISDIR(metadata.st_mode):
            entries.append({"path": relative, "type": "directory"})
            for child in sorted(path.iterdir(), key=lambda item: item.name.encode("utf-8")):
                visit(child)
        elif stat.S_ISREG(metadata.st_mode):
            entries.append({"path": relative, "type": "file", "bytes": metadata.st_size,
                            "sha256": file_digest(path, metadata)})
        else:
            raise ValueError(f"unsupported bundle entry: {relative}")
        require_same(relative, metadata, path.lstat())

    visit(root)
    executable_path = exe.relative_to(root).as_posix()
    if not any(entry["type"] == "file" and entry["path"].startswith("Contents/Frameworks/") for entry in entries):
        raise ValueError("application inventory contains no framework file")
    return {"executable": executable_path, "entries": entries}


if __name__ == "__main__":
    print(json.dumps(inventory(Path(sys.argv[1])), ensure_ascii=True))
