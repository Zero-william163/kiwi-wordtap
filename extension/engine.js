/* Dictionary engine shared by the content script, the background and the local test page.
   One place decides offline / online / both, and every result uses the same shape. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.WordTapEngine = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  // Compact lemma table for the common irregulars people actually tap while reading.
  const IRREGULAR = {
    went: 'go', gone: 'go', better: 'good', best: 'good', worse: 'bad', worst: 'bad',
    men: 'man', women: 'woman', children: 'child', people: 'person', feet: 'foot',
    teeth: 'tooth', mice: 'mouse', ran: 'run', came: 'come', said: 'say', seen: 'see',
    saw: 'see', made: 'make', took: 'take', taken: 'take', gave: 'give', given: 'give',
    found: 'find', thought: 'think', bought: 'buy', brought: 'bring', began: 'begin',
    begun: 'begin', wrote: 'write', written: 'write', spoke: 'speak', spoken: 'speak',
    held: 'hold', built: 'build', sent: 'send', told: 'tell', grew: 'grow', grown: 'grow',
    knew: 'know', known: 'know', left: 'leave', lost: 'lose', paid: 'pay', met: 'meet',
    led: 'lead', rose: 'rise', risen: 'rise', fell: 'fall', fallen: 'fall', kept: 'keep'
  };
  function suffixes(word) {
    const out = [];
    const add = value => { if (value && value.length > 1) out.push(value); };
    if (word.endsWith("'s")) add(word.slice(0, -2));
    if (word.endsWith('ies')) add(word.slice(0, -3) + 'y');
    if (word.endsWith('ied')) add(word.slice(0, -3) + 'y');
    if (word.endsWith('es')) add(word.slice(0, -2));
    if (word.endsWith('s')) add(word.slice(0, -1));
    if (word.endsWith('ed')) { add(word.slice(0, -2)); add(word.slice(0, -1)); }
    if (word.endsWith('ing')) { add(word.slice(0, -3)); add(word.slice(0, -3) + 'e'); }
    if (word.endsWith('er')) { add(word.slice(0, -2)); add(word.slice(0, -1)); }
    if (word.endsWith('est')) add(word.slice(0, -3));
    if (word.endsWith('ly')) add(word.slice(0, -2));
    if (IRREGULAR[word]) add(IRREGULAR[word]);
    return out;
  }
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
    function candidates(word) {
      const list = [word];
      const folded = core.asciiFold ? core.asciiFold(word) : word;
      if (folded !== word) list.push(folded);
      for (const base of suffixes(word)) list.push(base, core.asciiFold ? core.asciiFold(base) : base);
      return [...new Set(list.filter(Boolean))];
    }
    async function offline(word) {
      for (const candidate of candidates(word)) {
        const data = await shard(candidate);
        if (own(data.entries, candidate)) return { entry: data.entries[candidate], matched: candidate };
        const aliases = own(data.aliases, candidate) ? data.aliases[candidate] : [];
        for (const base of aliases) {
          const other = await shard(base);
          if (own(other.entries, base)) return { entry: other.entries[base], matched: base };
        }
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
        const parsed = await fetchOnline(word);
        if (!parsed || typeof parsed.translation !== 'string' || !parsed.translation.trim()) {
          throw new Error('在线词典未返回释义');
        }
        const entry = { word: parsed.word || word, translation: parsed.translation,
          phonetic: parsed.phonetic || '', provider: parsed.provider || 'youdao' };
        // Cache failures must not discard a successful translation.
        await cacheWrite(word, entry).catch(() => {});
        return { source: 'online', cached: false, entry, matched: word };
      })();
      onlinePending.set(word, request);
      try { return await request; } finally { onlinePending.delete(word); }
    }
    async function localResult(word) {
      try { return await offline(word); }
      catch (_) { return { error: '离线词典读取失败，请重新加载扩展' }; }
    }
    async function run(word, mode, stored, forceOnline, forceOffline) {
      const wantOffline = mode !== 'online' || !forceOnline;
      const wantOnline = mode === 'online' || mode === 'both' || forceOnline ||
        (mode === 'auto' && !forceOnline);
      let local = null, localError = '';
      if (wantOffline) {
        const result = await localResult(word);
        if (result && result.error) localError = result.error;
        else local = result;
      }
      if (mode === 'both') {
        const [localSettled, onlineSettled] = await Promise.all([
          Promise.resolve(local),
          online(word, stored).catch(error => ({ error: error?.message || '联网查词失败' }))
        ]);
        const sources = [];
        if (localSettled) sources.push('offline');
        if (onlineSettled.source === 'online') sources.push('online');
        if (!sources.length) {
          return { status: localError && onlineSettled.error ? 'error' : 'miss', word, mode,
            message: onlineSettled.error || localError || '两个词典都没有查到这个词。' };
        }
        const entry = localSettled ? localSettled.entry : onlineSettled.entry;
        return {
          status: 'ok', word, mode, source: 'both', sources,
          entry, matched: localSettled ? localSettled.matched : word,
          onlineEntry: onlineSettled.source === 'online' ? onlineSettled.entry : null,
          notice: localError || (onlineSettled.error && sources.includes('offline') ? '在线词典暂时不可用，已显示离线释义。' : '')
        };
      }
      // forceOnline comes from the popup's「联网补充」button: an offline hit must not
      // short-circuit it, otherwise the button does nothing at all.
      if (mode !== 'online' && local && !forceOnline) {
        return { status: 'ok', word, mode, source: 'offline', ...local };
      }
      if (mode === 'offline' || forceOffline) {
        return { status: localError ? 'error' : 'miss', word, mode,
          message: localError || '离线词典未收录这个词。' };
      }
      try {
        const result = await online(word, stored);
        return { status: 'ok', word, mode, ...result, notice: localError };
      } catch (error) {
        if (mode === 'online' || forceOnline) {
          if (local) return { status: 'ok', word, mode, source: 'offline', ...local, notice: '联网未成功，已显示离线释义。' };
          const fallback = await localResult(word);
          if (fallback && !fallback.error) {
            return { status: 'ok', word, mode, source: 'offline', ...fallback, notice: '联网未成功，已显示离线释义。' };
          }
        }
        return { status: 'error', word, mode, message: error?.message || '联网查词失败，请检查网络或改用离线词典。' };
      }
    }
    async function lookup(input, options = {}) {
      const word = core.normalizeWord(input);
      if (!word) return { status: 'error', message: '请轻点一个英文单词' };
      let stored;
      try { stored = await getLocal(['settings', 'onlineCache']); }
      catch (_) { return { status: 'error', word, message: '无法读取扩展设置，请重新加载扩展并刷新文章。' }; }
      const mode = core.cleanSettings(stored.settings).mode;
      const forceOnline = options.online === true && mode !== 'offline';
      const forceOffline = options.offline === true || mode === 'offline';
      const key = `${mode}:${forceOnline}:${forceOffline}:${word}`;
      if (!pending.has(key)) pending.set(key, run(word, mode, stored, forceOnline, forceOffline));
      const promise = pending.get(key);
      try { return await promise; } finally { if (pending.get(key) === promise) pending.delete(key); }
    }
    return { lookup };
  }
  return { createEngine, suffixes };
});
