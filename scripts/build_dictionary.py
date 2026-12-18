"""Rebuild packaged single-word ECDICT shards. No third-party dependencies."""
import argparse
import csv
import hashlib
import json
import re
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REVISION = '39cfb9672c0906b63569e0453c2e6abfb9ab182a'
SOURCE = ROOT / 'data-source/ecdict.csv'
DEST = ROOT / 'extension/dict'
WORD = re.compile(r"[a-z]+(?:['-][a-z]+)*\Z")
# Phrases (2-5 words) are kept when they carry a Chinese translation; they make
# offline phrase lookup possible for long-press selections.
PHRASE = re.compile(r"[a-z][a-z'\-]*(?: [a-z][a-z'\-]*){1,4}\Z")


def normalise(value):
    value = value.strip().lower().replace('’', "'").replace('‘', "'")
    value = value.replace('‐', '-').replace('‑', '-').replace('–', '-')
    if len(value) <= 64 and WORD.fullmatch(value):
        return value
    # Multi-word entries: normalise inner whitespace and allow 2-5 words up to 48 chars.
    value = ' '.join(value.split())
    if len(value) <= 48 and PHRASE.fullmatch(value):
        return value
    return ''


def key(word):
    return re.sub('[^a-z]', '_', (word + '_')[:2])


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--check', action='store_true')
    args = parser.parse_args()
    entries, aliases = {}, defaultdict(set)
    source_rows = 0
    with SOURCE.open(encoding='utf-8', newline='') as stream:
        for row in csv.DictReader(stream):
            source_rows += 1
            word = normalise(row['word'])
            translation = row['translation'].replace('\\n', '\n').strip()
            if not word or not translation:
                continue
            candidate = {'word': word, 'phonetic': row['phonetic'].strip(), 'translation': translation}
            # Keep the fuller definition when lowercase/capitalised forms collide.
            if word not in entries or len(translation) > len(entries[word]['translation']):
                entries[word] = candidate
            for exchange in row['exchange'].split('/'):
                if ':' not in exchange:
                    continue
                kind, values = exchange.split(':', 1)
                if kind not in {'p', 'd', 'i', '3', 'r', 't', 's'}:
                    continue
                for value in values.split(','):
                    variant = normalise(value)
                    if variant and variant != word:
                        aliases[variant].add(word)
    buckets = defaultdict(lambda: {'entries': {}, 'aliases': {}})
    for word, entry in sorted(entries.items()):
        buckets[key(word)]['entries'][word] = entry
    for variant, bases in sorted(aliases.items()):
        if variant not in entries:
            buckets[key(variant)]['aliases'][variant] = sorted(bases)
    # Pack empty prefixes too: missing chrome-extension:// resources reject fetch instead of returning HTTP 404.
    for first in 'abcdefghijklmnopqrstuvwxyz':
        for second in 'abcdefghijklmnopqrstuvwxyz_':
            _ = buckets[first + second]
    files = {}
    for prefix, bucket in sorted(buckets.items()):
        files[prefix + '.json'] = (json.dumps(bucket, ensure_ascii=False, separators=(',', ':')) + '\n').encode()
    phrase_count = sum(1 for word in entries if ' ' in word)
    meta = {
        'source': 'ECDICT', 'revision': REVISION,
        'url': f'https://github.com/skywind3000/ECDICT/tree/{REVISION}',
        'source_sha256': hashlib.sha256(SOURCE.read_bytes()).hexdigest(),
        'license': 'MIT; see ECDICT-LICENSE.txt',
        'source_rows': source_rows, 'entries': len(entries), 'phrases': phrase_count,
        'aliases': sum(len(bucket['aliases']) for bucket in buckets.values()),
        'shards': len(buckets), 'shard_bytes': sum(map(len, files.values())),
        'scope': 'English single words plus 2-5 word phrases with a translation'
    }
    files['meta.json'] = (json.dumps(meta, ensure_ascii=False, indent=2) + '\n').encode()
    files['ECDICT-LICENSE.txt'] = (ROOT / 'data-source/ECDICT-LICENSE.txt').read_bytes()
    if args.check:
        actual = {path.name for path in DEST.iterdir() if path.is_file()}
        assert actual == set(files), f'Unexpected/missing dictionary files: {actual ^ set(files)}'
        for name, data in files.items():
            assert (DEST / name).read_bytes() == data, f'Stale generated file: {name}'
        print('Dictionary --check passed:', json.dumps(meta, ensure_ascii=False))
    else:
        DEST.mkdir(parents=True, exist_ok=True)
        for name, data in files.items():
            (DEST / name).write_bytes(data)
        print(json.dumps(meta, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
