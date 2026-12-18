"""Build deterministic Kiwi ZIPs. manifest.json is always at the archive root."""
import argparse
import hashlib
import json
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
EXTENSION = ROOT / 'extension'
DIST = ROOT / 'dist'


def manifest2(original):
    manifest = dict(original)
    manifest['manifest_version'] = 2
    manifest['name'] += '（MV2 兼容版）'
    manifest['permissions'] = original['permissions'] + original['host_permissions']
    del manifest['host_permissions']
    manifest['background'] = {'scripts': ['core.js', 'engine.js', 'online.js', 'online-dictionaries.js', 'background.js'], 'persistent': False}
    manifest['browser_action'] = manifest.pop('action')
    manifest['content_security_policy'] = original['content_security_policy']['extension_pages']
    # MV3 exposes resources as {"resources": [...], "matches": [...]}; MV2 uses a flat string list.
    resources = []
    for item in manifest.get('web_accessible_resources', []):
        if isinstance(item, str):
            resources.append(item)
        elif isinstance(item, dict):
            resources.extend(item.get('resources', []))
    if resources:
        manifest['web_accessible_resources'] = resources
    return manifest


def expected_files(compat=False):
    files = {str(path.relative_to(EXTENSION)): path.read_bytes() for path in sorted(EXTENSION.rglob('*')) if path.is_file()}
    manifest = json.loads(files['manifest.json'])
    if compat:
        files['manifest.json'] = (json.dumps(manifest2(manifest), ensure_ascii=False, indent=2) + '\n').encode()
    return files


def verify(archive, expected):
    with zipfile.ZipFile(archive) as bundle:
        assert bundle.testzip() is None, 'Bad ZIP CRC'
        assert set(bundle.namelist()) == set(expected), 'Archive has missing or extra files'
        for name, data in expected.items():
            assert bundle.read(name) == data, f'Archive file differs: {name}'
        manifest = json.loads(bundle.read('manifest.json'))
        assert 'manifest.json' in bundle.namelist()
        assert 'dict/ECDICT-LICENSE.txt' in bundle.namelist()
        for script in manifest['content_scripts'][0]['js']:
            assert script in expected
        background = manifest['background']
        scripts = background.get('scripts', [background.get('service_worker')])
        for script in scripts:
            assert script in expected
        assert not any('demo/' in name or 'data-source/' in name or name.startswith('/') or '..' in Path(name).parts for name in expected)
    return manifest


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--check', action='store_true')
    args = parser.parse_args()
    version = json.loads((EXTENSION / 'manifest.json').read_text())['version']
    DIST.mkdir(parents=True, exist_ok=True)
    digests = []
    releases = []
    for compat in [False, True]:
        suffix = '-mv2' if compat else ''
        filename = f'kiwi-wordtap-{version}{suffix}.zip'
        archive = DIST / filename
        files = expected_files(compat)
        if not args.check:
            with zipfile.ZipFile(archive, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as bundle:
                for name, data in sorted(files.items()):
                    info = zipfile.ZipInfo(name, (2026, 1, 1, 0, 0, 0))
                    info.compress_type = zipfile.ZIP_DEFLATED
                    info.create_system = 3
                    info.external_attr = 0o100644 << 16
                    bundle.writestr(info, data, compresslevel=9)
        manifest = verify(archive, files)
        sha = hashlib.sha256(archive.read_bytes()).hexdigest()
        digests.append(f'{sha}  {filename}\n')
        releases.append({'name': filename, 'bytes': archive.stat().st_size,
            'manifest_version': manifest['manifest_version'], 'sha256': sha,
            'url': f'https://github.com/Zero-william163/kiwi-wordtap/raw/main/dist/{filename}'})
        print(json.dumps({'file': filename, 'bytes': archive.stat().st_size, 'files': len(files), 'manifest_version': manifest['manifest_version'], 'sha256': sha, 'verified': True}))
    digest_text = ''.join(digests)
    checksum = DIST / 'SHA256SUMS.txt'
    # latest.json lets the settings page check for updates without any server.
    latest = json.dumps({'version': version, 'files': releases}, ensure_ascii=False, indent=2) + '\n'
    latest_path = DIST / 'latest.json'
    if args.check:
        assert checksum.read_text() == digest_text, 'Stale archive checksums'
        assert latest_path.read_text() == latest, 'Stale latest.json'
        print('Package --check passed: both ZIPs match current extension source byte-for-byte')
    else:
        checksum.write_text(digest_text)
        latest_path.write_text(latest)


if __name__ == '__main__':
    main()
