# Adapted from Codex Console Desktop under MIT, see LICENSE.codex-console-desktop.
"""Offline content/hash checks for thin and universal ad-hoc-signed Mach-O code.

This does not evaluate Apple trust, notarization, Gatekeeper or runtime behavior.
Run Apple's codesign --verify --deep --strict on macOS for authoritative checking.
"""
import hashlib
import json
import os
from pathlib import Path
import plistlib
import struct
import sys


def check(condition, message):
    if not condition:
        raise ValueError(message)


FAT_FORMATS = {b'\xca\xfe\xba\xbe': ('>', False), b'\xbe\xba\xfe\xca': ('<', False),
               b'\xca\xfe\xba\xbf': ('>', True), b'\xbf\xba\xfe\xca': ('<', True)}
MACHO_MAGICS = {b'\xcf\xfa\xed\xfe', *FAT_FORMATS}


def macho_slices(raw):
    if raw[:4] == b'\xcf\xfa\xed\xfe':
        return [raw]
    check(raw[:4] in FAT_FORMATS and len(raw) >= 8, 'Unknown Mach-O format')
    endian, wide = FAT_FORMATS[raw[:4]]
    count = struct.unpack_from(endian + 'I', raw, 4)[0]
    entry_size = 32 if wide else 20
    table_end = 8 + count * entry_size
    check(0 < count <= 32 and table_end <= len(raw), 'Invalid universal Mach-O header')
    slices = []
    for i in range(count):
        values = struct.unpack_from(endian + ('iiQQII' if wide else 'iiIII'), raw, 8 + i * entry_size)
        cpu, subtype, offset, length, align = values[:5]
        check(0 <= align <= 31 and offset % (1 << align) == 0 and offset >= table_end and
              length >= 32 and offset + length <= len(raw), 'Invalid universal slice bounds')
        data = raw[offset:offset + length]
        check(data[:4] == b'\xcf\xfa\xed\xfe' and struct.unpack_from('<ii', data, 4) == (cpu, subtype), 'Universal architecture mismatch')
        slices.append((offset, length, data))
    ordered = sorted(slices)
    check(all(a[0] + a[1] <= b[0] for a, b in zip(ordered, ordered[1:])), 'Overlapping universal slices')
    return [item[2] for item in slices]


