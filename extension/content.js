/* Passive point-word interaction: never preventDefault, capture pointers, wrap article words, or lock scrolling. */
(function () {
  'use strict';
  const Core = globalThis.WordTapCore, Engine = globalThis.WordTapEngine;
  const runtime = globalThis.chrome?.runtime;
  if (!Core || !runtime?.getURL) return;
  const HOST_ID = 'wordtap-dictionary-popup';
  if (document.getElementById(HOST_ID)) return;
  const VERSION = runtime.getManifest?.().version || '';
  const BASE_BLOCKED = 'button,input,textarea,select,option,label,summary,video,audio,iframe,canvas,[contenteditable]:not([contenteditable="false"]),[role="button"],[role="link"],[role="textbox"],[role="menuitem"],[data-wordtap-ignore]';
  let gesture = null, sequence = 0, lastWord = '', lastAnchor = null, viewportFrame = 0, lastLookupAt = 0;
  // Remembers when the background proved unreachable, so later lookups skip straight to a direct request.
  let backgroundRetryAt = 0;
  // pointerId -> last seen time. A gesture whose pointerup never reaches the document
  // (element removed mid-touch, cancelled sequence) must not poison later taps.
  const activePointers = new Map();
  const STALE_POINTER_MS = 2500;
  let settings = { mode: 'auto', debug: false, linkWords: false };
  let debugQueue = [], debugTimer = 0;

  function purgeStalePointers() {
    const now = Date.now();
    for (const [id, seen] of activePointers) if (now - seen > STALE_POINTER_MS) activePointers.delete(id);
  }
  function resetPointers() { activePointers.clear(); gesture = null; }

  /* ---------- diagnostics ---------- */
  function log(level, message, extra) {
    const line = `[Translator] ${message}`;
    if (level === 'error') console.error(line, extra ?? ''); else console.log(line, extra ?? '');
    debugQueue.push({ time: Date.now(), level, message: String(message), detail: extra === undefined ? '' : String(extra).slice(0, 300) });
    if (debugQueue.length > 20) debugQueue = debugQueue.slice(-20);
    if (debugTimer) return;
    debugTimer = setTimeout(async () => {
      debugTimer = 0;
      const batch = debugQueue.splice(0, debugQueue.length);
      if (!settings.debug) {
        // Always keep the last error visible in the diagnostics page.
        const errors = batch.filter(item => item.level === 'error');
        if (!errors.length) return;
        try {
          const stored = await storageGet(['debugLog']);
          const ring = (stored.debugLog || []).concat(errors).slice(-40);
          await storageSet({ debugLog: ring });
        } catch (_) {}
        return;
      }
      try {
        const stored = await storageGet(['debugLog']);
        const ring = (stored.debugLog || []).concat(batch).slice(-40);
        await storageSet({ debugLog: ring });
      } catch (_) {}
    }, 400);
  }
  log('info', 'content script loaded', { version: VERSION, href: location.href.slice(0, 120) });

  /* ---------- storage ---------- */
  function storageGet(keys) {
    return new Promise((resolve, reject) => {
      try {
        chrome.storage.local.get(keys, values => {
          const error = chrome.runtime.lastError;
          error ? reject(new Error(error.message)) : resolve(values || {});
        });
      } catch (_) { reject(new Error('无法读取扩展设置')); }
    });
  }
  function storageSet(values) {
    return new Promise((resolve, reject) => {
      try {
        chrome.storage.local.set(values, () => {
          const error = chrome.runtime.lastError;
          error ? reject(new Error(error.message)) : resolve();
        });
      } catch (error) { reject(error); }
    });
  }
  storageGet(['settings', 'favorites']).then(stored => {
    settings = Core.cleanSettings(stored.settings);
    favorites = stored.favorites || {};
    log('info', 'settings loaded', settings);
  }).catch(error => log('error', 'settings read failed', error.message));
  let favorites = {};
  function saveFavorite(entry) {
    const next = Object.assign({}, favorites);
    if (next[entry.word]) delete next[entry.word];
    else next[entry.word] = Object.assign({}, entry, { time: Date.now() });
    favorites = next;
    storageSet({ favorites: next }).catch(error => log('error', 'favorite save failed', error.message));
    return Boolean(next[entry.word]);
  }
  async function pushHistory(entry) {
    try {
      const stored = await storageGet(['history']);
      const list = (stored.history || []).filter(item => item.word !== entry.word);
      list.unshift(Object.assign({}, entry, { time: Date.now() }));
      await storageSet({ history: list.slice(0, 60) });
    } catch (_) {}
  }

  /* ---------- background / online ---------- */
  function askBackground(message, timeout = 8000) {
    return new Promise((resolve, reject) => {
      if (typeof runtime.sendMessage !== 'function') { reject(new Error('后台不可用')); return; }
      let settled = false;
      const timer = setTimeout(() => { if (!settled) { settled = true; reject(new Error('后台无响应')); } }, timeout);
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        error ? reject(error) : resolve(value);
      };
      try {
        runtime.sendMessage(message, response => {
          const error = chrome.runtime.lastError;
          if (error) finish(new Error(error.message || '后台不可用'));
          else if (!response) finish(new Error('后台不可用'));
          else finish(null, response);
        });
      } catch (error) { finish(error); }
    });
  }
  async function fetchOnlineDirect(word) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      // Fixed public endpoint: only the looked-up word ever leaves this page.
      const url = new URL('https://api.mymemory.translated.net/get');
      url.searchParams.set('q', word);
      url.searchParams.set('langpair', 'en|zh-CN');
      const response = await fetch(url.href, {
        signal: controller.signal, credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store'
      });
      if (response.status === 429) throw new Error('在线服务今日免费额度已用完，请使用离线词典');
      if (!response.ok) throw new Error('在线服务暂不可用，请稍后重试');
      return await response.json();
    } catch (error) {
      if (error.name === 'AbortError') throw new Error('联网查词超时，请检查网络或使用离线词典');
      throw error;
    } finally { clearTimeout(timer); }
  }
  const engine = Engine?.createEngine ? Engine.createEngine({
    core: Core, getLocal: storageGet, setLocal: storageSet,
    loadShard: async prefix => {
      if (!/^[a-z][a-z_]$/.test(prefix)) throw new Error('无效词典分片');
      const response = await fetch(runtime.getURL(`dict/${prefix}.json`));
      if (!response.ok) {
        if (response.status === 404) return { entries: {}, aliases: {} };
        throw new Error('离线词典读取失败');
      }
      return response.json();
    },
    // Prefer the extension context (no page CORS), fall back to this page.
    fetchOnline: async word => {
      if (Date.now() >= backgroundRetryAt) {
        try { return await askBackground({ type: 'wordtap:online', word }, 9000); }
        catch (_) { backgroundRetryAt = Date.now() + 5 * 60 * 1000; }
      }
      return await fetchOnlineDirect(word);
    }
  }) : null;
  log('info', engine ? 'dictionary manager initialized' : 'dictionary manager unavailable');

  async function requestLookup(word, online) {
    if (engine) {
      const result = await engine.lookup(word, { online });
      // A failed dictionary read still leaves the background path as a second chance.
      if (result.status !== 'error' || !/离线词典读取失败/.test(result.message || '')) return result;
    }
    return askBackground({ type: 'wordtap:lookup', word, online }, 9000);
  }

  /* ---------- popup ---------- */
  const blocked = () => (settings.linkWords ? BASE_BLOCKED : 'a,' + BASE_BLOCKED);
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }
  const host = document.createElement('div');
  host.id = HOST_ID;
  host.setAttribute('data-wordtap-ignore', '');
  host.setAttribute('aria-label', '点词释义');
  host.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;width:0!important;height:0!important;z-index:2147483647!important;pointer-events:none!important;display:none!important;';
  const shadow = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = `
    :host{color-scheme:light dark}
    *{box-sizing:border-box}
    .panel{position:fixed;pointer-events:auto;font:15px/1.55 system-ui,-apple-system,"Noto Sans",sans-serif;letter-spacing:normal;text-align:left;direction:ltr;background:#fff;color:#192840;border:1px solid #cfd9ed;border-radius:14px;box-shadow:0 10px 34px #15234230;overflow:auto;overscroll-behavior:auto;padding:14px 16px 10px;max-width:calc(100vw - 16px);scrollbar-width:thin}
    .heading{display:flex;align-items:flex-start;gap:8px}.word{font-size:23px;font-weight:750;overflow-wrap:anywhere;line-height:1.3;margin:3px 0}.headtext{flex:1;min-width:0}.phonetic{color:#596b86;font-size:13px}
    .close{flex:none;border:0;background:transparent;color:#7b8aa5;font-size:24px;line-height:1;padding:2px 6px;min-width:36px;min-height:36px;border-radius:9px;cursor:pointer}.close:hover{background:#eef2fa}
    .source{font-size:12px;color:#4a6bd8;margin:6px 0 8px;font-weight:650}
    .definition{font-size:16px;white-space:pre-wrap;overflow-wrap:anywhere}
    .definition .english{margin-top:6px;color:#3b4a63;font-size:14px;white-space:pre-wrap}
    .notice{font-size:12px;color:#7a879e;white-space:pre-wrap;margin-top:10px}
    .actions{display:flex;flex-wrap:wrap;gap:6px;margin-top:12px;padding-top:10px;border-top:1px solid #e6ecf7}
    .actions button{border:1px solid #d6e0f2;background:#f6f9ff;color:#28406d;border-radius:9px;padding:8px 12px;min-height:40px;font:600 13px system-ui;cursor:pointer}
    .actions button:hover{background:#eaf1ff}.actions button[hidden]{display:none}
    @media (prefers-color-scheme:dark){.panel{background:#151f31;color:#eaf1ff;border-color:#26344c}.phonetic{color:#9fb0c9}.close{color:#9fb0c9}.close:hover{background:#1e2b41}.definition .english{color:#bccbe0}.notice{color:#93a3ba}.actions{border-top-color:#26344c}.actions button{background:#1b2740;border-color:#2c3d5b;color:#dbe7ff}.actions button:hover{background:#22314e}.source{color:#8fb0ff}}
  `;
  const panel = el('section', 'panel');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'false');
  panel.setAttribute('aria-label', '英文单词释义');
  const heading = el('div', 'heading'), headtext = el('div', 'headtext');
  const wordNode = el('div', 'word'), phonetic = el('div', 'phonetic');
  const closeButton = el('button', 'close', '×');
  closeButton.type = 'button';
  closeButton.setAttribute('aria-label', '关闭释义');
  headtext.append(wordNode, phonetic);
  heading.append(headtext, closeButton);
  const source = el('div', 'source'), definition = el('div', 'definition'), notice = el('div', 'notice');
  definition.setAttribute('role', 'status');
  definition.setAttribute('aria-live', 'polite');
  const actions = el('div', 'actions');
  const speakButton = el('button', '', '发音');
  const favoriteButton = el('button', '', '收藏');
  const onlineButton = el('button', '', '联网补充');
  const settingsButton = el('button', '', '词典设置');
  [speakButton, favoriteButton, onlineButton, settingsButton].forEach(button => { button.type = 'button'; });
  actions.append(speakButton, favoriteButton, onlineButton, settingsButton);
  panel.append(heading, source, definition, notice, actions);
  shadow.append(style, panel);
  (document.body || document.documentElement).append(host);
  speakButton.hidden = typeof speechSynthesis === 'undefined';

  function hide() {
    sequence++;
    host.style.setProperty('display', 'none', 'important');
    lastWord = '';
  }
  function inPopup(event) { return event.composedPath().includes(host); }
  function isBlocked(event) {
    return event.composedPath().some(node => node instanceof Element && (node === host || node.matches(blocked()) || node.isContentEditable));
  }
  function selectionActive() {
    const selection = window.getSelection();
    return selection && !selection.isCollapsed && selection.toString().trim().length > 0;
  }
  function position() {
    if (!lastAnchor) return;
    const vv = window.visualViewport;
    const viewport = { width: vv?.width || innerWidth, height: vv?.height || innerHeight, left: vv?.offsetLeft || 0, top: vv?.offsetTop || 0 };
    const size = { width: 350, height: Math.min(340, panel.scrollHeight || 220) };
    const placed = Core.placePopup(lastAnchor, viewport, size);
    panel.style.width = `${placed.width}px`;
    panel.style.maxHeight = `${placed.maxHeight}px`;
    panel.style.left = `${placed.left}px`;
    panel.style.top = `${placed.top}px`;
  }

  function showState(word, anchor) {
    lastWord = word;
    lastAnchor = anchor;
    wordNode.textContent = word;
    phonetic.textContent = '';
    definition.textContent = '';
    host.style.setProperty('display', 'block', 'important');
    position();
  }
  function renderResult(result, word, options = {}) {
    const entry = result.entry || {};
    const matched = result.matched && result.matched !== word ? result.matched : '';
    wordNode.textContent = matched ? `${word} → ${matched}` : word;
    phonetic.textContent = entry.phonetic ? `/${entry.phonetic}/` : '';
    const parts = [];
    const body = el('div', '', entry.translation || '词典没有提供释义。');
    parts.push(body);
    // "Both" mode keeps the online reference translation visible without replacing the offline entry.
    if (result.source === 'both' && result.onlineEntry?.translation) {
      const onlineLine = el('div', 'english', `在线参考：${result.onlineEntry.translation}`);
      parts.push(onlineLine);
    }
    definition.replaceChildren(...parts);
    const labels = {
      offline: '离线词典 · ECDICT',
      online: `在线词典 · MyMemory${result.cached ? '（本地缓存）' : ''}`,
      both: `离线词典 + 在线词典${result.cached ? '（在线缓存）' : ''}`
    };
    source.textContent = labels[result.source] || '词典';
    const hints = [result.notice];
    if (result.source === 'online' || result.source === 'both') hints.push('在线是单词级参考翻译，不保证适合上下文。');
    if (options.count > 1) hints.push(`选中了 ${options.count} 个词，这里显示第一个词。`);
    hints.push('滑动文章、轻点空白或按 Esc 收起');
    notice.textContent = hints.filter(Boolean).join('\n');
    const canOnline = result.mode !== 'offline' && result.source !== 'online' && result.source !== 'both';
    onlineButton.hidden = !canOnline;
    onlineButton.disabled = false;
    favoriteButton.textContent = favorites[word] ? '已收藏' : '收藏';
    favoriteButton.disabled = false;
    state.entry = {
      word, phonetic: entry.phonetic || '', translation: entry.translation || '',
      source: result.source || '', matched: matched || word
    };
  }

  const state = { entry: null };

  async function lookup(word, anchor, online = false, options = {}) {
    const request = ++sequence;
    lastLookupAt = Date.now();
    showState(word, anchor);
    wordNode.textContent = options.count > 1 ? `${word} 等 ${options.count} 词` : word;
    source.textContent = online ? '正在联网查词…' : '正在查词…';
    definition.textContent = '请稍候';
    notice.textContent = '滑动文章或轻点空白处即可收起';
    onlineButton.hidden = true;
    onlineButton.disabled = true;
    favoriteButton.disabled = true;
    log('info', online ? 'online lookup started' : 'offline lookup started', word);
    const started = Date.now();
    try {
      const result = await requestLookup(word, online);
      if (request !== sequence) { log('info', 'stale result ignored', word); return; }
      if (result.status === 'ok') {
        renderResult(result, word, options);
        log('info', 'dictionary result received', { word, source: result.source, ms: Date.now() - started });
        pushHistory({
          word, translation: (result.entry && result.entry.translation) || '',
          source: result.source || '', phonetic: (result.entry && result.entry.phonetic) || ''
        });
        log('info', 'popup rendered successfully', word);
      } else {
        source.textContent = result.status === 'miss' ? '词典未收录' : '暂时没有查到';
        definition.textContent = result.message || '请稍后再试';
        notice.textContent = '滑动文章或轻点空白处即可收起';
        onlineButton.hidden = result.mode === 'offline';
        onlineButton.disabled = false;
        favoriteButton.disabled = true;
        log(result.status === 'miss' ? 'info' : 'error', 'lookup finished without entry', { word, status: result.status, message: result.message });
      }
    } catch (error) {
      if (request !== sequence) return;
      source.textContent = '查询失败';
      definition.textContent = error?.message || '查词失败，请刷新文章后重试。';
      notice.textContent = '如果持续失败：在 kiwi://extensions 确认扩展已启用，然后刷新本页。';
      onlineButton.disabled = false;
      favoriteButton.disabled = true;
      log('error', 'online dictionary request failed', { word, message: error?.message });
    } finally {
      if (request === sequence) {
        onlineButton.disabled = false;
        position();
      }
    }
  }

  /* ---------- word extraction ---------- */
  // Use the actual rendered character rectangles: never translate a nearby word in blank margins.
  function wordFromPoint(x, y) {
    let node, offset;
    if (document.caretPositionFromPoint) {
      const caret = document.caretPositionFromPoint(x, y);
      node = caret?.offsetNode; offset = caret?.offset;
    } else if (document.caretRangeFromPoint) {
      const range = document.caretRangeFromPoint(x, y);
      node = range?.startContainer; offset = range?.startOffset;
    }
    if (!node || node.nodeType !== Node.TEXT_NODE || node.parentElement?.closest(blocked())) return null;
    // Browser caret offsets are between characters, so check both adjacent characters against their rects.
    const offsets = [offset, offset - 1];
    for (const index of offsets) {
      if (index < 0 || index >= node.textContent.length) continue;
      const character = document.createRange();
      character.setStart(node, index); character.setEnd(node, index + 1);
      const rects = [...character.getClientRects()];
      if (!rects.some(rect => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom)) continue;
      const match = Core.wordAt(node.textContent, index);
      if (!match) continue;
      const range = document.createRange();
      range.setStart(node, match.start); range.setEnd(node, match.end);
      const anchor = [...range.getClientRects()].find(rect => y >= rect.top && y <= rect.bottom) || range.getBoundingClientRect();
      return { word: match.word, anchor: { left: anchor.left, top: anchor.top, right: anchor.right, bottom: anchor.bottom } };
    }
    return null;
  }
  function selectionAnchor() {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed) return null;
    const range = selection.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    if (!rect || (!rect.width && !rect.height)) return null;
    return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
  }
  function lookupSelection(source) {
    if (!selectionActive()) return false;
    const query = Core.selectionQuery(window.getSelection().toString());
    if (!query) return false;
    // The same word from mouseup + dblclick must not start two lookups.
    if (query.word === lastWord && Date.now() - lastLookupAt < 900) return true;
    const anchor = selectionAnchor();
    if (!anchor) return false;
    log('info', 'word extracted', { word: query.word, from: source, count: query.count });
    lookup(query.word, anchor, false, { count: query.count });
    return true;
  }

  /* ---------- input handlers ---------- */
  document.addEventListener('pointerdown', event => {
    purgeStalePointers();
    activePointers.set(event.pointerId, Date.now());
    if (inPopup(event)) return;
    if (activePointers.size > 1) { if (gesture) gesture.multi = true; return; }
    if (event.button !== 0 || !event.isPrimary || isBlocked(event) || selectionActive()) { gesture = null; return; }
    gesture = { x: event.clientX, y: event.clientY, time: event.timeStamp, scrollX, scrollY,
      pointerId: event.pointerId, pointerType: event.pointerType, moved: false, multi: false, cancelled: false };
  }, { capture: true, passive: true });
  document.addEventListener('pointermove', event => {
    if (activePointers.has(event.pointerId)) activePointers.set(event.pointerId, Date.now());
    if (gesture && event.pointerId === gesture.pointerId) {
      if (Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) > 9) gesture.moved = true;
      gesture.cancelled = false;
    }
  }, { capture: true, passive: true });
  document.addEventListener('pointercancel', event => {
    activePointers.delete(event.pointerId);
    if (gesture?.pointerId === event.pointerId) gesture = null;
  }, { capture: true, passive: true });
  // Losing the window mid-touch (app switch, tab change) must not leave stale pointers behind.
  window.addEventListener('blur', resetPointers, { passive: true });
  document.addEventListener('visibilitychange', () => { if (document.hidden) resetPointers(); }, { passive: true });
  window.addEventListener('pagehide', resetPointers, { passive: true });

  document.addEventListener('pointerup', event => {
    activePointers.delete(event.pointerId);
    if (inPopup(event)) return;
    const start = gesture;
    if (start?.pointerId === event.pointerId) gesture = null;
    if (!start || !Core.isTap(start, { x: event.clientX, y: event.clientY, time: event.timeStamp, scrollX, scrollY, pointerId: event.pointerId })) return;
    if (isBlocked(event) || selectionActive()) return;
    const hit = wordFromPoint(event.clientX, event.clientY);
    if (hit) {
      log('info', 'word extracted', { word: hit.word, from: 'tap' });
      lookup(hit.word, hit.anchor);
    } else {
      log('info', 'text extraction failed', { x: Math.round(event.clientX), y: Math.round(event.clientY) });
      hide();
    }
  }, { capture: true, passive: true });

  document.addEventListener('click', event => {
    if (inPopup(event)) return;
    if (isBlocked(event)) { hide(); return; }
    if (selectionActive()) return;
    const hit = wordFromPoint(event.clientX, event.clientY);
    if (!hit) { hide(); return; }
    // Fallback path: if the pointer sequence was swallowed or cancelled, the click still
    // tells us the reader tapped a word. A swipe never produces a click, so this cannot
    // reopen the popup after scrolling.
    if (hit.word === lastWord && Date.now() - lastLookupAt < 900) return;
    log('info', 'word extracted', { word: hit.word, from: 'click' });
    lookup(hit.word, hit.anchor);
  }, { capture: true, passive: true });

  // Mouse double click: the browser usually has the word selected already.
  document.addEventListener('dblclick', event => {
    if (inPopup(event) || isBlocked(event)) return;
    if (lookupSelection('dblclick')) return;
    const hit = wordFromPoint(event.clientX, event.clientY);
    if (hit) lookup(hit.word, hit.anchor);
  }, { capture: true, passive: true });

  // Mouse drag / keyboard selection: after the selection settles, look up the first word.
  let selectionTimer = 0;
  function scheduleSelection(source, delay) {
    clearTimeout(selectionTimer);
    selectionTimer = setTimeout(() => {
      if (!selectionActive()) return;
      if (source === 'mouse' && Date.now() - lastLookupAt < 400) return;
      lookupSelection(source);
    }, delay);
  }
  document.addEventListener('mouseup', event => {
    if (inPopup(event) || event.button !== 0) return;
    if (isBlocked(event)) return;
    scheduleSelection('mouse', 260);
  }, { capture: true, passive: true });
  document.addEventListener('keyup', event => {
    const selecting = (event.shiftKey && event.key.startsWith('Arrow')) || (event.key === 'a' && (event.ctrlKey || event.metaKey));
    if (selecting) scheduleSelection('keyboard', 380);
  }, { capture: true, passive: true });

  document.addEventListener('scroll', event => {
    if (event.composedPath().includes(host)) return;
    if (gesture) gesture.cancelled = true;
    hide();
  }, { capture: true, passive: true });
  document.addEventListener('contextmenu', () => { gesture = null; hide(); }, { capture: true, passive: true });
  // A selection is now a supported way to look a word up, so it must not close the popup.
  document.addEventListener('keydown', event => { if (event.key === 'Escape') hide(); });
  window.addEventListener('resize', hide, { passive: true });
  // Browser toolbar / zoom viewport changes may happen without a document resize.
  window.visualViewport?.addEventListener('resize', () => {
    if (viewportFrame) return;
    viewportFrame = requestAnimationFrame(() => { viewportFrame = 0; hide(); });
  }, { passive: true });
  chrome.storage?.onChanged?.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.settings) { settings = Core.cleanSettings(changes.settings.newValue); hide(); }
    if (changes.favorites) { favorites = changes.favorites.newValue || favorites; if (lastWord) favoriteButton.textContent = favorites[lastWord] ? '已收藏' : '收藏'; }
  });
  closeButton.addEventListener('click', hide);
  onlineButton.addEventListener('click', () => { if (lastWord && lastAnchor) lookup(lastWord, lastAnchor, true); });
  favoriteButton.addEventListener('click', () => {
    if (!state.entry) return;
    const saved = saveFavorite(state.entry);
    favoriteButton.textContent = saved ? '已收藏' : '收藏';
  });
  speakButton.addEventListener('click', () => {
    if (!lastWord || typeof speechSynthesis === 'undefined') return;
    try {
      speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(lastWord);
      utterance.lang = 'en-US';
      utterance.rate = 0.9;
      speechSynthesis.speak(utterance);
    } catch (error) { log('error', 'speech synthesis failed', error.message); }
  });
  settingsButton.addEventListener('click', async () => {
    try { await askBackground({ type: 'wordtap:settings' }, 4000); }
    catch (_) {
      try { runtime.openOptionsPage?.(); }
      catch (error) { notice.textContent = error.message; }
    }
  });

  // One heartbeat per page so the diagnostics page can prove the script really injected.
  storageSet({ lastInjection: { at: Date.now(), href: location.href.slice(0, 200), version: VERSION } }).catch(() => {});
})();
