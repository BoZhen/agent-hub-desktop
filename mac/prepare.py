"""Create an offline macOS backend from verified CPython, wheels and conda-forge packages."""
import argparse
import concurrent.futures
import hashlib
import json
from email.parser import BytesParser
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
import zipfile

from conda_package_handling import api as conda
from packaging.markers import default_environment
from packaging.requirements import Requirement
from packaging.tags import cpython_tags, compatible_tags, mac_platforms
from packaging.utils import canonicalize_name, parse_wheel_filename


HERE = Path(__file__).resolve().parent
CACHE = Path(os.environ.get("XDG_CACHE_HOME", Path.home() / ".cache"))


def checked(file, entry):
    if not file.is_file():
        return False
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest() == entry["sha256"]


def acquire(entry, cache):
    name = entry["name"]
    if not name or Path(name).name != name or not entry["url"].startswith("https://"):
        raise ValueError("Invalid asset in runtime lock")
    dest = cache / name
    old = CACHE / "codex-console-desktop/local-runtime" / (entry["sha256"] + "-" + name)
    for file in (dest, old):
        if checked(file, entry):
            return file
    if os.environ.get("HUB_MAC_OFFLINE") == "1":
        raise RuntimeError("Missing verified download: " + name)
    with tempfile.NamedTemporaryFile(dir=cache, delete=False) as part:
        tmp = Path(part.name)
    try:
        subprocess.run(["curl", "--proto", "=https", "--proto-redir", "=https", "-fsSL",
                        "--retry", "3", "--connect-timeout", "15", "--max-time", "240",
                        "-o", str(tmp), entry["url"]], check=True)
        if not checked(tmp, entry):
            raise ValueError("SHA-256 mismatch for " + name)
        tmp.replace(dest)
    finally:
        tmp.unlink(missing_ok=True)
    return dest


def install_python(target, python, wheels, arch):
    with tarfile.open(python) as archive:
        members = []
        for item in archive:
            name = item.name
            if name in ("python/bin/python3", "python/bin/python3.12") or name.startswith(
                    ("python/lib/python3.12/", "python/lib/libpython3.")):
                if any(skip in name for skip in ("/site-packages", "/__pycache__", "/config-3.12-",
                          "/ensurepip", "/tkinter", "/idlelib", "/turtledemo", "/_tkinter.", "/test/")):
                    continue
                members.append(item)
        archive.extractall(target, members=members, filter="data")
    site = target / "python/lib/python3.12/site-packages"
    site.mkdir(parents=True, exist_ok=True)
    platforms = list(mac_platforms((13, 0), "arm64" if arch == "arm64" else "x86_64"))
    allowed = set(cpython_tags((3, 12), platforms=platforms))
    allowed.update(compatible_tags((3, 12), interpreter="cp312", platforms=platforms))
    env = {**default_environment(), "platform_machine": "arm64" if arch == "arm64" else "x86_64",
           "platform_system": "Darwin", "sys_platform": "darwin", "platform_python_implementation": "CPython",
           "python_version": "3.12", "python_full_version": "3.12.15", "extra": ""}
    packages = {}
    for wheel in wheels:
        if not allowed.intersection(parse_wheel_filename(wheel.name)[3]):
            raise RuntimeError("Incompatible wheel " + wheel.name)
        with zipfile.ZipFile(wheel) as archive:
            meta = BytesParser().parsebytes(archive.read(next(n for n in archive.namelist() if n.endswith(".dist-info/METADATA"))))
            packages[canonicalize_name(meta["Name"])] = meta
            for name in archive.namelist():
                if name.startswith("tornado/test/") or name.endswith((".pyc", ".pyo")):
                    continue
                if name.startswith("/") or ".." in Path(name).parts or ".data/platlib/" in name or ".data/purelib/" in name:
                    raise RuntimeError("Unexpected wheel layout: " + name)
                archive.extract(name, site)
    for pkg in packages.values():
        for dep in pkg.get_all("Requires-Dist", []):
            req = Requirement(dep)
            if req.marker and not req.marker.evaluate(env):
                continue
            installed = packages.get(canonicalize_name(req.name))
            if installed is None or installed["Version"] not in req.specifier:
                raise RuntimeError(f"{pkg['Name']} needs {req}")
    print(f"CPython 3.12, {len(packages)} wheels, all declared dependencies resolved")


def install_tmux(target, archives):
    with tempfile.TemporaryDirectory() as tmp:
        for archive in archives:
            package = archive.name.split("-")[0]
            source = Path(tmp) / package
            conda.extract(str(archive), dest_dir=str(source))
            shutil.copytree(source / "info/licenses", target / "notices" / package)
            wanted = {
                "tmux": ["bin/tmux"],
                "libevent": ["lib/libevent_core-2.1.7.dylib"],
                "libutf8proc": ["lib/libutf8proc.3.dylib"],
                "ncurses": ["lib/libtinfo.6.dylib", *["share/terminfo/" + entry for entry in
                  ("78/xterm", "78/xterm-256color", "73/screen", "73/screen-256color", "74/tmux", "74/tmux-256color")]],
            }[package]
            for rel in wanted:
                file = (source / rel).resolve(strict=True)
                if not file.is_relative_to(source):
                    raise RuntimeError("Invalid package symlink")
                dest = target / rel
                dest.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(file, dest)
                dest.chmod(0o755 if rel.startswith(("lib/", "bin/")) else 0o644)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("target", type=Path)
    parser.add_argument("arch", choices=["arm64", "x64"])
    args = parser.parse_args()
    lock = json.loads((HERE / f"runtime-{args.arch}.json").read_text())
    cache = CACHE / "agent-hub-desktop" / ("mac-" + args.arch)
    cache.mkdir(parents=True, exist_ok=True)
    assets = [lock["python"], *lock["wheels"], *lock["tmux"]]
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        files = list(pool.map(lambda entry: acquire(entry, cache), assets))
    boundary = len(lock["wheels"]) + 1
    install_python(args.target, files[0], files[1:boundary], args.arch)
    install_tmux(args.target, files[boundary:])
    for file in args.target.rglob("*"):
        if file.is_symlink():
            if os.path.isabs(os.readlink(file)) or not file.resolve(strict=True).is_relative_to(args.target.resolve()):
                raise RuntimeError(f"Non-portable link {file}")
        elif file.is_dir():
            file.chmod(0o755)
        elif file.is_file():
            file.chmod(0o755 if file.stat().st_mode & 0o111 else 0o644)
        else:
            raise RuntimeError("Unexpected file type")


if __name__ == "__main__":
    main()
