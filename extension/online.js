/* Online dictionary provider. Kept separate from the offline engine so a failing
   provider can never take the local dictionary down with it.
   Youdao's JSON endpoint returns real dictionary entries (Chinese definitions and
   phonetics), not machine translation of sentences. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.WordTapOnline = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const YOUDAO_ENDPOINT = 'https://dict.youdao.com/jsonapi';

  function youdaoUrl(word) {
    const url = new URL(YOUDAO_ENDPOINT);
    url.searchParams.set('q', word);
    url.searchParams.set('dict', 'ec');
    return url.href;
  }
  const clean = text => String(text || '').replace(/\s+/g, ' ').trim();

  /* Payload shape:
     { ec: { word: [ { ukphone, usphone, "return-phrase",
                       trs: [ { tr: [ { l: { i: ["adj. 美丽的，漂亮的；..."] } } ] } ] } ] } } */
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
    // "return-phrase" is a string in some payloads and { l: { i: "word" } } in others.
    const phrase = word['return-phrase'];
    return {
      provider: 'youdao',
      word: typeof phrase === 'string' ? clean(phrase) : clean(phrase?.l?.i),
      phonetic: clean(word.ukphone || word.usphone || ''),
      translation: lines.join('\n')
    };
  }
  async function fetchJson(fetchImpl, url, timeoutMs = 8000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(url, {
        signal: controller.signal, credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store'
      });
      if (response.status === 429) throw new Error('在线词典请求过于频繁，请稍后再试');
      if (response.status === 403) throw new Error('在线词典拒绝了请求（403），可能触发了网站限制');
      if (!response.ok) throw new Error(`在线词典返回 HTTP ${response.status}`);
      return await response.json();
    } catch (error) {
      if (error.name === 'AbortError') throw new Error('在线词典请求超时（8 秒）');
      throw error;
    } finally { clearTimeout(timer); }
  }
  async function youdaoLookup(word, fetchImpl = fetch) {
    const entry = parseYoudao(await fetchJson(fetchImpl, youdaoUrl(word)));
    if (!entry) throw new Error('有道词典未收录该词');
    return Object.assign(entry, { word: entry.word || word });
  }
  return { YOUDAO_ENDPOINT, youdaoUrl, parseYoudao, youdaoLookup };
});
