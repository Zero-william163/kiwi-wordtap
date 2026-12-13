const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Online = require('../extension/online.js');

const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/youdao-beautiful.json'), 'utf8'));

test('builds a fixed Youdao EC query without a key', () => {
  const url = new URL(Online.youdaoUrl('beautiful'));
  assert.equal(url.origin, 'https://dict.youdao.com');
  assert.equal(url.pathname, '/jsonapi');
  assert.deepEqual([...url.searchParams.entries()], [['q', 'beautiful'], ['dict', 'ec']]);
});

test('parses real Youdao dictionary payloads into the shared entry shape', () => {
  const entry = Online.parseYoudao(fixture);
  assert.equal(entry.provider, 'youdao');
  assert.equal(entry.word, 'beautiful');
  assert.equal(entry.phonetic, 'ˈbjuːtɪf(ə)l');
  assert.match(entry.translation, /美丽的/);
  assert.match(entry.translation, /adj\./);
});

test('missing entries and empty payloads are reported, not invented', () => {
  assert.equal(Online.parseYoudao({}), null);
  assert.equal(Online.parseYoudao({ ec: { word: [] } }), null);
  assert.equal(Online.parseYoudao({ ec: { word: [{ trs: [] }] } }), null);
});

test('lookup surfaces HTTP failures with a readable reason', async () => {
  await assert.rejects(
    Online.youdaoLookup('beautiful', async () => ({ ok: false, status: 503, json: async () => ({}) })),
    /HTTP 503/
  );
  await assert.rejects(
    Online.youdaoLookup('beautiful', async () => ({ ok: false, status: 429, json: async () => ({}) })),
    /过于频繁/
  );
});
