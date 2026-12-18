/* Shared pure logic. No DOM, network, or browser dependencies. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.WordTapCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const DEFAULT_SETTINGS = Object.freeze({
    mode: 'auto', debug: false, linkWords: false, testCard: false,
    defaultDictionary: 'youdao',
    displayMode: 'brief',
    theme: 'dark',
    voiceSource: 'online', voiceUK: '', voiceUS: '', rate: 0.9,
    selectionMode: 'auto', selectionDelay: 500, translateSelection: true, targetLang: 'zh-CN',
    dictionarySources: ['freeDictionary', 'wiktionary', 'youdao', 'merriam', 'collins'],
    merriamKey: '', collinsKey: ''
  });
  const DICT_SOURCES = ['freeDictionary', 'wiktionary', 'youdao', 'merriam', 'collins'];
  const RATE_MIN = 0.7, RATE_MAX = 1.2;
  function cleanRate(value) {
    const rate = Number(value);
    if (!Number.isFinite(rate)) return DEFAULT_SETTINGS.rate;
    return Math.min(RATE_MAX, Math.max(RATE_MIN, Math.round(rate * 100) / 100));
  }
  // Latin script letters, including accents (café, naïve, über) and other Latin-1/Extended ranges.
  const LETTER = 'A-Za-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u024F\\u1E00-\\u1EFF';
  const TOKEN = new RegExp(`[${LETTER}]+(?:['’‘\\-‐‑–][${LETTER}]+)*`, 'g');
  const TOKEN_ONLY = new RegExp(`^[${LETTER}]+(?:['\\-][${LETTER}]+)*$`, 'u');
  const MAX_WORD = 64, MAX_SELECTION = 120;

  function normalizeWord(input) {
    if (typeof input !== 'string') return '';
    const raw = input.trim();
    if (!raw || raw.length > MAX_WORD + 3) return '';
    // Identifiers, paths and markup are not dictionary words.
    if (/[0-9/\\<>{}[\]()`="|]/.test(raw)) return '';
    const word = raw
      .replace(/[’‘]/g, "'")
      .replace(/[‐‑–]/g, '-')
      .replace(/^[“”"'‘’(\[]+/, '')
      .replace(/[“”"'‘’)\].,;:!?]+$/, '')
      .toLowerCase();
    if (!word || word.length > MAX_WORD) return '';
    if (!TOKEN_ONLY.test(word)) return '';
    return word;
  }
  // Dictionary shards are ASCII, so accented words are looked up folded: café -> cafe.
  // 2-5 word phrases (with the same letter rules). Used for offline phrase lookup.
  function normalizePhrase(input) {
    if (typeof input !== 'string') return '';
    let value = input.trim().toLowerCase()
      .replace(/[’‘]/g, "'").replace(/[‐‑–]/g, '-')
      .replace(/^[^a-z]+|[^a-z]+$/g, '')
      .replace(/\s+/g, ' ');
    if (!value || value.length > 48) return '';
    const words = value.split(' ');
    if (words.length < 2 || words.length > 5) return '';
    return words.every(word => /^[a-z]+(?:['-][a-z]+)*$/.test(word)) ? value : '';
  }
  const normalizeQuery = input => normalizeWord(input) || normalizePhrase(input);
  function compareVersions(a, b) {
    const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      const d = (pa[i] || 0) - (pb[i] || 0);
      if (d) return d > 0 ? 1 : -1;
    }
    return 0;
  }
  function asciiFold(word) {
    return String(word || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  }
  function wordAt(text, offset) {
    if (typeof text !== 'string' || offset < 0 || offset >= text.length) return null;
    const tokens = new RegExp(TOKEN.source, 'g');
    let match;
    while ((match = tokens.exec(text))) {
      if (offset >= match.index && offset < match.index + match[0].length) {
        const word = normalizeWord(match[0]);
        // Keep the original spelling: "Haorong" must not be shown as "haorong".
        return word ? { word, raw: match[0], start: match.index, end: match.index + match[0].length } : null;
      }
    }
    return null;
  }
  /* Turn a browser selection into one dictionary query.
     One word: that word. Several words: the first word, and how many were selected,
     so the popup can say so instead of silently doing nothing. */
  function selectionQuery(text) {
    if (typeof text !== 'string') return null;
    const clean = text.replace(/\s+/g, ' ').trim().slice(0, MAX_SELECTION);
    if (!clean) return null;
    const tokens = clean.match(new RegExp(TOKEN.source, 'g')) || [];
    if (!tokens.length) return null;
    const first = normalizeWord(tokens[0]);
    if (!first) return null;
    return { word: first, raw: tokens[0], count: tokens.length, text: clean };
  }
  // A leading capital letter on the clicked token suggests a name, not a dictionary word.
  function isProperNoun(raw) {
    return typeof raw === 'string' && /^[^\W\d_]/u.test(raw) && raw[0] === raw[0].toUpperCase() && raw[0] !== raw[0].toLowerCase();
  }
  function isTap(start, end, limits) {
    if (!start || !end || start.cancelled || start.moved || start.multi) return false;
    const maxMs = Number(limits?.maxMs) || 420;
    const maxPx = Number(limits?.maxPx) || 9;
    const elapsed = end.time - start.time;
    return elapsed >= 0 && elapsed <= maxMs && start.pointerId === end.pointerId &&
      Math.hypot(end.x - start.x, end.y - start.y) <= maxPx &&
      Math.abs((end.scrollY || 0) - (start.scrollY || 0)) <= 2 &&
      Math.abs((end.scrollX || 0) - (start.scrollX || 0)) <= 2;
  }
  function cleanSettings(input) {
    return {
      mode: ['auto', 'offline', 'online', 'both'].includes(input?.mode) ? input.mode : 'auto',
      debug: input?.debug === true,
      linkWords: input?.linkWords === true,
      testCard: input?.testCard === true,
      defaultDictionary: ['youdao', 'freeDictionary', 'wiktionary', 'ecdict'].includes(input?.defaultDictionary)
        ? input.defaultDictionary : 'youdao',
      displayMode: input?.displayMode === 'detailed' ? 'detailed' : 'brief',
      theme: input?.theme === 'classic' ? 'classic' : 'dark',
      voiceSource: input?.voiceSource === 'local' ? 'local' : 'online',
      selectionMode: input?.selectionMode === 'manual' ? 'manual' : 'auto',
      selectionDelay: Math.min(1500, Math.max(300, Number.isFinite(Number(input?.selectionDelay)) ? Number(input.selectionDelay) : 500)),
      translateSelection: input?.translateSelection !== false,
      targetLang: typeof input?.targetLang === 'string' && input.targetLang ? input.targetLang : 'zh-CN',
      dictionarySources: Array.isArray(input?.dictionarySources)
        ? DICT_SOURCES.filter(id => input.dictionarySources.includes(id))
        : DICT_SOURCES.slice(),
      merriamKey: typeof input?.merriamKey === 'string' ? input.merriamKey : '',
      collinsKey: typeof input?.collinsKey === 'string' ? input.collinsKey : '',
      voiceUK: typeof input?.voiceUK === 'string' ? input.voiceUK : '',
      voiceUS: typeof input?.voiceUS === 'string' ? input.voiceUS : '',
      rate: cleanRate(input?.rate)
    };
  }
  // 'both' compares offline and online, so it shards like the offline path.
  function shardKey(word) {
    const folded = asciiFold(word);
    return (folded.slice(0, 2) + '_').slice(0, 2).replace(/[^a-z]/g, '_');
  }
  function placePopup(anchor, viewport, size) {
    const pad = 8;
    const vx = viewport.left || 0, vy = viewport.top || 0;
    const width = Math.min(size.width, Math.max(1, viewport.width - pad * 2));
    const maxHeight = Math.min(size.height, Math.max(1, viewport.height - pad * 2));
    const left = Math.max(vx + pad, Math.min(anchor.left, vx + viewport.width - width - pad));
    let top = anchor.bottom + pad;
    if (top + maxHeight > vy + viewport.height - pad) top = anchor.top - maxHeight - pad;
    top = Math.max(vy + pad, Math.min(top, vy + viewport.height - maxHeight - pad));
    return { left, top, width, maxHeight };
  }
  return Object.freeze({
    DEFAULT_SETTINGS, normalizeWord, normalizePhrase, normalizeQuery, compareVersions, asciiFold, wordAt, selectionQuery, isProperNoun, isTap,
    cleanSettings, cleanRate, shardKey, placePopup
  });
});
