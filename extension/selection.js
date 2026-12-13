/* Native selection translation. It only reads the browser's own selection:
   it never creates handles, never calls preventDefault, and never clears the range.
   Dragging a handle fires many selectionchange events, so requests are debounced
   and guarded by a request id so an old answer can never replace a newer one. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.WordTapSelection = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const MAX_CHARS = 5000;
  const DEFAULT_DELAY = 900;

  function classify(text) {
    const value = String(text || '').replace(/\s+/g, ' ').trim();
    if (!value) return { kind: 'empty', text: '' };
    const words = value.split(' ').filter(Boolean);
    // A tap-selected word often drags a comma or full stop along with it.
    const isWord = words.length === 1 &&
      /^[A-Za-z\u00C0-\u024F]+(?:['’-][A-Za-z\u00C0-\u024F]+)*[,.;:!?]*$/.test(words[0]);
    if (value.length > MAX_CHARS) return { kind: 'too-long', text: value, length: value.length };
    if (isWord) return { kind: 'word', text: value };
    if (words.length <= 4 && !/[.!?]$/.test(value)) return { kind: 'phrase', text: value };
    return { kind: 'sentence', text: value };
  }

  function createSelectionTranslator(options) {
    const opts = options || {};
    const doc = opts.document || document;
    const win = opts.window || window;
    const translate = opts.translate;
    const lookupWord = opts.lookupWord;
    const getSettings = opts.getSettings || (() => ({}));
    const host = doc.createElement('div');
    host.id = 'wordtap-selection-card';
    host.setAttribute('data-wordtap-ignore', '');
    const shadow = host.attachShadow({ mode: 'closed' });
    let timer = 0, requestId = 0, lastText = '', mode = '', current = null, anchorRect = null;
    let lastSelection = '';

    const style = doc.createElement('style');
    style.textContent = `
      :host{color-scheme:light dark}
      *{box-sizing:border-box}
      .card,.bar{position:fixed;z-index:2147483646;pointer-events:auto;font:14px/1.55 system-ui,-apple-system,"Noto Sans",sans-serif;
        background:#fff;color:#192840;border:1px solid #cfd9ed;border-radius:12px;box-shadow:0 8px 28px #15234230;
        padding:10px 12px;max-width:calc(100vw - 16px);overflow:auto;max-height:46vh}
      .bar{display:flex;gap:6px;padding:6px}
      button{border:1px solid #d6e0f2;background:#f6f9ff;color:#28406d;border-radius:8px;padding:7px 11px;min-height:40px;
        font:600 13px system-ui;cursor:pointer}
      button:hover{background:#eaf1ff}
      .head{font-size:12px;color:#5b6c87;margin-bottom:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:300px}
      .original{margin:0 0 6px;color:#4a5a74;font-size:13px;white-space:pre-wrap;max-height:3.2em;overflow:auto}
      .translated{font-size:16px;white-space:pre-wrap;overflow-wrap:anywhere}
      .actions{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;border-top:1px solid #e6ecf7;padding-top:8px}
      .notice{font-size:12px;color:#7a879e;margin-top:6px;white-space:pre-wrap}
      @media (prefers-color-scheme:dark){
        .card,.bar{background:#151f31;color:#eaf1ff;border-color:#26344c}
        .original{color:#a9b8cf}.head{color:#93a3ba}.notice{color:#93a3ba}
        button{background:#1b2740;border-color:#2c3d5b;color:#dbe7ff}
        .actions{border-top-color:#26344c}
      }`;
    shadow.append(style);

    function currentSelection() {
      const selection = win.getSelection();
      if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
      const text = selection.toString().replace(/\s+/g, ' ').trim();
      if (!text) return null;
      const range = selection.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      return { text, rect, range };
    }
    function place(node, rect) {
      const pad = 8;
      const width = Math.min(370, win.innerWidth - pad * 2);
      node.style.width = width + 'px';
      const height = node.offsetHeight || 120;
      // Prefer below the selection, but never cover the native handles at the ends.
      let top = rect.bottom + 14;
      if (top + height > win.innerHeight - pad) top = Math.max(pad, rect.top - height - 14);
      let left = rect.left;
      if (left + width > win.innerWidth - pad) left = win.innerWidth - width - pad;
      left = Math.max(pad, left);
      node.style.left = left + 'px';
      node.style.top = Math.max(pad, top) + 'px';
    }
    function clear() {
      requestId += 1;
      clearTimeout(timer);
      shadow.querySelectorAll('.card,.bar').forEach(node => node.remove());
      lastText = '';
    }
    function outsideSelection(event) {
      return event.composedPath().includes(host);
    }
    function copy(text) {
      try { win.navigator.clipboard.writeText(text); } catch (_) {}
    }
    function buildCard(state) {
      const card = doc.createElement('section');
      card.className = 'card';
      card.setAttribute('role', 'dialog');
      card.setAttribute('aria-label', '划词翻译');
      const head = doc.createElement('div');
      head.className = 'head';
      head.textContent = state.kind === 'word' ? '单词' : state.kind === 'phrase' ? '短语' : '选区翻译';
      const original = doc.createElement('div');
      original.className = 'original';
      original.textContent = state.text;
      const body = doc.createElement('div');
      body.className = state.translated ? 'translated' : 'notice';
      body.textContent = state.translated || state.notice || '';
      const actions = doc.createElement('div');
      actions.className = 'actions';
      const make = (label, handler) => {
        const button = doc.createElement('button');
        button.type = 'button';
        button.textContent = label;
        button.addEventListener('click', handler);
        return button;
      };
      if (state.retry) actions.append(make('重试', state.retry));
      actions.append(make('查词', () => { const word = firstWord(state.text); if (word) lookupWord(word, state.rect); }));
      actions.append(make('复制原文', () => copy(state.text)));
      if (state.translated) actions.append(make('复制译文', () => copy(state.translated)));
      actions.append(make('关闭', clear));
      card.append(head, original, body, actions);
      return card;
    }
    function buildBar(state) {
      const bar = doc.createElement('div');
      bar.className = 'bar';
      bar.setAttribute('role', 'toolbar');
      const make = (label, handler) => {
        const button = doc.createElement('button');
        button.type = 'button';
        button.textContent = label;
        button.addEventListener('click', handler);
        return button;
      };
      bar.append(make('翻译', () => runTranslate(state)), make('查词', () => {
        const word = firstWord(state.text);
        if (word) lookupWord(word, state.rect);
      }), make('复制', () => copy(state.text)), make('关闭', clear));
      return bar;
    }
    function firstWord(text) {
      const match = String(text || '').match(/[A-Za-z\u00C0-\u024F][A-Za-z\u00C0-\u024F'’-]*/);
      return match ? match[0] : '';
    }
    function show(state) {
      const previous = shadow.querySelector('.card,.bar');
      const node = state.mode === 'manual' ? buildBar(state) : buildCard(state);
      if (previous) previous.remove();
      shadow.append(node);
      if (state.rect) place(node, state.rect);
    }
    function runTranslate(state) {
      const id = ++requestId;
      show({ mode: 'auto', kind: state.kind, text: state.text, notice: '正在翻译…', rect: state.rect });
      Promise.resolve(translate(state.text)).then(result => {
        if (id !== requestId) return;                    // a newer selection won
        if (result.status !== 'ok') throw new Error(result.message || '翻译失败');
        show({ mode: 'auto', kind: state.kind, text: state.text, translated: result.text, rect: state.rect });
      }).catch(error => {
        if (id !== requestId) return;
        show({ mode: 'auto', kind: state.kind, text: state.text, notice: error.message || '翻译失败',
          retry: () => runTranslate(state), rect: state.rect });
      });
    }
    function handleSelection() {
      const selection = currentSelection();
      if (!selection) { clear(); return; }
      const { text, rect } = selection;
      if (text === lastText) { anchorRect = rect; return; }
      lastText = text;
      anchorRect = rect;
      const settings = getSettings() || {};
      const info = classify(text);
      if (info.kind === 'too-long') {
        show({ mode: 'auto', kind: 'too-long', text: text.slice(0, 200) + '…',
          notice: `选中了 ${info.length} 个字符，超过上限 ${MAX_CHARS}。请缩短选区，或分段翻译。`, rect });
        return;
      }
      if (info.kind === 'word') {
        clear();
        if (settings.translateSelection !== false) lookupWord(info.text);
        return;
      }
      if (settings.selectionMode === 'manual') {
        show({ mode: 'manual', kind: info.kind, text: info.text, rect });
        return;
      }
      runTranslate({ kind: info.kind, text: info.text, rect });
    }
    function schedule(delay) {
      clearTimeout(timer);
      timer = setTimeout(handleSelection, typeof delay === 'number' ? delay : DEFAULT_DELAY);
    }

    function onSelectionChange() {
      // While the user is dragging a handle the selection changes many times in a row;
      // each change only restarts the debounce timer.
      schedule(getSettings()?.selectionDelay || DEFAULT_DELAY);
    }
    function onScroll() {
      const selection = currentSelection();
      if (!selection) { clear(); return; }
      const node = shadow.querySelector('.card,.bar');
      if (node) place(node, selection.rect);
    }
    function onPointerDown(event) {
      if (!outsideSelection(event)) return;
      // Tapping inside our own card must not clear it; tapping the page resets state.
      if (host.contains(event.target)) return;
    }
    let lastPolledText = '';
    const poll = setInterval(() => {
      const selection = win.getSelection();
      if (!selection || selection.isCollapsed) {
        lastPolledText = '';
        return;
      }
      const text = selection.toString().replace(/\s+/g, ' ').trim();
      if (text && text !== lastPolledText) {
        lastPolledText = text;
        onSelectionChange();
      }
    }, 350);

    doc.addEventListener('selectionchange', onSelectionChange, { passive: true });
    win.addEventListener('scroll', onScroll, { passive: true, capture: true });
    win.addEventListener('resize', onScroll, { passive: true });
    doc.addEventListener('pointerdown', onPointerDown, { capture: true, passive: true });

    (doc.body || doc.documentElement).append(host);
    return {
      destroy() {
        clear();
        clearInterval(poll);
        doc.removeEventListener('selectionchange', onSelectionChange);
        win.removeEventListener('scroll', onScroll, { capture: true });
        win.removeEventListener('resize', onScroll);
        doc.removeEventListener('pointerdown', onPointerDown, { capture: true });
        host.remove();
      },
      clear,
      // Test seam: run the debounced logic immediately.
      handleSelection,
      get current() { return { lastText, mode, requestId, anchorRect }; }
    };
  }

  return { createSelectionTranslator, classify, MAX_CHARS, DEFAULT_DELAY };
});
