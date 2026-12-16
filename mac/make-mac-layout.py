# Adapted from Codex Console Desktop under MIT, see LICENSE.codex-console-desktop.
"""Build the Finder layout with ds-store==1.3.3 and mac-alias==2.2.3."""
import argparse
import datetime
import json
from pathlib import Path
from ds_store import DSStore
from mac_alias import Alias, VolumeInfo, TargetInfo, ALIAS_FIXED_DISK, ALIAS_KIND_FILE


APP = 'Agent Hub'
EPOCH = datetime.datetime(1904, 1, 1, tzinfo=datetime.timezone.utc)


def background_alias(metadata=None, mounted_root=None):
    if mounted_root:
        alias = Alias.for_file(str(Path(mounted_root) / '.background/background.png'))
        alias.volume.posix_path = '/Volumes/' + APP
        return alias
    meta = metadata or {'volume_created': 3029529600, 'folder_id': 0, 'file_id': 0, 'file_created': 3029529600}
    return Alias(
        volume=VolumeInfo(APP, EPOCH + datetime.timedelta(seconds=meta['volume_created']), b'H+',
                          ALIAS_FIXED_DISK, 0, b'\0\0', posix_path='/Volumes/' + APP),
        target=TargetInfo(ALIAS_KIND_FILE, 'background.png', meta['folder_id'], meta['file_id'],
                          EPOCH + datetime.timedelta(seconds=meta['file_created']), b'\0'*4, b'\0'*4,
                          folder_name='.background', cnid_path=[meta['folder_id']],
                          carbon_path=APP + ':.background:\0background.png', posix_path='/.background/background.png'))


def write_layout(destination, alias):
    with DSStore.open(str(destination), 'w+') as store:
        store['.']['bwsp'] = {
            'ShowStatusBar': False, 'ShowTabView': False, 'ShowToolbar': False,
            'ShowPathbar': False, 'ShowSidebar': False, 'SidebarWidth': 0,
            'ContainerShowSidebar': False, 'PreviewPaneVisibility': False,
            'WindowBounds': '{{180, 180}, {760, 560}}',
        }
        store['.']['icvp'] = {
            'viewOptionsVersion': 1, 'backgroundType': 2, 'backgroundImageAlias': alias.to_bytes(),
            'backgroundColorRed': 1.0, 'backgroundColorGreen': 1.0, 'backgroundColorBlue': 1.0,
            'iconSize': 112.0, 'textSize': 14.0, 'gridSpacing': 100.0,
            'gridOffsetX': 0.0, 'gridOffsetY': 0.0, 'arrangeBy': 'none',
            'labelOnBottom': True, 'showIconPreview': False, 'showItemInfo': False,
            'scrollPositionX': 0.0, 'scrollPositionY': 0.0,
        }
        store['.']['vSrn'] = ('long', 1)
        store['.']['icvl'] = ('type', b'icnv')
        store['Agent Hub.app']['Iloc'] = (200, 205)
        store['Applications']['Iloc'] = (560, 205)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', type=Path, default=Path(__file__).resolve().parents[1] / 'assets/mac-dmg.DS_Store')
    source = parser.add_mutually_exclusive_group()
    source.add_argument('--metadata', type=Path)
    source.add_argument('--mounted-root', type=Path)
    args = parser.parse_args()
    metadata = json.loads(args.metadata.read_text()) if args.metadata else None
    write_layout(args.output, background_alias(metadata, args.mounted_root))
    print(args.output)