def signature_slice(raw, file, info=None, resources=None):
    check(raw[:4] == b'\xcf\xfa\xed\xfe', 'Expected a thin 64-bit Mach-O: ' + str(file))
    check(len(raw) >= 32, 'Truncated Mach-O header')
    count = struct.unpack_from('<I', raw, 16)[0]
    commands_end = 32 + struct.unpack_from('<I', raw, 20)[0]
    check(commands_end <= len(raw), 'Invalid load-command bounds')
    offset, sig, embedded_info = 32, None, None
    for _ in range(count):
        check(offset + 8 <= commands_end, 'Truncated load command')
        command, size = struct.unpack_from('<II', raw, offset)
        check(size >= 8 and offset + size <= commands_end, 'Invalid load command')
        if command == 0x1d:
            check(size >= 16, 'Truncated signature command')
            start, length = struct.unpack_from('<II', raw, offset + 8)
            check(start + length <= len(raw), 'Invalid signature bounds')
            sig = raw[start:start + length]
        if command == 0x19:
            check(size >= 72, 'Truncated 64-bit segment')
            sections = struct.unpack_from('<I', raw, offset + 64)[0]
            check(72 + sections * 80 <= size, 'Invalid section table')
            for i in range(sections):
                section = offset + 72 + i * 80
                name = raw[section:section + 16].split(b'\0')[0]
                segment = raw[section + 16:section + 32].split(b'\0')[0]
                if name == b'__info_plist' and segment == b'__TEXT':
                    length = struct.unpack_from('<Q', raw, section + 40)[0]
                    start = struct.unpack_from('<I', raw, section + 48)[0]
                    check(embedded_info is None and start + length <= len(raw), 'Invalid embedded Info.plist')
                    embedded_info = raw[start:start + length]
        offset += size
    check(offset == commands_end, 'Load-command size mismatch')
    check(sig is not None and len(sig) >= 12, 'Missing code signature: ' + str(file))
    magic, size, count = struct.unpack_from('>III', sig)
    check(magic == 0xfade0cc0 and 12 + count * 8 <= size <= len(sig), 'Invalid signature superblob')
    blobs = {}
    for i in range(count):
        slot, offset = struct.unpack_from('>II', sig, 12 + 8 * i)
        check(offset + 8 <= size, 'Invalid signature blob offset')
        length = struct.unpack_from('>I', sig, offset + 4)[0]
        check(offset + length <= size, 'Truncated signature blob')
        blobs[slot] = sig[offset:offset + length]
    check(0 in blobs and len(blobs[0]) >= 44, 'Missing code directory')
    external = {1: info.read_bytes() if info else embedded_info, 3: resources.read_bytes() if resources else None}
    digests, limits, strong = [], set(), False
    for slot in sorted(k for k in blobs if k == 0 or 0x1000 <= k <= 0x1005):
        cd = blobs[slot]
        check(len(cd) >= 44, 'Truncated code directory')
        magic, length, version, flags, hashes, identifier, special, pages, limit = struct.unpack_from('>9I', cd)
        hash_size, hash_type, platform, page_size = cd[36:40]
        algorithm = {1: ('sha1', 20), 2: ('sha256', 32)}.get(hash_type)
        check(magic == 0xfade0c02 and flags & 2 and algorithm and hash_size == algorithm[1], 'Unsupported ad-hoc code directory: ' + str(file))
        strong |= hash_type == 2
        if version >= 0x20300 and not limit:
            check(len(cd) >= 64, 'Truncated 64-bit code limit')
            limit = struct.unpack_from('>Q', cd, 56)[0]
        limits.add(limit)
        check(length <= len(cd) and 0 < limit <= len(raw) and hashes >= special * hash_size and
              hashes + pages * hash_size <= length and page_size <= 31, 'Invalid code hash bounds')
        page_bytes = (1 << page_size) if page_size else limit
        check(pages == (limit + page_bytes - 1) // page_bytes, 'Invalid code page count')
        digest = lambda data: hashlib.new(algorithm[0], data).digest()
        for i in range(pages):
            actual = digest(raw[i * page_bytes:min((i + 1) * page_bytes, limit)])
            check(actual == cd[hashes + hash_size * i:hashes + hash_size * (i + 1)], 'Code page mismatch: ' + str(file))
        for i in range(1, special + 1):
            expected = cd[hashes - i * hash_size:hashes - (i - 1) * hash_size]
            if expected == bytes(hash_size):
                continue
            data = external.get(i) if i in external else blobs.get(i)
            check(data is not None and digest(data) == expected, 'Special-slot mismatch: %s slot %d' % (file, i))
        digests.append(digest(cd)[:20])
    check(strong and len(limits) == 1, 'Missing SHA-256 directory or inconsistent code coverage: ' + str(file))
    return tuple(digests)


def signature(file, info=None, resources=None):
    return tuple(value for raw in macho_slices(file.read_bytes()) for value in signature_slice(raw, file, info, resources))


def bundle_main(root):
    if (root / 'Contents/Info.plist').exists():
        base = root / 'Contents'; info = base / 'Info.plist'; executable = base / 'MacOS'
    else:
        base = root; info = base / 'Resources/Info.plist'; executable = base
    metadata = plistlib.loads(info.read_bytes())
    return (executable / metadata['CFBundleExecutable']).resolve()


def verify(root):
    files, mains = [], {}
    for directory, dirs, names in os.walk(root, followlinks=False):
        dirs[:] = [d for d in dirs if not (Path(directory) / d).is_symlink()]
        files.extend(Path(directory) / name for name in names if not (Path(directory) / name).is_symlink())
    resources = [file for file in files if file.name == 'CodeResources' and file.parent.name == '_CodeSignature']
    for resource in resources:
        base = resource.parent.parent
        if base.name == 'Contents':
            info = base / 'Info.plist'; executable = base / 'MacOS'
        else:
            info = base / 'Resources/Info.plist'; executable = base
        metadata = plistlib.loads(info.read_bytes())
        mains[(executable / metadata['CFBundleExecutable']).resolve()] = (info, resource)
    signed, slice_count = {}, 0
    for file in files:
        with file.open('rb') as handle:
            if handle.read(4) not in MACHO_MAGICS:
                continue
        slices = macho_slices(file.read_bytes())
        slice_count += len(slices)
        signed[file.resolve()] = tuple(value for raw in slices for value in
            signature_slice(raw, file, *mains.get(file.resolve(), (None, None))))
    check(signed and mains and set(mains).issubset(signed), 'Missing signed bundle executables')
    entries = 0
    for resource in resources:
        for name, record in plistlib.loads(resource.read_bytes())['files2'].items():
            file = resource.parent.parent / name
            if 'symlink' in record:
                check(file.is_symlink() and os.readlink(file) == record['symlink'], 'Symlink mismatch: ' + str(file))
            elif 'cdhash' in record:
                main = bundle_main(file) if file.is_dir() else file.resolve()
                check(record['cdhash'] in signed.get(main, ()), 'Nested signature mismatch: ' + str(file))
            else:
                data = file.read_bytes()
                for field, algorithm in [('hash', 'sha1'), ('hash2', 'sha256')]:
                    if field in record:
                        check(hashlib.new(algorithm, data).digest() == record[field], 'Resource mismatch: ' + str(file))
            entries += 1
    return {'signed_binaries': len(signed), 'signed_slices': slice_count,
            'code_directories': sum(map(len, signed.values())),
            'resource_manifests': len(resources), 'resource_entries': entries}


if __name__ == '__main__':
    print(json.dumps(verify(Path(sys.argv[1]).resolve())))
