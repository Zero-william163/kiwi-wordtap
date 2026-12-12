/* Passive point-word interaction: never preventDefault, capture pointers, wrap article words, or lock scrolling. */
(function () {
  'use strict';
  const Core = globalThis.WordTapCore, Engine = globalThis.WordTapEngine;
  const runtime = globalThis.chrome?.runtime;
  if (!Core || !runtime?.getURL) return;
  const HOST_ID = 'wordtap-dictionary-popup';
  if (document.getElementById(HOST_ID)) return;
  const blocked = 'a,button,input,textarea,select,option,label,summary,video,audio,iframe,canvas,[contenteditable]:not([contenteditable="false"]),[role="button"],[role="link"],[role="textbox"],[role="menuitem"],[data-wordtap-ignore]';
  let gesture = null, sequence = 0, lastWord = '', lastAnchor = null, viewportFrame = 0, lastLookupAt = 0;
  // Remembers when the background proved unreachable, so later lookups skip straight to a direct request.
  let backgroundRetryAt = 0;
  // pointerId -> last seen time. A gesture whose pointerup never reaches the document
  // (element removed mid-touch, cancelled sequence) must not poison later taps.
  const activePointers = new Map();
  const STALE_POINTER_MS = 2500;
  function purgeStalePointers() {
    const now = Date.now();
    for (const [id, seen] of activePointers) if (now - seen > STALE_POINTER_MS) activePointers.delete(id);
  }
  function resetPointers() { activePointers.clear(); gesture = null; }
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
    .panel{position:fixed;pointer-events:auto;font:15px/1.55 system-ui,-apple-system,"Noto Sans",sans-serif;letter-spacing:normal;text-align:left;direction:ltr;background:#fff;color:#192840;border:1px solid #cfd9ed;border-radius:12px;box-shadow:0 8px 30px #15234230;overflow:auto;overscroll-behavior:auto;padding:14px 16px 10px;max-width:calc(100vw - 16px);scrollbar-width:thin}
    .heading{display:flex;align-items:flex-start;gap:8px}.word{font-size:22px;font-weight:750;overflow-wrap:anywhere;line-height:1.3;margin:3px 0}.headtext{flex:1;min-width:0}.phonetic{color:#596b86;font-size:13px;overflow-wrap:anywhere}.definition{white-space:pre-wrap;overflow-wrap:anywhere;margin:12px 0 8px;font-size:16px}.source{font-size:12px;font-weight:650;color:#315fae;margin-bottom:8px}.notice{font-size:12px;line-height:1.5;color:#65738a;white-space:pre-wrap;margin-top:6px}.actions{display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;border-top:1px solid #e0e6f1;margin-top:12px;padding-top:4px}button{font:600 13px system-ui;min-height:44px;min-width:44px;border:0;border-radius:7px;background:transparent;color:#285bc4;cursor:pointer;padding:8px}button:hover{background:#eef3fd}button:focus-visible{outline:2px solid #285bc4;outline-offset:1px}.close{font-size:24px;line-height:1;margin:-6px -10px 0 0;color:#53627a}.actions button:disabled{color:#8d98ab;cursor:wait}button[hidden]{display:none}
    @media(prefers-color-scheme:dark){.panel{background:#19263d;color:#edf2ff;border-color:#405579;box-shadow:0 8px 30px #0007}.phonetic,.notice{color:#b0bdd3}.source,button{color:#a5c1ff}button:hover{background:#293c5c}.actions{border-color:#3c4d68}.close{color:#b7c6df}}
    @media(prefers-reduced-motion:reduce){*{scroll-behavior:auto}}
  `;
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }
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
  const actions = el('div', 'actions'), onlineButton = el('button', '', '联网补充'), settingsButton = el('button', '', '词典设置');
  onlineButton.type = settingsButton.type = 'button';
  actions.append(onlineButton, settingsButton);
  panel.append(heading, source, definition, notice, actions);
  shadow.append(style, panel);
  (document.body || document.documentElement).append(host);

  function hide() {
    sequence++;
    host.style.setProperty('display', 'none', 'important');
    lastWord = '';
  }
  function inPopup(event) { return event.composedPath().includes(host); }
  function isBlocked(event) {
    return event.composedPath().some(node => node instanceof Element && (node === host || node.matches(blocked) || node.isContentEditable));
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
  /* The page owns the offline dictionary, so a lookup still works when the
     background worker never starts (Kiwi does not always run MV3 workers). */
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
  async function requestLookup(word, online) {
    if (engine) {
      const result = await engine.lookup(word, { online });
      // A failed dictionary read still leaves the background path as a second chance.
      if (result.status !== 'error' || !/离线词典读取失败/.test(result.message || '')) return result;
    }
    return askBackground({ type: 'wordtap:lookup', word, online }, 9000);
  }
  async function lookup(word, anchor, online = false) {
    const request = ++sequence;
    lastLookupAt = Date.now();
    lastWord = word;
    lastAnchor = anchor;
    wordNode.textContent = word;
    phonetic.textContent = '';
    source.textContent = online ? '正在联网查词…' : '正在查词…';
    definition.textContent = '请稍候';
    notice.textContent = '滑动文章或轻点空白处即可收起';
    onlineButton.hidden = true;
    onlineButton.disabled = true;
    host.style.setProperty('display', 'block', 'important');
    position();
    try {
      const result = await requestLookup(word, online);
      if (request !== sequence) return;
      if (result.status === 'ok') {
        const entry = result.entry;
        wordNode.textContent = entry.word === word ? word : `${word} → ${entry.word}`;
        phonetic.textContent = entry.phonetic ? `/${entry.phonetic}/` : '';
        definition.textContent = entry.translation;
        source.textContent = result.source === 'offline' ? '离线词典 · ECDICT' : `在线翻译 · MyMemory${result.cached ? '（本地缓存）' : ''}`;
        const hints = [result.notice];
        if (result.source === 'online') hints.push('单词级参考翻译，不保证适合上下文。');
        hints.push('滑动文章或轻点空白处即可收起');
        notice.textContent = hints.filter(Boolean).join('\n');
        onlineButton.hidden = result.mode === 'offline' || result.source === 'online';
      } else {
        source.textContent = result.status === 'miss' ? '离线未收录' : '暂时没有查到';
        definition.textContent = result.message || '请稍后再试';
        notice.textContent = '滑动文章或轻点空白处即可收起';
        onlineButton.hidden = result.mode === 'offline';
      }
    } catch (error) {
      if (request !== sequence) return;
      source.textContent = '暂时没有查到';
      definition.textContent = error?.message || '查词失败，请刷新文章后重试。';
      notice.textContent = '滑动文章或轻点空白处即可收起';
    } finally {
      if (request === sequence) {
        onlineButton.disabled = false;
        position();
      }
    }
  }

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
    if (!node || node.nodeType !== Node.TEXT_NODE || node.parentElement?.closest(blocked)) return null;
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
    if (gesture && event.pointerId === gesture.pointerId && Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) > 9) gesture.moved = true;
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
    if (hit) lookup(hit.word, hit.anchor);
    else hide();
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
    lookup(hit.word, hit.anchor);
  }, { capture: true, passive: true });
  document.addEventListener('scroll', event => {
    if (event.composedPath().includes(host)) return;
    if (gesture) gesture.cancelled = true;
    hide();
  }, { capture: true, passive: true });
  document.addEventListener('contextmenu', () => { gesture = null; hide(); }, { capture: true, passive: true });
  document.addEventListener('selectionchange', () => { if (selectionActive()) hide(); }, { passive: true });
  document.addEventListener('keydown', event => { if (event.key === 'Escape') hide(); });
  window.addEventListener('resize', hide, { passive: true });
  // Browser toolbar / zoom viewport changes may happen without a document resize.
  window.visualViewport?.addEventListener('resize', () => {
    if (viewportFrame) return;
    viewportFrame = requestAnimationFrame(() => { viewportFrame = 0; hide(); });
  }, { passive: true });
  chrome.storage?.onChanged?.addListener((changes, area) => { if (area === 'local' && changes.settings) hide(); });
  closeButton.addEventListener('click', hide);
  onlineButton.addEventListener('click', () => { if (lastWord && lastAnchor) lookup(lastWord, lastAnchor, true); });
  settingsButton.addEventListener('click', async () => {
    try { await askBackground({ type: 'wordtap:settings' }, 4000); }
    catch (_) {
      try { runtime.openOptionsPage?.(); }
      catch (error) { notice.textContent = error.message; }
    }
  });
})();
