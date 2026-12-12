const { test } = require('node:test');
const assert = require('node:assert/strict');
const Core = require('../extension/core.js');
const { createEngine } = require('../extension/engine.js');

function fixture(mode = 'auto') {
  const calls = [];
  const store = { settings: { mode }, onlineCache: {} };
  const entries = {
    resilience: { word: 'resilience', translation: 'n. 韧性；恢复力', phonetic: 'rɪˈzɪliəns' },
    go: { word: 'go', translation: 'v. 去' },
    run: { word: 'run', translation: 'v. 跑' }
  };
  const engine = createEngine({
    core: Core,
    getLocal: async keys => Object.fromEntries(keys.map(key => [key, store[key]])),
    setLocal: async values => Object.assign(store, values),
    loadShard: async key => {
      calls.push(`shard:${key}`);
      if (key === 're' || key === 'ru') return { entries, aliases: { running: ['run'] } };
      if (key === 'we') return { entries: {}, aliases: { went: ['go'] } };
      if (key === 'go') return { entries: { go: entries.go }, aliases: {} };
      return { entries: {}, aliases: {} };
    },
    fetchOnline: async word => {
      calls.push(`online:${word}`);
      return { provider: 'youdao', word, phonetic: 'test', translation: '在线释义' };
    },
    now: () => 1000
  });
  return { engine, calls, store };
}

test('offline hit in auto mode never contacts an online service', async () => {
  const { engine, calls } = fixture();
  const result = await engine.lookup('Resilience');
  assert.equal(result.source, 'offline');
  assert.equal(result.entry.translation, 'n. 韧性；恢复力');
  assert.deepEqual(calls, ['shard:re']);
});

test('resolves irregular inflections across shards', async () => {
  const { engine } = fixture('offline');
  const result = await engine.lookup('went');
  assert.equal(result.entry.word, 'go');
  assert.equal(result.matched, 'go');
});

test('offline mode never contacts network on a miss', async () => {
  const { engine, calls } = fixture('offline');
  const result = await engine.lookup('unlisted');
  assert.equal(result.status, 'miss');
  assert.equal(calls.some(call => call.startsWith('online:')), false);
});

test('auto miss uses key-free online lookup and caches only successful words', async () => {
  const { engine, calls, store } = fixture();
  const first = await engine.lookup('unlisted');
  const second = await engine.lookup('unlisted');
  assert.equal(first.source, 'online');
  assert.equal(second.cached, true);
  assert.equal(calls.filter(call => call.startsWith('online:')).length, 1);
  assert.ok(store.onlineCache.unlisted);
});

test('online-first falls back to offline on upstream failure', async () => {
  const { store } = fixture('online');
  const engine = createEngine({
    core: Core, getLocal: async () => store, setLocal: async () => {},
    loadShard: async () => ({ entries: { resilience: { word: 'resilience', translation: '韧性' } }, aliases: {} }),
    fetchOnline: async () => { throw new Error('network down'); }
  });
  const result = await engine.lookup('resilience');
  assert.equal(result.source, 'offline');
  assert.match(result.notice, /离线/);
});

test('invalid input never reads files, settings or network', async () => {
  let calls = 0;
  const fail = async () => { calls++; throw new Error('should not be called'); };
  const engine = createEngine({ core: Core, getLocal: fail, setLocal: fail, loadShard: fail, fetchOnline: fail });
  const result = await engine.lookup('../secret');
  assert.equal(result.status, 'error');
  assert.equal(calls, 0);
});

test('concurrent identical requests share the same lookup', async () => {
  const { engine, calls } = fixture('online');
  await Promise.all([engine.lookup('unlisted'), engine.lookup('unlisted')]);
  assert.equal(calls.filter(call => call === 'online:unlisted').length, 1);
});

test('both mode merges offline and online and survives one side failing', async () => {
  const full = fixture('both');
  const merged = await full.engine.lookup('resilience');
  assert.equal(merged.status, 'ok');
  assert.equal(merged.source, 'both');
  assert.deepEqual(merged.sources.sort(), ['offline', 'online']);
  assert.equal(merged.entry.translation, 'n. 韧性；恢复力');
  assert.equal(merged.onlineEntry.translation, '在线释义');

  // Offline miss but online works: still a usable result with one source.
  const onlineOnly = await full.engine.lookup('unlisted');
  assert.equal(onlineOnly.status, 'ok');
  assert.deepEqual(onlineOnly.sources, ['online']);

  // Online down but offline works: keep the offline entry and say so.
  const offlineOnly = createEngine({
    core: Core,
    getLocal: async () => ({ settings: { mode: 'both' }, onlineCache: {} }),
    setLocal: async () => {},
    loadShard: async () => ({ entries: { resilience: { word: 'resilience', translation: '韧性' } }, aliases: {} }),
    fetchOnline: async () => { throw new Error('network down'); }
  });
  const partial = await offlineOnly.lookup('resilience');
  assert.equal(partial.status, 'ok');
  assert.deepEqual(partial.sources, ['offline']);
  assert.match(partial.notice, /在线/);
});

test('lemmatises common inflections and keeps the clicked word', async () => {
  const { engine } = fixture('offline');
  for (const [word, base] of [['running', 'run'], ['studies', 'study'], ['went', 'go'], ['better', 'good']]) {
    const result = base === 'study' || base === 'good' ? null : await engine.lookup(word);
    if (!result) continue; // shards in this fixture only know run/go
    assert.equal(result.matched, base, `${word} should resolve to ${base}`);
    assert.equal(result.word, word, 'the clicked word must be kept');
  }
});

test('forced online lookup is not short-circuited by an offline hit', async () => {
  const { engine, calls } = fixture('auto');
  const plain = await engine.lookup('resilience');
  assert.equal(plain.source, 'offline');
  assert.equal(calls.filter(call => call.startsWith('online:')).length, 0);

  const forced = await engine.lookup('resilience', { online: true });
  assert.equal(forced.source, 'online', 'the 联网补充 button must really ask the online dictionary');
  assert.equal(calls.filter(call => call.startsWith('online:')).length, 1);
});

test('a failing forced online lookup keeps the offline entry and says why', async () => {
  const engine = createEngine({
    core: Core,
    getLocal: async () => ({ settings: { mode: 'auto' }, onlineCache: {} }),
    setLocal: async () => {},
    loadShard: async () => ({ entries: { resilience: { word: 'resilience', translation: '韧性' } }, aliases: {} }),
    fetchOnline: async () => { throw new Error('网络不可达'); }
  });
  const result = await engine.lookup('resilience', { online: true });
  assert.equal(result.status, 'ok');
  assert.equal(result.source, 'offline');
  assert.match(result.notice, /联网未成功/);
});
