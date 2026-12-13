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

test('the manager keeps each dictionary separate and never merges definitions', async () => {
  const manager = createDictionaryManager({
    offlineLookup: async () => ({ status: 'ok', matched: 'beautiful',
      entry: { word: 'beautiful', phonetic: 'ˈbjuːtɪfəl', translation: 'a. 美丽的\nn. 美人' } }),
    onlineLookup: async () => ([
      { id: 'freeDictionary', label: 'Free Dictionary', status: 'ok', entry: {
        groups: [{ partOfSpeech: 'adjective', definitions: [{ definition: 'Pleasing to look at', example: 'a beautiful view' }] }],
        phonetics: { generic: '/ˈbjuːtɪfəl/' }, audio: { uk: 'u', us: 's' } } },
      { id: 'youdao', label: '有道', status: 'error', message: '请求失败', groups: [] }
    ]),
    getSettings: () => ({ mode: 'auto' })
  });
  const result = await manager.lookup('beautiful');
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.sources.map(source => source.id), ['ecdict', 'freeDictionary', 'youdao']);
  const ecdict = result.sources.find(source => source.id === 'ecdict');
  const free = result.sources.find(source => source.id === 'freeDictionary');
  assert.match(ecdict.groups[0].definitions[0].definition, /美丽的/);
  assert.match(free.groups[0].definitions[0].definition, /Pleasing/);
  assert.equal(result.sources.find(source => source.id === 'youdao').status, 'error');
  assert.equal(result.audio.uk, 'u');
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
