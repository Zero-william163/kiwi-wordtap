/* Shared pure logic. No DOM, network, or browser dependencies. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.WordTapCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const DEFAULT_SETTINGS = Object.freeze({ mode: 'auto', debug: false, linkWords: false });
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
        return word ? { word, start: match.index, end: match.index + match[0].length } : null;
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
    return { word: first, count: tokens.length, text: clean };
  }
  function isTap(start, end) {
    if (!start || !end || start.cancelled || start.moved || start.multi) return false;
    const elapsed = end.time - start.time;
    return elapsed >= 0 && elapsed <= 420 && start.pointerId === end.pointerId &&
      Math.hypot(end.x - start.x, end.y - start.y) <= 9 &&
      Math.abs((end.scrollY || 0) - (start.scrollY || 0)) <= 2 &&
      Math.abs((end.scrollX || 0) - (start.scrollX || 0)) <= 2;
  }
  function cleanSettings(input) {
    return {
      mode: ['auto', 'offline', 'online', 'both'].includes(input?.mode) ? input.mode : 'auto',
      debug: input?.debug === true,
      linkWords: input?.linkWords === true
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
  function decodeEntities(text) {
    const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
    return text.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (match, entity) => {
      if (entity[0] !== '#') return named[entity.toLowerCase()] || match;
      const hex = entity[1].toLowerCase() === 'x';
      const value = parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
      return value > 0 && value <= 0x10ffff && !(value >= 0xd800 && value <= 0xdfff) ? String.fromCodePoint(value) : '';
    });
  }
  function parseOnline(data) {
    const status = Number(data?.responseStatus);
    if (status === 429 || status === 403 || data?.quotaFinished) throw new Error('在线服务今日免费额度已用完，请使用离线词典');
    if (status !== 200) throw new Error('在线服务暂不可用，请稍后重试');
    const raw = data?.responseData?.translatedText;
    if (typeof raw !== 'string' || !raw.trim()) throw new Error('在线未返回释义');
    return { translation: decodeEntities(raw).trim().slice(0, 3000) };
  }
  return Object.freeze({
    DEFAULT_SETTINGS, normalizeWord, asciiFold, wordAt, selectionQuery, isTap,
    cleanSettings, shardKey, placePopup, decodeEntities, parseOnline
  });
});
