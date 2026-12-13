/* API health: what was actually measured, and a live re-check the user can run.
   Nothing here is a guess: each entry records the request, status and limits seen
   in real tests. Unconfigured/paid services are listed as not integrated. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.WordTapHealth = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const APIS = [
    {
      id: 'youdao', label: '有道词典', url: 'https://dict.youdao.com/jsonapi?q={word}&dict=ec',
      key: false, register: false, free: true, zh: true, en: true, phonetic: true, audio: true,
      phrase: true, limit: '未观察到（公开查询接口，非官方商业 API）', status: 'ok',
      tested: '2026-12-13', note: '5 个单词 + 1 个短语全部 200，中文释义与音标完整'
    },
    {
      id: 'freeDictionary', label: 'Free Dictionary', url: 'https://api.dictionaryapi.dev/api/v2/entries/en/{word}',
      key: false, register: false, free: true, zh: false, en: true, phonetic: true, audio: true,
      phrase: false, limit: '未观察到', status: 'ok',
      tested: '2026-12-13', note: '5 个单词 200；短语 404；仅英文释义'
    },
    {
      id: 'wiktionary', label: 'Wiktionary', url: 'https://en.wiktionary.org/api/rest_v1/page/definition/{word}',
      key: false, register: false, free: true, zh: false, en: true, phonetic: false, audio: false,
      phrase: false, limit: '连续请求触发 429，需要节流', status: 'limited',
      tested: '2026-12-13', note: '首个单词 200；随后 4 次 429 —— 不能高频调用'
    },
    {
      id: 'mymemory', label: 'MyMemory 翻译', url: 'https://api.mymemory.translated.net/get?q={word}&langpair=en|zh-CN',
      key: false, register: false, free: true, zh: true, en: false, phonetic: false, audio: false,
      phrase: true, limit: '匿名每日约 5000 字符，曾出现 429', status: 'limited',
      tested: '2026-12-13', note: '单词与短语均返回中文；额度用尽时返回警告文本'
    },
    {
      id: 'merriam', label: 'Merriam-Webster', url: 'https://dictionaryapi.com/api/v3/references/collegiate/json/{word}',
      key: true, register: true, free: false, zh: false, en: true, phonetic: true, audio: true,
      phrase: false, limit: '需 API Key', status: 'needs-key', tested: '2026-12-13',
      note: '未接入：按要求不要求用户申请 Key'
    },
    {
      id: 'collins', label: 'Collins', url: 'https://www.collinsdictionary.com/',
      key: true, register: true, free: false, zh: true, en: true, phonetic: true, audio: true,
      phrase: true, limit: '需官方授权', status: 'needs-license', tested: '2026-12-13',
      note: '未接入：无公开数据接口'
    },
    {
      id: 'cambridge', label: 'Cambridge', url: 'https://dictionary.cambridge.org/',
      key: true, register: true, free: false, zh: true, en: true, phonetic: true, audio: true,
      phrase: true, limit: '需官方授权', status: 'needs-license', tested: '2026-12-13',
      note: '未接入：网页可访问，但抓取受条款限制，不做程序化读取'
    },
    {
      id: 'oxford', label: 'Oxford Learner', url: 'https://www.oxfordlearnersdictionaries.com/',
      key: true, register: true, free: false, zh: false, en: true, phonetic: true, audio: true,
      phrase: true, limit: '需官方授权', status: 'needs-license', tested: '2026-12-13',
      note: '未接入：官方 API 需申请与授权'
    },
    {
      id: 'ecdict', label: 'ECDICT（离线）', url: 'chrome-extension://…/dict/{shard}.json',
      key: false, register: false, free: true, zh: true, en: false, phonetic: true, audio: false,
      phrase: false, limit: '无', status: 'ok', tested: '2026-12-13',
      note: '399,980 条单词；断网可用；不依赖网络'
    }
  ];

  function byId(id) { return APIS.find(item => item.id === id) || null; }
  function usable() {
    return APIS.filter(item => item.status === 'ok' || item.status === 'limited');
  }
  async function probe(id, fetchImpl, word) {
    const api = byId(id);
    if (!api) return { id, status: 'unknown' };
    if (api.status === 'needs-key' || api.status === 'needs-license') return { id, status: api.status, skipped: true };
    if (id === 'ecdict') return { id, status: 'ok', ms: 0, local: true };
    const url = api.url.replace('{word}', encodeURIComponent(word || 'beautiful'));
    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetchImpl(url, { signal: controller.signal, credentials: 'omit', cache: 'no-store' });
      const ms = Date.now() - started;
      if (response.status === 429) return { id, status: 'limited', code: 429, ms };
      if (!response.ok) return { id, status: 'down', code: response.status, ms };
      return { id, status: 'ok', code: response.status, ms };
    } catch (error) {
      return { id, status: error.name === 'AbortError' ? 'timeout' : 'down', message: error.message, ms: Date.now() - started };
    } finally { clearTimeout(timer); }
  }
  return { APIS, byId, usable, probe };
});
