"""Linux-side verification of a staged macOS application, including Mach-O imports."""
import argparse
import os
from pathlib import Path
import plistlib
import struct

ARM64 = 0x0100000C


def arm_header(f):
    magic = f.read(4)
    if magic == b"\x7fELF":
        raise ValueError(f"Linux binary in bundle: {f.name}")
    if magic == b"\xcf\xfa\xed\xfe":
        offset = 0
    elif magic in (b"\xca\xfe\xba\xbe", b"\xca\xfe\xba\xbf"):
        count, = struct.unpack(">I", f.read(4))
        if count > 32:
            raise ValueError(f"Invalid fat binary: {f.name}")
        fmt = ">IIIII" if magic[-1] == 190 else ">IIQQII"
        rows = [struct.unpack(fmt, f.read(struct.calcsize(fmt))) for _ in range(count)]
        offset = next(r[2] for r in rows if r[0] == ARM64)
    else:
        return None
    f.seek(offset)
    header = struct.unpack("<8I", f.read(32))
    if header[:2] != (0xFEEDFACF, ARM64):
        raise ValueError(f"Missing arm64 slice: {f.name}")
    return header


def inspect(file):
    paths, imports, minimum, signed = [], [], 0, False
    with file.open("rb") as f:
        header = arm_header(f)
        if not header:
            return None
        for _ in range(header[4]):
            start = f.tell()
            cmd, size = struct.unpack("<2I", f.read(8))
            cmd &= 0x7fffffff
            if not 8 <= size < 16 * 1024 * 1024:
                raise ValueError(f"Bad Mach-O load command in {file}")
            if cmd in (12, 24, 28, 31, 35):
                pos, = struct.unpack("<I", f.read(4))
                f.seek(start + pos)
                value = f.read(size-pos).split(b"\0")[0].decode()
                (paths if cmd == 28 else imports).append(value)
            elif cmd == 29:
                signed = True
            elif cmd == 50:
                _, minimum = struct.unpack("<II", f.read(8))
            elif cmd == 36:
                minimum, = struct.unpack("<I", f.read(4))
            f.seek(start+size)
    return paths, imports, minimum, signed


def verify(app, signed):
    app = app.resolve()
    contents = app / "Contents"
    resources = contents / "Resources"
    back = resources / "backend"
    info = plistlib.loads((contents / "Info.plist").read_bytes())
    assert info["CFBundleIdentifier"] == "io.github.BoZhen.AgentHub"
    assert info["LSMinimumSystemVersion"] == "13.0"
    assert info["NSLocalNetworkUsageDescription"]
    assert (resources / info["CFBundleIconFile"]).is_file()
    assert (resources / "app/main.cjs").is_file()
    for script in ("server.cjs", "server.html", "server.js"):
        assert (resources / "app" / script).is_file()
    assert (back / "python/lib/python3.12/site-packages/fastmcp/__init__.py").is_file()
    assert (back / "agent_hub/web/templates/dashboard.html").is_file()
    assert (back / "terminal/static/themes.js").is_file()
    assert (back / "files/vendor/marked.min.js").is_file()
    for file in (contents / "MacOS" / info["CFBundleExecutable"], back/"bin/tmux", back/"python/bin/python3"):
        assert os.access(file, os.X_OK) and inspect(file), file
    if signed:
        assert (contents / "_CodeSignature/CodeResources").is_file()
    n, highest = 0, 0
    for file in app.rglob("*"):
        if file.is_symlink():
            if os.path.isabs(os.readlink(file)) or not file.resolve(strict=True).is_relative_to(app):
                raise ValueError(f"Non-portable symlink: {file}")
            continue
        if not file.is_file():
            continue
        if file.suffix in (".key", ".db", ".jsonl", ".pyc") or file.name in (".env", "events.json"):
            raise ValueError(f"Unexpected local data: {file}")
        meta = inspect(file)
        if not meta:
            continue
        n += 1
        paths, imports, minimum, has_signature = meta
        highest = max(highest, minimum)
        if signed and not has_signature:
            raise ValueError(f"Unsigned arm64 code: {file}")
        if minimum > 13 << 16:
            raise ValueError(f"Requires macOS {minimum>>16}.{(minimum>>8)&255}: {file}")
        if not file.is_relative_to(back):
            continue
        def expand(s):
            return Path(s.replace("@loader_path", str(file.parent)).replace("@executable_path", str(back/"python/bin")))
        for name in imports:
            if name.startswith(("/usr/lib/", "/System/Library/")):
                continue
            candidates = [expand(name)]
            if name.startswith("@rpath/"):
                candidates = [expand(r)/name[7:] for r in paths]
            if not any(p.is_file() and p.resolve().is_relative_to(back) for p in candidates):
                raise ValueError(f"Library not bundled: {name} referenced by {file}")
    print(f"Verified {n} arm64 binaries, highest minimum OS {highest>>16}.{(highest>>8)&255}, signed check {signed}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("app", type=Path)
    parser.add_argument("--signed", action="store_true")
    opts = parser.parse_args()
    verify(opts.app, opts.signed)
