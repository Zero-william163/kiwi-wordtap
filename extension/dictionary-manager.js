/* Unified dictionary manager: one query fans out to ECDICT and to every enabled
   online provider, and the popup renders each source separately.
   Sources are never merged into one anonymous definition list. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.WordTapManager = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const CACHE_LIMIT = 40;

  // ECDICT returns one translation blob; split it into readable definition lines.
  function groupsFromEcdict(entry) {
    if (!entry || typeof entry.translation !== 'string') return [];
    const lines = entry.translation.split('\n').map(line => line.trim()).filter(Boolean);
    return [{ partOfSpeech: '', definitions: lines.map(line => ({ definition: line, example: '' })) }];
  }

  function createDictionaryManager(options) {
    const opts = options || {};
    const offlineLookup = opts.offlineLookup;      // (word) => engine result
    const onlineLookup = opts.onlineLookup;        // (word) => [{id,label,status,entry,message}]
    const getSettings = opts.getSettings || (() => ({}));
    const cache = new Map();
    const pending = new Map();

    function normalizeOnline(results) {
      return (results || []).map(result => {
        if (result.status !== 'ok' || !result.entry) {
          return { id: result.id, label: result.label || result.id, status: result.status || 'error', message: result.message || '', groups: [] };
        }
        return {
          id: result.id, label: result.label || result.id, status: 'ok',
          groups: result.entry.groups || [],
          phonetics: result.entry.phonetics || {},
          audio: result.entry.audio || {}
        };
      });
    }

    async function run(word) {
      const settings = getSettings() || {};
      const chosen = settings.defaultDictionary || 'youdao';
      const sources = [];
      let offline = null;
      try { offline = await offlineLookup(word); } catch (_) { offline = null; }
      const offlineSource = (offline && offline.status === 'ok' && offline.entry)
        ? { id: 'ecdict', label: 'ECDICT', status: 'ok', groups: groupsFromEcdict(offline.entry), matched: offline.matched || word }
        : (offline && offline.status === 'miss'
          ? { id: 'ecdict', label: 'ECDICT', status: 'miss', message: 'ECDICT 未收录', groups: [] }
          : { id: 'ecdict', label: 'ECDICT', status: 'error', message: '离线词典不可用', groups: [] });

      // One dictionary shows results at a time. Other dictionaries are never mixed in;
      // the offline dictionary only steps in when the chosen one has nothing.
      if (chosen === 'ecdict' || settings.offlineOnly === true) {
        sources.push(offlineSource);
      } else if (typeof onlineLookup === 'function' && settings.offlineOnly !== true) {
        let picked = null;
        try {
          const all = normalizeOnline(await onlineLookup(word));
          picked = all.find(item => item.id === chosen) || null;
        } catch (error) {
          picked = { id: chosen, label: chosen, status: 'error', message: error?.message || '在线查询失败', groups: [] };
        }
        if (picked && picked.status === 'ok' && picked.groups.length) sources.push(picked);
        else {
          if (picked) sources.push(picked);
          sources.push(Object.assign({}, offlineSource, { fallback: true }));
        }
      } else {
        sources.push(Object.assign({}, offlineSource, { fallback: true }));
      }

      const phonetics = { generic: '', uk: '', us: '' };
      const audio = { uk: '', us: '' };
      for (const source of sources) {
        if (source.id === 'ecdict' && offline?.entry?.phonetic) phonetics.generic = phonetics.generic || offline.entry.phonetic;
        if (source.phonetics) {
          phonetics.generic = phonetics.generic || source.phonetics.generic || '';
          phonetics.uk = phonetics.uk || source.phonetics.uk || '';
          phonetics.us = phonetics.us || source.phonetics.us || '';
        }
        if (source.audio) {
          audio.uk = audio.uk || source.audio.uk || '';
          audio.us = audio.us || source.audio.us || '';
        }
      }
      const hasAny = sources.some(source => source.status === 'ok' && source.groups.length);
      return {
        word,
        matched: sources.find(source => source.matched)?.matched || word,
        status: hasAny ? 'ok' : 'miss',
        phonetics, audio, sources
      };
    }

    async function lookup(word, options) {
      const key = String(word || '').toLowerCase();
      if (!key) return { status: 'error', message: '请轻点一个英文单词', sources: [] };
      if (!options?.fresh && cache.has(key)) return cache.get(key);
      if (!pending.has(key)) {
        pending.set(key, run(key).finally(() => pending.delete(key)));
      }
      const result = await pending.get(key);
      cache.set(key, result);
      if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
      return result;
    }

    return { lookup, clearCache: () => cache.clear() };
  }

  return { createDictionaryManager, groupsFromEcdict };
});
