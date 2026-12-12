/* Dictionary engine shared by the extension background and the local test page. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.WordTapEngine = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  function createEngine({ core, getLocal, setLocal, loadShard, fetchOnline, now = Date.now }) {
    const shards = new Map(), pending = new Map();
    let onlinePending = new Map(), saveQueue = Promise.resolve();
    const TTL = 30 * 24 * 60 * 60 * 1000;
    const own = (object, key) => Object.prototype.hasOwnProperty.call(object || {}, key);
    async function shard(word) {
      const key = core.shardKey(word);
      if (!shards.has(key)) {
        const promise = Promise.resolve().then(() => loadShard(key));
        shards.set(key, promise);
        promise.catch(() => shards.delete(key));
        // Load only touched prefixes; avoid retaining the whole dictionary on a phone.
        if (shards.size > 12) shards.delete(shards.keys().next().value);
      }
      return shards.get(key);
    }
    async function offline(word) {
      const data = await shard(word);
      if (own(data.entries, word)) return { entry: data.entries[word], matched: word };
      const bases = own(data.aliases, word) ? data.aliases[word] : [];
      for (const base of bases) {
        const other = await shard(base);
        if (own(other.entries, base)) return { entry: other.entries[base], matched: base };
      }
      if (word.endsWith("'s")) {
        const base = word.slice(0, -2), other = await shard(base);
        if (own(other.entries, base)) return { entry: other.entries[base], matched: base };
      }
      return null;
    }
    async function cacheWrite(word, entry) {
      saveQueue = saveQueue.catch(() => {}).then(async () => {
        const stored = await getLocal(['onlineCache']);
        const items = Object.entries(stored.onlineCache || {}).filter(([key, value]) =>
          key !== word && core.normalizeWord(key) && value && Number.isFinite(value.time) && now() - value.time < TTL
        ).sort((a, b) => b[1].time - a[1].time).slice(0, 299);
        const cache = Object.fromEntries(items);
        cache[word] = { time: now(), entry };
        await setLocal({ onlineCache: cache });
      });
      await saveQueue;
    }
    async function online(word, stored) {
      const cache = stored.onlineCache || {};
      if (own(cache, word) && now() - cache[word]?.time < TTL && typeof cache[word]?.entry?.translation === 'string') {
        return { source: 'online', cached: true, entry: cache[word].entry, matched: word };
      }
      if (onlinePending.has(word)) return onlinePending.get(word);
      const request = (async () => {
        const parsed = core.parseOnline(await fetchOnline(word));
        const entry = { word, translation: parsed.translation, phonetic: '' };
        // Cache failures must not discard a successful translation.
        await cacheWrite(word, entry).catch(() => {});
        return { source: 'online', cached: false, entry, matched: word };
      })();
      onlinePending.set(word, request);
      try { return await request; } finally { onlinePending.delete(word); }
    }
    async function run(word, mode, stored, forceOnline) {
      let localError = '';
      async function local() {
        try { return await offline(word); }
        catch (_) { localError = '离线词典读取失败，请重新加载扩展'; return null; }
      }
      if (mode === 'offline' || (mode === 'auto' && !forceOnline)) {
        const result = await local();
        if (result) return { status: 'ok', word, mode, source: 'offline', ...result };
        if (mode === 'offline') return { status: localError ? 'error' : 'miss', word, mode, message: localError || '离线词典未收录这个词。可在扩展设置中选择「离线优先」。' };
      }
      try {
        return { status: 'ok', word, mode, ...await online(word, stored), notice: localError };
      } catch (error) {
        if (mode === 'online' || forceOnline) {
          const result = await local();
          if (result) return { status: 'ok', word, mode, source: 'offline', ...result, notice: '联网未成功，已显示离线释义。' };
        }
        return { status: 'error', word, mode, message: error?.message || '联网查词失败，请检查网络或改用离线词典。' };
      }
    }
    async function lookup(input, options = {}) {
      const word = core.normalizeWord(input);
      if (!word) return { status: 'error', message: '请轻点一个英文单词' };
      let stored;
      try { stored = await getLocal(['settings', 'onlineCache']); }
      catch (_) { return { status: 'error', word, message: '无法读取设置，请重新加载扩展并刷新文章。' }; }
      const mode = core.cleanSettings(stored.settings).mode;
      const forceOnline = options.online === true && mode !== 'offline';
      const key = `${mode}:${forceOnline}:${word}`;
      if (!pending.has(key)) pending.set(key, run(word, mode, stored, forceOnline));
      const promise = pending.get(key);
      try { return await promise; } finally { if (pending.get(key) === promise) pending.delete(key); }
    }
    return { lookup };
  }
  return { createEngine };
});
