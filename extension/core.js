/* Shared pure logic. No DOM, network, or browser dependencies. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.WordTapCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const DEFAULT_SETTINGS = Object.freeze({ mode: 'auto' });
  function normalizeWord(input) {
    if (typeof input !== 'string') return '';
    const word = input.trim().replace(/[’‘]/g, "'").replace(/[‐‑–]/g, '-').toLowerCase();
    return word.length <= 64 && /^[a-z]+(?:['-][a-z]+)*$/.test(word) ? word : '';
  }
  function wordAt(text, offset) {
    if (typeof text !== 'string' || offset < 0 || offset >= text.length) return null;
    const tokens = /[A-Za-z]+(?:['’‘\-‐‑–][A-Za-z]+)*/g;
    let match;
    while ((match = tokens.exec(text))) {
      if (offset >= match.index && offset < match.index + match[0].length) {
        const word = normalizeWord(match[0]);
        return word ? { word, start: match.index, end: match.index + match[0].length } : null;
      }
    }
    return null;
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
    return { mode: ['auto', 'offline', 'online'].includes(input?.mode) ? input.mode : 'auto' };
  }
  function shardKey(word) {
    return (word.slice(0, 2) + '_').slice(0, 2).replace(/[^a-z]/g, '_');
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
  return Object.freeze({ DEFAULT_SETTINGS, normalizeWord, wordAt, isTap, cleanSettings, shardKey, placePopup, parseOnline });
});
