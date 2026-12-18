/* Selection translation with a single render entry.
   The browser may not report handle drags, so the card never follows the range:
   it lives in a fixed bottom safe area, and only its own buttons take touches.
   Every range change bumps a version; stale translations can never win. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.WordTapSelection = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const MAX_CHARS = 5000;
  const STABLE_MS = 300;      // range must stop changing for this long
  const POLL_MS = 150;
  const WORD_RE = /^[A-Za-z\u00C0-\u024F]+(?:['’-][A-Za-z\u00C0-\u024F]+)*[,.;:!?]*$/;

  function classify(text) {
    const value = String(text || '').replace(/\s+/g, ' ').trim();
    if (!value) return { kind: 'empty', text: '' };
    const words = value.split(' ').filter(Boolean);
    if (value.length > MAX_CHARS) return { kind: 'too-long', text: value, length: value.length };
    if (words.length === 1 && WORD_RE.test(words[0])) return { kind: 'word', text: value };
    if (words.length <= 4 && !/[.!?]$/.test(value)) return { kind: 'phrase', text: value };
    return value.length > 300 ? { kind: 'paragraph', text: value } : { kind: 'sentence', text: value };
  }

  function createSelectionTranslator(options) {
    const o = options || {};
    const doc = o.document || document;
    const win = o.window || window;
    const getSettings = o.getSettings || (() => ({}));
    const translate = o.translate || (async () => ({ status: 'error', message: '未配置翻译' }));
    const lookupWord = o.lookupWord || (() => {});
    const getSites = o.getTranslateSites || (() => []);
    const openTranslate = o.openTranslate || (() => {});

    const host = doc.createElement('div');
    host.id = 'wordtap-selection-card';
    host.setAttribute('data-wordtap-ignore', '');
    const shadow = host.attachShadow({ mode: 'closed' });
    const style = doc.createElement('style');
    style.textContent = `
      :host{color-scheme:light dark}
      *{box-sizing:border-box}
      .card.dark{background:#0f1e33;color:#e9f0fb;border-color:#22334d;box-shadow:0 8px 24px #0008}
      .card.dark .head,.card.dark .orig{color:#93a3ba}
      .card.dark button{background:#16263c;border-color:#2c3d5b;color:#dbe7ff}
      .card{position:fixed;left:50%;transform:translateX(-50%);bottom:8px;width:min(420px,calc(100vw - 16px));z-index:2147483646;pointer-events:auto;
        font:14px/1.5 system-ui,-apple-system,"Noto Sans",sans-serif;background:#fff;color:#192840;
        border:1px solid #cfd9ed;border-radius:12px;box-shadow:0 8px 24px #15234230;
        padding:8px 10px;max-height:28vh;overflow:auto}
      .card.compact{padding:6px 10px;max-height:none}
      .head{font-size:11px;color:#5b6c87;margin-bottom:2px}
      .orig{font-size:12px;color:#5a6a80;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-bottom:4px}
      .out{font-size:15px;white-space:pre-wrap;overflow-wrap:anywhere}
      .row{display:flex;gap:6px;flex-wrap:wrap;margin-top:6px}
      button{border:1px solid #d6e0f2;background:#f6f9ff;color:#28406d;border-radius:8px;padding:5px 9px;
        min-height:34px;font:600 12px system-ui;cursor:pointer}
      @media (prefers-color-scheme:dark){
        .card{background:#151f31;color:#eaf1ff;border-color:#26344c}
        .head,.orig{color:#93a3ba}
        button{background:#1b2740;border-color:#2c3d5b;color:#dbe7ff}
      }`;
    shadow.append(style);
    (doc.body || doc.documentElement).append(host);

    let version = 0;            // bumps on every observable range change
    let requestVersion = 0;     // which version the in-flight translation belongs to
    let lastKey = '';
    let stableTimer = 0;
    let card = null;

    function snapshot() {
      const sel = win.getSelection();
      if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
      const text = sel.toString().replace(/\s+/g, ' ').trim();
      if (!text) return null;
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      if (!rect || (!rect.width && !rect.height)) return null;
      return { text, rect, version };
    }
    function keyOf(s) {
      return [s.text, Math.round(s.rect.top), Math.round(s.rect.left),
        Math.round(s.rect.width), Math.round(s.rect.height)].join('|');
    }

    /* The only place a card is created, updated or removed. */
    function renderSelectionPanel(state) {
      if (state === null) {
        if (card) { card.remove(); card = null; }
        return;
      }
      if (!card) {
        card = doc.createElement('section');
        card.className = 'card';
        card.setAttribute('role', 'dialog');
        card.setAttribute('aria-label', '划词翻译');
        card.innerHTML = '<div class="head"></div><div class="orig"></div><div class="out"></div><div class="row"></div>';
        shadow.append(card);
      }
      card.classList.toggle('compact', state.compact === true);
      card.classList.toggle('dark', ((getSettings() || {}).theme || 'dark') !== 'classic');
      card.querySelector('.head').textContent = state.head || '';
      card.querySelector('.orig').textContent = state.text || '';
      const out = card.querySelector('.out');
      out.textContent = state.output || '';
      out.style.display = state.output ? '' : 'none';
      const row = card.querySelector('.row');
      row.replaceChildren();
      const add = (label, fn) => {
        const b = doc.createElement('button');
        b.type = 'button';
        b.textContent = label;
        b.addEventListener('click', fn);
        row.append(b);
      };
      if (state.retry) add('重试', state.retry);
      if (state.kind === 'too-long') add('缩短选区', () => renderSelectionPanel(null));
      if (state.showTranslate && translate) add('翻译', () => startTranslation(state.snap));
      if (state.snap) {
        add('查词', () => { const m = String(state.snap.text).match(/[A-Za-z\u00C0-\u024F][A-Za-z\u00C0-\u024F'’-]*/); if (m) lookupWord(m[0], state.snap.rect); });
        for (const site of getSites()) add(site.label, () => openTranslate(site.id, state.snap.text));
      }
      add('关闭', () => renderSelectionPanel(null));
    }

    function startTranslation(snap) {
      const v = ++requestVersion;
      renderSelectionPanel({ head: kindLabel(snap), text: snap.text, output: '正在翻译…', compact: true, snap });
      Promise.resolve(translate(snap.text)).then(result => {
        if (v !== requestVersion) return;             // a newer range won
        if (!result || result.status !== 'ok') throw new Error(result?.message || '翻译失败');
        renderSelectionPanel({ head: kindLabel(snap), text: snap.text, output: result.text, snap });
      }).catch(error => {
        if (v !== requestVersion) return;
        renderSelectionPanel({ head: kindLabel(snap), text: snap.text, output: error.message, snap,
          retry: () => startTranslation(snap) });
      });
    }
    function kindLabel(snap) {
      const info = classify(snap.text);
      return info.kind === 'phrase' ? '短语' : info.kind === 'sentence' ? '句子' : info.kind === 'paragraph' ? '段落' : '选区';
    }

    function evaluate() {
      const snap = snapshot();
      if (!snap) { renderSelectionPanel(null); lastKey = ''; return; }
      const key = keyOf(snap);
      lastKey = key;
      const info = classify(snap.text);
      if (info.kind === 'too-long') {
        renderSelectionPanel({ head: '选区太长', text: info.text.slice(0, 120) + '…',
          output: `选中 ${info.length} 个字符，超过上限 ${MAX_CHARS}，请缩短选区。`, kind: 'too-long', snap });
        return;
      }
      if ((getSettings() || {}).selectionMode === 'manual') {
        renderSelectionPanel({ head: kindLabel(snap), text: snap.text, snap, showTranslate: true });
        return;
      }
      startTranslation(snap);
    }
    function schedule() {
      clearTimeout(stableTimer);
      stableTimer = setTimeout(evaluate, STABLE_MS);
    }
    function onSelectionChange() {
      version += 1;
      requestVersion = version;      // invalidate anything in flight
      clearTimeout(stableTimer);
      stableTimer = setTimeout(evaluate, STABLE_MS);
    }

    let lastSeenKey = '';
    const poll = setInterval(() => {
      const snap = snapshot();
      if (!snap) { if (card) { renderSelectionPanel(null); lastKey = ''; lastSeenKey = ''; } return; }
      const key = keyOf(snap);
      if (key !== lastSeenKey) { lastSeenKey = key; onSelectionChange(); }
    }, POLL_MS);

    doc.addEventListener('selectionchange', onSelectionChange, { passive: true });
    return {
      destroy() {
        clearInterval(poll); clearTimeout(stableTimer); renderSelectionPanel(null);
        doc.removeEventListener('selectionchange', onSelectionChange);
        host.remove();
      },
      clear: () => renderSelectionPanel(null),
      handleSelection: evaluate,
      get state() { return { version, lastKey, hasCard: Boolean(card) }; }
    };
  }
  return { createSelectionTranslator, classify, MAX_CHARS, STABLE_MS };
});
