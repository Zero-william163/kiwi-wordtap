const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Core = require('../extension/core.js');
const { createEngine } = require('../extension/engine.js');
const root = path.resolve(__dirname, '../extension');

test('MV3 manifest ships only necessary permissions and all entry files exist', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json')));
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.permissions, ['storage']);
  assert.deepEqual(manifest.host_permissions, [
    'https://dict.youdao.com/*',
    'https://api.dictionaryapi.dev/*',
    'https://en.wiktionary.org/*',
    'https://dictionaryapi.com/*',
    'https://api.mymemory.translated.net/*',
    'https://raw.githubusercontent.com/*'
  ]);
  const files = [manifest.background.service_worker, manifest.action.default_popup, manifest.options_ui.page,
    ...manifest.content_scripts.flatMap(script => script.js), ...Object.values(manifest.icons)];
  for (const file of files) assert.ok(fs.existsSync(path.join(root, file)), `Missing ${file}`);
  assert.match(manifest.content_security_policy.extension_pages, /dict\.youdao\.com/);
  // The content script reads the dictionary itself, so shards must be web accessible — and nothing else.
  const exposed = manifest.web_accessible_resources.flatMap(item => item.resources);
  assert.deepEqual(exposed, ['dict/*.json'], 'only dictionary shards may be exposed to pages');
  assert.deepEqual(manifest.web_accessible_resources[0].matches, ['http://*/*', 'https://*/*']);
  assert.ok(manifest.content_scripts[0].js.includes('engine.js'), 'content script needs the shared engine');
  assert.ok(!manifest.content_scripts[0].js.includes('online.js'), 'the page must never fetch the dictionary site itself');
  assert.ok(manifest.content_scripts[0].js.includes('voice-manager.js'), 'pronunciation needs the voice manager');
  assert.ok(manifest.content_scripts[0].js.includes('audio-provider.js'), 'online pronunciation needs the audio provider');
  assert.ok(manifest.content_scripts[0].js.includes('dictionary-manager.js'));
  assert.ok(manifest.content_scripts[0].js.includes('selection.js'));
  assert.match(fs.readFileSync(path.join(root, 'background.js'), 'utf8'), /online\.js/, 'background must load the provider');
  assert.ok(!manifest.content_scripts[0].js.includes('background.js'));
});

test('packaged real offline dictionary resolves news words and inflections without network', async () => {
  const engine = createEngine({ core: Core,
    getLocal: async () => ({ settings: { mode: 'offline' } }), setLocal: async () => {},
    fetchOnline: async () => { throw new Error('offline must not fetch'); },
    loadShard: async prefix => JSON.parse(fs.readFileSync(path.join(root, `dict/${prefix}.json`)))
  });
  for (const word of ['resilience', 'uncertainty', 'inflation', 'infrastructure', 'transparency', 'accountability', 'sustainable', 'neighbourhood', 'Hong', 'went', 'running', 'businesses', 'economists', 'diversification']) {
    const result = await engine.lookup(word);
    assert.equal(result.status, 'ok', `No real offline definition for ${word}: ${JSON.stringify(result)}`);
    assert.match(result.entry.translation, /[\u3400-\u9fff]/, `No Chinese translation for ${word}`);
  }
  const meta = JSON.parse(fs.readFileSync(path.join(root, 'dict/meta.json')));
  assert.ok(meta.entries > 100000);
  // Even absent prefixes must have an empty file: chrome-extension fetch rejects missing files.
  for (const a of 'abcdefghijklmnopqrstuvwxyz') {
    for (const b of 'abcdefghijklmnopqrstuvwxyz_') {
      assert.ok(fs.existsSync(path.join(root, `dict/${a}${b}.json`)), `Missing empty shard ${a}${b}`);
    }
  }
  assert.match(fs.readFileSync(path.join(root, 'dict/ECDICT-LICENSE.txt'), 'utf8'), /MIT License/);
});
