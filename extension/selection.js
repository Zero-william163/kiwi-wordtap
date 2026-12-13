/* Native selection helper. It only reads the browser's own selection: no custom
   handles, no preventDefault, no clearing the range, no network requests.
   Word selections open the normal dictionary popup; longer selections show a card
   with the original text and links to public translation *websites*. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.WordTapSelection = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const MAX_CHARS = 5000;
  const DEFAULT_DELAY = 500;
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
    const opts = options || {};
    const doc = opts.document || document;
    const win = opts.window || window;
    const getSettings = opts.getSettings || (() => ({}));
    const getTranslateSites = opts.getTranslateSites || (() => []);
    const openTranslate = opts.openTranslate || (() => {});
    const lookupWord = opts.lookupWord || (() => {});
    const host = doc.createElement('div');
    host.id = 'wordtap-selection-card';
    host.setAttribute('data-wordtap-ignore', '');
    const shadow = host.attachShadow({ mode: 'closed' });
    let timer = 0, lastText = '', lastRect = null;

    const style = doc.createElement('style');
    style.textContent = `
      :host{color-scheme:light dark}
      *{box-sizing:border-box}
      .card{position:fixed;z-index:2147483646;pointer-events:auto;font:14px/1.55 system-ui,-apple-system,"Noto Sans",sans-serif;
        background:#fff;color:#192840;border:1px solid #cfd9ed;border-radius:12px;box-shadow:0 8px 28px #15234230;
        padding:10px 12px;max-width:calc(100vw - 16px);max-height:46vh;overflow:auto}
      .head{font-size:12px;color:#5b6c87;margin-bottom:4px}
      .original{margin:0 0 8px;color:#3b4a63;font-size:13px;white-space:pre-wrap;max-height:4.6em;overflow:auto}
      .hint{font-size:12px;color:#7a879e;margin:0 0 8px}
      .links{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px}
      button{border:1px solid #d6e0f2;background:#f6f9ff;color:#28406d;border-radius:8px;padding:8px 11px;min-height:40px;
        font:600 13px system-ui;cursor:pointer}
      button:hover{background:#eaf1ff}
      .actions{display:flex;gap:6px;flex-wrap:wrap;border-top:1px solid #e6ecf7;padding-top:8px}
      @media (prefers-color-scheme:dark){
        .card{background:#151f31;color:#eaf1ff;border-color:#26344c}
        .head,.hint{color:#93a3ba}.original{color:#bccbe0}
        button{background:#1b2740;border-color:#2c3d5b;color:#dbe7ff}
        .actions{border-top-color:#26344c}
      }`;
    shadow.append(style);

    function selectionNow() {
      const selection = win.getSelection();
      if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
      const text = selection.toString().replace(/\s+/g, ' ').trim();
      if (!text) return null;
      const rect = selection.getRangeAt(0).getBoundingClientRect();
      return { text, rect };
    }
    function place(node, rect) {
      const pad = 8;
      const width = Math.min(370, win.innerWidth - pad * 2);
      node.style.width = width + 'px';
      const height = node.offsetHeight || 140;
      // Sit below the selection, but flip above when the selection is near the bottom,
      // so the native handles at the edges are never covered.
      let top = rect.bottom + 16;
      if (top + height > win.innerHeight - pad) top = Math.max(pad, rect.top - height - 16);
      let left = Math.min(rect.left, win.innerWidth - width - pad);
      node.style.left = Math.max(pad, left) + 'px';
      node.style.top = Math.max(pad, top) + 'px';
    }
    function clear() {
      clearTimeout(timer);
      shadow.querySelectorAll('.card').forEach(node => node.remove());
      lastText = '';
    }
    function copy(text) {
      try { win.navigator.clipboard.writeText(text); } catch (_) {}
    }
    function firstWord(text) {
      const match = String(text || '').match(/[A-Za-z\u00C0-\u024F][A-Za-z\u00C0-\u024F'’-]*/);
      return match ? match[0] : '';
    }
    function build(state) {
      const card = doc.createElement('section');
      card.className = 'card';
      card.setAttribute('role', 'dialog');
      card.setAttribute('aria-label', '划词');
      const head = doc.createElement('div');
      head.className = 'head';
      head.textContent = state.kind === 'phrase' ? '短语' : state.kind === 'sentence' ? '句子'
        : state.kind === 'paragraph' ? '段落' : '选区';
      const original = doc.createElement('div');
      original.className = 'original';
      original.textContent = state.text.length > 400 ? state.text.slice(0, 400) + '…' : state.text;
      const hint = doc.createElement('p');
      hint.className = 'hint';
      hint.textContent = state.notice || '插件不调用翻译接口；点下面的网站打开翻译页面（选中内容已复制）。';
      const links = doc.createElement('div');
      links.className = 'links';
      for (const site of getTranslateSites()) {
        const button = doc.createElement('button');
        button.type = 'button';
        button.textContent = site.label;
        button.addEventListener('click', () => {
          copy(state.text);
          openTranslate(site.id, state.text);
        });
        links.append(button);
      }
      const actions = doc.createElement('div');
      actions.className = 'actions';
      const make = (label, handle) => {
        const button = doc.createElement('button');
        button.type = 'button';
        button.textContent = label;
        button.addEventListener('click', handle);
        return button;
      };
      actions.append(
        make('复制原文', () => copy(state.text)),
        make('查词', () => { const word = firstWord(state.text); if (word) lookupWord(word, state.rect); }),
        make('关闭', clear)
      );
      card.append(head, original, hint, links, actions);
      return card;
    }
    function show(state) {
      const previous = shadow.querySelector('.card');
      const node = build(state);
      if (previous) previous.remove();
      shadow.append(node);
      place(node, state.rect);
    }
    function handleSelection() {
      const current = selectionNow();
      if (!current) { clear(); return; }
      const { text, rect } = current;
      lastRect = rect;
      if (text === lastText) { reposition(); return; }
      lastText = text;
      const info = classify(text);
      if (info.kind === 'too-long') {
        show({ kind: 'too-long', text: text.slice(0, 300) + '…', rect,
          notice: `选中了 ${info.length} 个字符，超过上限 ${MAX_CHARS}。请缩短选区，或分段打开翻译网站。` });
        return;
      }
      if (info.kind === 'word') {
        clear();
        lookupWord(info.text, rect);
        return;
      }
      show({ kind: info.kind, text: info.text, rect });
    }
    function reposition() {
      const card = shadow.querySelector('.card');
      const current = selectionNow();
      if (!card || !current) return;
      place(card, current.rect);
    }
    function schedule(delay) {
      clearTimeout(timer);
      timer = setTimeout(handleSelection, typeof delay === 'number' ? delay : DEFAULT_DELAY);
    }
    function onSelectionChange() { schedule(getSettings()?.selectionDelay || DEFAULT_DELAY); }
    function onScroll() {
      if (!shadow.querySelector('.card')) return;
      reposition();
    }
    function onPointerDown(event) {
      if (event.composedPath().includes(host)) return;
      // A tap outside the card while a selection exists is the page's own business.
    }
    doc.addEventListener('selectionchange', onSelectionChange, { passive: true });
    win.addEventListener('scroll', onScroll, { passive: true, capture: true });
    win.addEventListener('resize', onScroll, { passive: true });
    doc.addEventListener('pointerdown', onPointerDown, { capture: true, passive: true });
    (doc.body || doc.documentElement).append(host);

    return {
      destroy() {
        clear();
        doc.removeEventListener('selectionchange', onSelectionChange);
        win.removeEventListener('scroll', onScroll, { capture: true });
        win.removeEventListener('resize', onScroll);
        doc.removeEventListener('pointerdown', onPointerDown, { capture: true });
        host.remove();
      },
      clear,
      handleSelection,
      get current() { return { lastText, lastRect }; }
    };
  }

  return { createSelectionTranslator, classify, MAX_CHARS, DEFAULT_DELAY };
});
