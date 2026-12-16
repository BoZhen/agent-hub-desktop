# Adapted from Codex Console Desktop under MIT, see LICENSE.codex-console-desktop.
"""Check the real DMG background reference against its HFS+ catalog metadata."""
import datetime
import json
from pathlib import Path
import sys
from ds_store import DSStore
from mac_alias import Alias

root, meta = Path(sys.argv[1]), json.loads(sys.argv[2])
with DSStore.open(str(root / '.DS_Store'), 'r') as store:
    assert store['.']['icvl'] == (b'type', b'icnv')
    assert store['Agent Hub.app']['Iloc'] == (200, 205)
    assert store['Applications']['Iloc'] == (560, 205)
    assert store['.']['bwsp']['WindowBounds'] == '{{180, 180}, {760, 560}}'
    settings = store['.']['icvp']
    assert settings['backgroundType'] == 2
    alias = Alias.from_bytes(settings['backgroundImageAlias'])
    epoch = datetime.datetime(1904, 1, 1, tzinfo=datetime.timezone.utc)
    assert alias.volume.name == 'Agent Hub'
    assert alias.volume.posix_path == '/Volumes/Agent Hub'
    assert (alias.volume.creation_date - epoch).total_seconds() == meta['volume_created']
    assert alias.target.cnid == meta['file_id'] > 0
    assert alias.target.folder_cnid == meta['folder_id'] > 0
    assert (alias.target.creation_date - epoch).total_seconds() == meta['file_created']
    assert alias.target.posix_path == '/.background/background.png'
    assert list(alias.target.cnid_path) == [meta['folder_id']]
    assert (root / alias.target.posix_path.lstrip('/')).is_file()
    assert meta['finder_records'] == 0, 'HFS+ Finder metadata invalidates native codesign verification'
print('PASS: Finder icon positions and background alias match the actual HFS+ volume')
