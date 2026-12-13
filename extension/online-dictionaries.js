/* Online dictionary adapters. Every provider is isolated: one failing or unconfigured
   provider must never remove another provider's result.
   Results always carry their source name so the UI can show them separately. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.WordTapDictionaries = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const TIMEOUT = 8000;

  const clean = text => String(text || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();

  async function requestJson(fetchImpl, url, options) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT);
    try {
      const response = await fetchImpl(url, Object.assign({
        signal: controller.signal, credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store'
      }, options || {}));
      if (response.status === 404) return { notFound: true };
      if (response.status === 429) throw new Error('请求过于频繁（429）');
      if (response.status === 401 || response.status === 403) throw new Error('需要有效的 API Key 或授权（' + response.status + '）');
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return { data: await response.json() };
    } catch (error) {
      if (error.name === 'AbortError') throw new Error('请求超时（8 秒）');
      throw error;
    } finally { clearTimeout(timer); }
  }

  /* ---------- Free Dictionary API ---------- */
  function parseFreeDictionary(data, word) {
    const list = Array.isArray(data) ? data : [];
    if (!list.length) return null;
    const first = list[0] || {};
    const phonetics = Array.isArray(first.phonetics) ? first.phonetics : [];
    const audioFor = suffix => {
      const match = phonetics.find(item => typeof item.audio === 'string' && item.audio.includes(suffix));
      return match ? match.audio : '';
    };
    const definitions = [];
    for (const meaning of first.meanings || []) {
      const items = (meaning.definitions || []).map(item => ({
        definition: clean(item.definition),
        example: clean(item.example || '')
      })).filter(item => item.definition);
      definitions.push({ partOfSpeech: clean(meaning.partOfSpeech), definitions: items });
    }
    return {
      source: 'Free Dictionary',
      phonetics: { generic: clean(first.phonetic), uk: '', us: '' },
      audio: { uk: audioFor('-uk'), us: audioFor('-us') },
      groups: definitions.filter(group => group.definitions.length)
    };
  }

  /* ---------- Wiktionary (Wikimedia REST) ---------- */
  function parseWiktionary(data, word) {
    const sections = data && Array.isArray(data.en) ? data.en : [];
    if (!sections.length) return null;
    const groups = sections.map(section => ({
      partOfSpeech: clean(section.partOfSpeech),
      definitions: (section.definitions || []).map(item => ({
        definition: clean(item.definition),
        example: clean(item.parsedExamples?.[0]?.example || item.examples?.[0] || '')
      })).filter(item => item.definition)
    })).filter(group => group.definitions.length);
    if (!groups.length) return null;
    return { source: 'Wiktionary', phonetics: {}, audio: {}, groups };
  }

  /* ---------- Merriam-Webster (optional, needs key) ---------- */
  function parseMerriam(data, word) {
    if (!Array.isArray(data)) return null;
    const entry = data.find(item => item && typeof item === 'object' && item.meta);
    if (!entry) return null;
    const groups = [];
    for (const item of data) {
      if (!item || typeof item !== 'object' || !Array.isArray(item.shortdef)) continue;
      groups.push({
        partOfSpeech: clean(item.fl || ''),
        definitions: item.shortdef.map(text => ({ definition: clean(text), example: '' }))
      });
    }
    if (!groups.length) return null;
    return {
      source: 'Merriam-Webster',
      phonetics: {},
      audio: { uk: '', us: clean(entry.hwi?.prs?.[0]?.sound?.audio || '') },
      groups
    };
  }

  /* ---------- Youdao EC ---------- */
  function parseYoudao(data) {
    const list = data?.ec?.word;
    if (!Array.isArray(list) || !list.length) return null;
    const word = list[0] || {};
    const lines = [];
    for (const entry of word.trs || []) {
      for (const tr of entry.tr || []) {
        const raw = tr.l?.i;
        for (const line of Array.isArray(raw) ? raw : raw ? [raw] : []) {
          const text = clean(line);
          if (text && !lines.includes(text)) lines.push(text);
        }
      }
    }
    if (!lines.length) return null;
    return {
      source: '有道',
      phonetics: { generic: clean(word.ukphone || word.usphone || ''), uk: clean(word.ukphone || ''), us: clean(word.usphone || '') },
      audio: { uk: '', us: '' },
      groups: [{ partOfSpeech: '', definitions: lines.map(text => ({ definition: text, example: '' })) }]
    };
  }

  /* ---------- provider registry ---------- */
  function buildProviders(options) {
    const fetchImpl = (options && options.fetchImpl) || fetch;
    const keys = (options && options.keys) || {};
    const providers = [
      {
        id: 'freeDictionary', label: 'Free Dictionary',
        async lookup(word) {
          const { data, notFound } = await requestJson(fetchImpl, 'https://api.dictionaryapi.dev/api/v2/entries/en/' + encodeURIComponent(word),
            { headers: { Accept: 'application/json' } });
          if (notFound) return null;
          return parseFreeDictionary(data, word);
        }
      },
      {
        id: 'wiktionary', label: 'Wiktionary',
        async lookup(word) {
          const { data, notFound } = await requestJson(fetchImpl,
            'https://en.wiktionary.org/api/rest_v1/page/definition/' + encodeURIComponent(word), { headers: { Accept: 'application/json' } });
          if (notFound) return null;
          return parseWiktionary(data, word);
        }
      },
      {
        id: 'merriam', label: 'Merriam-Webster', optional: true,
        configured: () => Boolean(keys.merriam),
        async lookup(word) {
          if (!keys.merriam) throw new Error('未配置 API Key');
          const url = 'https://dictionaryapi.com/api/v3/references/collegiate/json/' + encodeURIComponent(word)
            + '?key=' + encodeURIComponent(keys.merriam);
          const { data, notFound } = await requestJson(fetchImpl, url);
          if (notFound) return null;
          return parseMerriam(data, word);
        }
      },
      {
        id: 'collins', label: 'Collins', optional: true,
        configured: () => Boolean(keys.collins),
        async lookup() {
          // Collins has no open public API: access is granted per partner. Without an
          // official endpoint this provider reports clearly instead of pretending.
          if (!keys.collins) throw new Error('未配置 Collins 访问 Key');
          throw new Error('Collins 未提供公开接口；需要在 Collins 授权后填写其官方端点');
        }
      },
      {
        id: 'youdao', label: '有道',
        async lookup(word) {
          const url = new URL('https://dict.youdao.com/jsonapi');
          url.searchParams.set('q', word);
          url.searchParams.set('dict', 'ec');
          const { data, notFound } = await requestJson(fetchImpl, url.href);
          if (notFound) return null;
          return parseYoudao(data);
        }
      }
    ];
    return providers;
  }

  async function lookupAll(word, options) {
    const opts = options || {};
    const enabled = Array.isArray(opts.sources) && opts.sources.length
      ? opts.sources : ['freeDictionary', 'wiktionary', 'youdao', 'merriam', 'collins'];
    const providers = buildProviders(opts).filter(provider => enabled.includes(provider.id));
    const settled = await Promise.all(providers.map(async provider => {
      if (provider.optional && typeof provider.configured === 'function' && !provider.configured()) {
        return { id: provider.id, label: provider.label, status: 'skipped', message: '未配置 API Key（可在设置里填写）', entry: null };
      }
      try {
        const entry = await provider.lookup(word);
        return entry
          ? { id: provider.id, label: provider.label, status: 'ok', entry }
          : { id: provider.id, label: provider.label, status: 'miss', message: '该词典未收录', entry: null };
      } catch (error) {
        return { id: provider.id, label: provider.label, status: 'error', message: error?.message || '请求失败', entry: null };
      }
    }));
    return settled;
  }

  return { lookupAll, buildProviders, parseFreeDictionary, parseWiktionary, parseMerriam, parseYoudao, clean };
});
