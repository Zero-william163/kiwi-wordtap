const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const D = require('../extension/online-dictionaries.js');
const { createDictionaryManager } = require('../extension/dictionary-manager.js');

const FD = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/free-dictionary-beautiful.json'), 'utf8'));
const WIKT = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/wiktionary-beautiful.json'), 'utf8'));

test('Free Dictionary payload keeps English definitions, phonetics and both audio links', () => {
  const entry = D.parseFreeDictionary(FD, 'beautiful');
  assert.equal(entry.source, 'Free Dictionary');
  assert.equal(entry.phonetics.generic, '/ˈbjuːtɪfəl/');
  assert.match(entry.audio.uk, /-uk\.mp3$/);
  assert.match(entry.audio.us, /-us\.mp3$/);
  const first = entry.groups[0];
  assert.ok(first.partOfSpeech.length > 0);
  assert.ok(first.definitions[0].definition.length > 5);
  assert.doesNotMatch(first.definitions[0].definition, /<[^>]+>/, 'markup is stripped');
});

test('Wiktionary payload is grouped by part of speech with examples and no HTML', () => {
  const entry = D.parseWiktionary(WIKT, 'beautiful');
  assert.equal(entry.source, 'Wiktionary');
  assert.ok(entry.groups.length >= 1);
  const definition = entry.groups[0].definitions[0];
  assert.ok(definition.definition.length > 5);
  assert.doesNotMatch(definition.definition, /<a |<\/a>/);
  assert.equal(typeof definition.example, 'string');
});

test('missing pages and empty payloads report nothing instead of inventing data', () => {
  assert.equal(D.parseFreeDictionary([], 'x'), null);
  assert.equal(D.parseWiktionary({}, 'x'), null);
  assert.equal(D.parseWiktionary({ en: [] }, 'x'), null);
  assert.equal(D.parseMerriam([], 'x'), null);
  assert.equal(D.parseYoudao({}), null);
});

test('one failing provider never removes another provider result', async () => {
  const fetchImpl = async url => {
    if (String(url).includes('dictionaryapi.dev')) return { ok: true, status: 200, json: async () => FD };
    if (String(url).includes('wiktionary.org')) return { ok: false, status: 503, json: async () => ({}) };
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const results = await D.lookupAll('beautiful', { fetchImpl, sources: ['freeDictionary', 'wiktionary'] });
  const free = results.find(item => item.id === 'freeDictionary');
  const wiktionary = results.find(item => item.id === 'wiktionary');
  assert.equal(free.status, 'ok');
  assert.ok(free.entry.groups.length);
  assert.equal(wiktionary.status, 'error');
  assert.match(wiktionary.message, /HTTP 503/);
});

test('optional providers without a key are skipped, never faked', async () => {
  const results = await D.lookupAll('beautiful', { fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}) }),
    sources: ['merriam', 'collins'], keys: {} });
  assert.deepEqual(results.map(item => item.status), ['skipped', 'skipped']);
  assert.match(results[0].message, /API Key/);
});

test('only the chosen dictionary is shown, and ECDICT steps in when it has nothing', async () => {
  const build = chosen => createDictionaryManager({
    offlineLookup: async () => ({ status: 'ok', matched: 'beautiful',
      entry: { word: 'beautiful', phonetic: 'ˈbjuːtɪfəl', translation: 'a. 美丽的' } }),
    onlineLookup: async () => ([
      { id: 'youdao', label: '有道', status: 'ok', entry: {
        groups: [{ partOfSpeech: '', definitions: [{ definition: 'adj. 美丽的', example: '' }] }], phonetics: { uk: 'u' }, audio: {} } },
      { id: 'freeDictionary', label: 'Free Dictionary', status: 'ok', entry: {
        groups: [{ partOfSpeech: 'adjective', definitions: [{ definition: 'Pleasing to look at', example: '' }] }], phonetics: {}, audio: {} } }
    ]),
    getSettings: () => ({ defaultDictionary: chosen })
  });
  const youdao = await build('youdao').lookup('beautiful');
  assert.deepEqual(youdao.sources.map(source => source.id), ['youdao'], 'never mix dictionaries');
  assert.match(youdao.sources[0].groups[0].definitions[0].definition, /美丽的/);

  const offlineOnly = await build('ecdict').lookup('beautiful');
  assert.deepEqual(offlineOnly.sources.map(source => source.id), ['ecdict']);
  assert.notEqual(offlineOnly.sources[0].fallback, true, 'a chosen ECDICT is the primary source, not a fallback');
});

test('a failing default dictionary falls back to ECDICT and says so', async () => {
  const manager = createDictionaryManager({
    offlineLookup: async () => ({ status: 'ok', entry: { word: 'charge', translation: 'n. 费用' } }),
    onlineLookup: async () => ([{ id: 'youdao', label: '有道', status: 'error', message: '网络不可达', groups: [] }]),
    getSettings: () => ({ defaultDictionary: 'youdao' })
  });
  const result = await manager.lookup('charge');
  const ids = result.sources.map(source => source.id);
  assert.deepEqual(ids, ['youdao', 'ecdict']);
  assert.equal(result.sources[1].fallback, true);
});

test('the manager reports a total miss when no source has definitions', async () => {
  const manager = createDictionaryManager({
    offlineLookup: async () => ({ status: 'miss' }),
    onlineLookup: async () => [],
    getSettings: () => ({ mode: 'offline' })
  });
  const result = await manager.lookup('zznotawordzz');
  assert.equal(result.status, 'miss');
  assert.equal(result.sources[0].status, 'miss');
});

test('repeated lookups reuse the cached aggregate', async () => {
  let calls = 0;
  const manager = createDictionaryManager({
    offlineLookup: async () => { calls += 1; return { status: 'ok', entry: { word: 'x', translation: 'x' } }; },
    onlineLookup: async () => [],
    getSettings: () => ({})
  });
  await manager.lookup('word');
  await manager.lookup('word');
  assert.equal(calls, 1);
});
