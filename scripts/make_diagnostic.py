"""Build the self-check build: the shipped extension plus scripts/diag.js.

The probe answers three questions on the user's own browser without dev tools:
did the content script inject, can the page read the dictionary, and what did
the tap actually hit. Output goes to dist/ and is not part of the normal release.
"""
import json
import zipfile
from pathlib import Path

from package import DIST, EXTENSION, ROOT, manifest2

PROBE = (ROOT / 'scripts' / 'diag.js').read_bytes()
VERSION = json.loads((EXTENSION / 'manifest.json').read_text(encoding='utf-8'))['version']


def build(compat: bool) -> Path:
    files = {str(path.relative_to(EXTENSION)): path.read_bytes()
             for path in sorted(EXTENSION.rglob('*')) if path.is_file()}
    files['diag.js'] = PROBE
    manifest = json.loads(files['manifest.json'])
    manifest['version'] = VERSION
    manifest['name'] = '点词 · 英汉阅读助手（自查版）'
    manifest['content_scripts'][0]['js'] = manifest['content_scripts'][0]['js'] + ['diag.js']
    if compat:
        manifest = manifest2(manifest)
        manifest['name'] = '点词 · 英汉阅读助手（自查版 · MV2）'
    files['manifest.json'] = (json.dumps(manifest, ensure_ascii=False, indent=2) + '\n').encode()

    suffix = '-diag-mv2' if compat else '-diag'
    archive = DIST / f'kiwi-wordtap-{VERSION}{suffix}.zip'
    with zipfile.ZipFile(archive, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as bundle:
        for name, data in sorted(files.items()):
            info = zipfile.ZipInfo(name, (2026, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            bundle.writestr(info, data, compresslevel=9)
    with zipfile.ZipFile(archive) as bundle:
        assert bundle.testzip() is None
        packed = json.loads(bundle.read('manifest.json'))
        assert 'diag.js' in packed['content_scripts'][0]['js']
        assert packed['manifest_version'] == (2 if compat else 3)
    print(json.dumps({'file': archive.name, 'bytes': archive.stat().st_size,
                      'manifest_version': 2 if compat else 3, 'files': len(files)}, ensure_ascii=False))
    return archive


if __name__ == '__main__':
    build(False)
    build(True)
