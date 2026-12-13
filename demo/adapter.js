/* Local demo only: a browser-API adapter, never shipped inside the installable extension.
   It mirrors the shipped layout: the page owns the dictionary engine, the
   background (if any) is only used for settings and the optional online lookup. */
(function () {
  'use strict';
  const savedMode = localStorage.getItem('wordtap-demo-mode');
  const store = { settings: { mode: savedMode || 'offline' }, onlineCache: {} };
  const listeners = [];
  const state = { lookups: [], online: [], messages: [], delays: {}, overrides: {}, shadow: null, results: [], engine: null };
  window.__wordtapDemo = state;
  // ?background=dead reproduces a browser that never starts the extension worker (the Kiwi failure).
  const backgroundDead = new URLSearchParams(location.search).get('background') === 'dead';
  // Expose the closed popup to this test fixture only; the production extension keeps it closed.
  const originalAttach = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function (options) {
    const shadow = originalAttach.call(this, options);
    if (this.id === 'wordtap-dictionary-popup') {
      state.shadow = shadow;
    }
    if (this.id === 'wordtap-selection-card') {
      state.selectionShadow = shadow;
    }
    return shadow;
  };

  async function fetchOnline(word) {
    state.online.push(word);
    // The real extension asks the background (no CORS); this demo runs in the page,
    // where Youdao has no CORS headers, so the failure is reported honestly.
    return WordTapOnline.youdaoLookup(word);
  }

  // The content script builds its own engine at load time; wrap the factory so the
  // checks can still count lookups and inject delays or canned answers.
  const createEngine = WordTapEngine.createEngine;
  WordTapEngine.createEngine = deps => {
    // Let the caller's online path win: the content script must go through its
    // background probe, not a page-level fetch that would only fail with CORS.
    const base = createEngine(Object.assign({ fetchOnline }, deps));
    const wrap = {
      lookup(input, options) {
        const word = String(input).toLowerCase();
        state.lookups.push({ word, online: options?.online === true });
        const answer = state.overrides[word] || base.lookup(input, options);
        return Promise.resolve(answer).then(result => new Promise(resolve => setTimeout(() => resolve(result), state.delays[word] || 0)));
      }
    };
    if (!state.engine) state.engine = wrap;
    return wrap;
  };

  state.setMode = mode => {
    const oldValue = store.settings;
    store.settings = WordTapCore.cleanSettings({ mode });
    localStorage.setItem('wordtap-demo-mode', store.settings.mode);
    listeners.forEach(listener => listener({ settings: { oldValue, newValue: store.settings } }, 'local'));
  };

  window.chrome = {
    runtime: {
      lastError: undefined,
      getURL: path => new URL('../extension/' + path, location.href).href,
      sendMessage(message, callback) {
        state.messages.push({ type: message.type, word: message.word });
        if (message.type === 'wordtap:ping') {
          if (backgroundDead) {
            window.chrome.runtime.lastError = { message: 'Could not establish connection. Receiving end does not exist.' };
            setTimeout(() => { try { callback && callback(undefined); } finally { window.chrome.runtime.lastError = undefined; } }, 20);
          } else setTimeout(() => callback({ ok: true, version: 'demo', uptimeMs: 1000 }), 0);
          return;
        }
        if (backgroundDead) {
          window.chrome.runtime.lastError = { message: 'Could not establish connection. Receiving end does not exist.' };
          setTimeout(() => {
            try { callback && callback(undefined); } finally { window.chrome.runtime.lastError = undefined; }
          }, 20);
          return;
        }
        if (message.type === 'wordtap:settings') {
          document.getElementById('demo-mode').scrollIntoView({ block: 'center' });
          callback({ ok: true }); return;
        }
        if (message.type === 'wordtap:dict' || message.type === 'wordtap:translate') {
          if (backgroundDead) {
            window.chrome.runtime.lastError = { message: 'Could not establish connection. Receiving end does not exist.' };
            setTimeout(() => { try { callback && callback(undefined); } finally { window.chrome.runtime.lastError = undefined; } }, 20);
            return;
          }
          callback(message.type === 'wordtap:dict'
            ? { status: 'ok', results: [] }
            : { status: 'error', message: '演示页不提供在线翻译' });
          return;
        }
        if (message.type === 'wordtap:online') {
          fetchOnline(message.word).then(json => callback(json), error => callback({ status: 'error', message: error.message }));
          return;
        }
        // Offline lookups never reach this point in the shipped layout.
        state.lookups.push({ word: message.word, online: message.online === true });
        Promise.resolve(state.engine.lookup(message.word, { online: message.online === true })).then(result => callback(result));
      }
    },
    storage: {
      local: {
        get(keys, callback) {
          const list = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys || {});
          const out = {};
          list.forEach(key => { if (key in store) out[key] = store[key]; });
          setTimeout(() => callback(out), 0);
        },
        set(values, callback) {
          Object.assign(store, values);
          const changes = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { newValue: value }]));
          listeners.forEach(listener => listener(changes, 'local'));
          setTimeout(() => callback && callback(), 0);
        }
      },
      onChanged: { addListener: listener => listeners.push(listener) }
    }
  };
  const selector = document.getElementById('demo-mode');
  selector.value = store.settings.mode;
  selector.addEventListener('change', () => state.setMode(selector.value));
  document.getElementById('page-button').addEventListener('click', () => {
    document.getElementById('button-status').textContent = '原网页按钮正常响应';
  });
})();
