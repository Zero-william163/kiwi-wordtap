/* Passive point-word interaction: never preventDefault, capture pointers, wrap article words, or lock scrolling. */
(function () {
  'use strict';
  const Core = globalThis.WordTapCore, Engine = globalThis.WordTapEngine, VoiceApi = globalThis.WordTapVoice, AudioApi = globalThis.WordTapAudio;
  const runtime = globalThis.chrome?.runtime;
  if (!Core || !runtime?.getURL) return;
  const HOST_ID = 'wordtap-dictionary-popup';
  if (document.getElementById(HOST_ID)) return;
  const VERSION = runtime.getManifest?.().version || '';
  const BASE_BLOCKED = 'button,input,textarea,select,option,label,summary,video,audio,iframe,canvas,[contenteditable]:not([contenteditable="false"]),[role="button"],[role="link"],[role="textbox"],[role="menuitem"],[data-wordtap-ignore]';
  // Touch taps are noisier than mouse clicks: allow a little more travel and time,
  // and log the measured values so the limits can be judged on a real device.
  // Duration stays under the ~500ms Android long-press threshold so holding to select never fires a lookup;
  // touch gets extra pixel slack for finger jitter. Measured values are logged for each tap.
  const TAP_LIMITS = { touch: { maxMs: 700, maxPx: 16 }, pen: { maxMs: 700, maxPx: 14 }, mouse: { maxMs: 600, maxPx: 10 } };

  /* One gesture state machine for both features. A long press or any native selection
     takes over; tap lookup may only run when the interaction stayed a plain tap. */
  let gestureState = 'IDLE'; // IDLE | TAP_PENDING | TAP_LOOKUP | SELECTION_MODE
  let longPressTimer = 0, longPressReached = false, selectionSeen = false;
  const LONG_PRESS_MS = 500;
  function setGestureState(next, reason) {
    if (gestureState === next) return;
    gestureState = next;
    if (trace) step('手势状态', true, `${next}${reason ? ' · ' + reason : ''}`);
  }
  function enterSelectionMode(reason) {
    clearTimeout(longPressTimer);
    setGestureState('SELECTION_MODE', reason);
    if (host.style.display !== 'none') hide();
  }
  let lastTapAt = 0, lookupLoading = false, selectionHoldUntil = 0;
  let selectionTextAtDown = '';
  const selectionText = () => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) return '';
    return sel.toString().replace(/\s+/g, ' ').trim();
  };
  /* One physical interaction = one transaction. pointerup owns the primary lookup;
     click may recover the same transaction when classification or extraction failed. */
  let txnId = 0, txnLookedUp = false, lastPointerUp = null;
  let scrollRestore = null, scrollIdleTimer = 0;
  /* Small word cache: repeated taps must not wait for the network again. */
  const wordCache = new Map();
  const CACHE_TTL = 10 * 60 * 1000, CACHE_MAX = 60;
  const cacheKeyFor = word => `${settings.defaultDictionary || 'youdao'}|${settings.mode || 'auto'}|${word}`;
  let gesture = null, sequence = 0, lastWord = '', lastRaw = '', lastAnchor = null, lastAnchorScroll = null, viewportFrame = 0, lastLookupAt = 0;
  let backgroundRetryAt = 0;
  const activePointers = new Map();
  const STALE_POINTER_MS = 2500;
  let settings = Core.cleanSettings({});
  let debugQueue = [], debugTimer = 0, trace = null;

  function purgeStalePointers() {
    const now = Date.now();
    for (const [id, seen] of activePointers) if (now - seen > STALE_POINTER_MS) activePointers.delete(id);
  }
  function resetPointers() { activePointers.clear(); gesture = null; }

  /* ---------- diagnostics ---------- */
  function safeDetail(value) {
    if (value === undefined || value === null) return '';
    if (typeof value === 'string') return value.slice(0, 300);
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    try { return JSON.stringify(value).slice(0, 300); } catch (_) { return String(value).slice(0, 300); }
  }
  function log(level, message, extra) {
    const detail = safeDetail(extra);
    const line = `[Translator] ${message}${detail ? ' — ' + detail : ''}`;
    if (level === 'error') console.error(line); else console.log(line);
    debugQueue.push({ time: Date.now(), level, message: String(message), detail });
    if (debugQueue.length > 30) debugQueue = debugQueue.slice(-30);
    if (debugTimer) return;
    debugTimer = setTimeout(async () => {
      debugTimer = 0;
      const batch = debugQueue.splice(0, debugQueue.length);
      const keep = settings.debug ? batch : batch.filter(item => item.level === 'error');
      if (!keep.length) return;
      try {
        const stored = await storageGet(['debugLog']);
        await storageSet({ debugLog: (stored.debugLog || []).concat(keep).slice(-60) });
      } catch (_) {}
    }, 400);
  }
  function startTrace(kind, detail) {
    trace = { at: Date.now(), kind, href: location.href.slice(0, 160), steps: [] };
    step('A 收到 ' + kind, true, detail);
    return trace;
  }
  function step(name, ok, detail) {
    if (!trace) return;
    trace.steps.push({ name, ok: ok !== false, detail: safeDetail(detail) });
    if (trace.steps.length > 24) trace.steps.shift();
  }
  async function commitTrace() {
    if (!trace) return;
    const record = trace;
    trace = null;
    try {
      const stored = await storageGet(['traces']);
      await storageSet({ traces: [record].concat(stored.traces || []).slice(0, 6) });
    } catch (_) {}
  }
  function describe(element) {
    if (!element) return '空';
    const tag = (element.tagName || '?').toLowerCase();
    const id = element.id ? '#' + element.id : '';
    const cls = typeof element.className === 'string' && element.className
      ? '.' + element.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
    return tag + id + cls;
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
  let favorites = {};
  storageGet(['settings', 'favorites']).then(stored => {
    settings = Core.cleanSettings(stored.settings);
    favorites = stored.favorites || {};
    log('info', 'settings loaded', settings);
  }).catch(error => log('error', 'settings read failed', error.message));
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
          else if (response.status === 'error') finish(new Error(response.message || '在线词典请求失败'));
          else finish(null, response);
        });
      } catch (error) { finish(error); }
    });
  }
  /* Background health: one cheap ping tells "worker never started" apart from
     "worker started but the dictionary request failed". */
  let backgroundState = { checkedAt: 0, ok: false, message: '' };
  async function probeBackground(force = false) {
    if (!force && Date.now() - backgroundState.checkedAt < 30000) return backgroundState;
    const started = Date.now();
    try {
      const pong = await askBackground({ type: 'wordtap:ping' }, 2000);
      backgroundState = { checkedAt: Date.now(), ok: pong?.ok === true, message: '', ms: Date.now() - started, version: pong?.version || '' };
    } catch (error) {
      backgroundState = { checkedAt: Date.now(), ok: false, message: error.message, ms: Date.now() - started };
    }
    log(backgroundState.ok ? 'info' : 'error', 'background probe',
      { ok: backgroundState.ok, ms: backgroundState.ms, message: backgroundState.message });
    return backgroundState;
  }
  async function backgroundFailure(word) {
    const state = await probeBackground(true);
    if (state.ok) return null;
    return classifyBackgroundError(state.message || '后台无响应', word);
  }
  function classifyBackgroundError(message, word) {
    const text = String(message || '');
    let detail;
    if (/Receiving end does not exist|Could not establish connection|Extension context invalidated/i.test(text)) {
      detail = '扩展后台未启动：Kiwi 没有运行 MV3 Service Worker。离线词典不受影响；需要在线请安装 MV2 兼容包。';
    } else if (/message port closed|The message port closed/i.test(text)) {
      detail = '后台在处理完请求前被浏览器关闭（Service Worker 被挂起）。请重试；反复出现请用 MV2 兼容包。';
    } else if (/后台无响应|timeout/i.test(text)) {
      detail = '后台 2 秒内没有响应，可能正在启动或被系统挂起。请点「重试联网」。';
    } else if (/HTTP 429|过于频繁/.test(text)) {
      detail = '有道词典返回 429（请求过于频繁），请稍后再试。';
    } else if (/HTTP 403/.test(text)) {
      detail = '有道词典返回 403（拒绝访问），可能触发了网站限制。';
    } else if (/HTTP 5\d\d/.test(text)) {
      detail = '有道词典服务器错误（' + text + '），请稍后再试。';
    } else if (/超时/.test(text)) {
      detail = '在线词典请求超时（8 秒）。';
    } else if (/Failed to fetch|NetworkError|Load failed/i.test(text)) {
      detail = '网络请求失败（可能断网或对方不可达）；离线词典仍然可用。';
    } else if (/未收录/.test(text)) {
      detail = '有道词典未收录「' + word + '」。';
    } else {
      detail = '在线请求失败：' + (text || '未知原因');
    }
    const error = new Error(detail);
    error.background = !backgroundState.ok;
    error.code = text;
    return error;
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
    // The dictionary site sends no CORS headers, so the request MUST run in the
    // extension background. Falling back to a page request would only ever fail with
    // an opaque CORS error, so the failure is classified and reported instead.
    fetchOnline: async word => {
      const failure = await backgroundFailure(word);
      if (failure) throw failure;
      return await askBackground({ type: 'wordtap:online', word }, 9000)
        .catch(error => { throw classifyBackgroundError(error.message, word); });
    }
  }) : null;
  const manager = globalThis.WordTapManager?.createDictionaryManager ? globalThis.WordTapManager.createDictionaryManager({
    offlineLookup: word => (engine ? engine.lookup(word, { online: false }) : Promise.resolve({ status: 'error' })),
    onlineLookup: async word => {
      try {
        const response = await askBackground({ type: 'wordtap:dict', word }, 12000);
        return response.results || [];
      } catch (error) {
        return [{ id: 'online', label: '在线词典', status: 'error', message: classifyBackgroundError(error.message, word).message, groups: [] }];
      }
    },
    getSettings: () => ({
      offlineOnly: settings.mode === 'offline' || navigator.onLine === false,
      offlineBecauseOffline: navigator.onLine === false,
      mode: settings.mode
    })
  }) : null;
  log('info', engine ? 'dictionary manager initialized' : 'dictionary manager unavailable');

  async function requestLookup(word, online) {
    if (engine) {
      const result = await engine.lookup(word, { online });
      if (result.status !== 'error' || !/离线词典读取失败/.test(result.message || '')) return result;
    }
    return askBackground({ type: 'wordtap:lookup', word, online }, 9000);
  }

  /* ---------- popup ---------- */
  function blocked(allowLinks = false) {
    const base = settings.linkWords || allowLinks ? BASE_BLOCKED : 'a,' + BASE_BLOCKED;
    return base;
  }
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
    .panel{position:fixed;pointer-events:auto;font:15px/1.55 system-ui,-apple-system,"Noto Sans",sans-serif;letter-spacing:normal;text-align:left;direction:ltr;background:#fff;color:#192840;border:1px solid #cfd9ed;border-radius:14px;box-shadow:0 10px 34px #15234230;overflow:auto;overscroll-behavior:auto;padding:10px 12px 8px;max-width:calc(100vw - 16px);scrollbar-width:thin}
    .heading{display:flex;align-items:flex-start;gap:8px}.word{font-size:21px;font-weight:750;overflow-wrap:anywhere;line-height:1.3;margin:3px 0}.headtext{flex:1;min-width:0}.phonetic{color:#596b86;font-size:13px}
    .close{flex:none;border:0;background:transparent;color:#7b8aa5;font-size:24px;line-height:1;padding:2px 6px;min-width:36px;min-height:36px;border-radius:9px;cursor:pointer}.close:hover{background:#eef2fa}
    .source{font-size:12px;color:#4a6bd8;margin:6px 0 8px;font-weight:650}
    .definition{font-size:16px;white-space:pre-wrap;overflow-wrap:anywhere}
    .definition .english{margin-top:6px;color:#3b4a63;font-size:14px;white-space:pre-wrap}
    .testline{font-size:14px;margin:2px 0}.testline b{font-weight:700}
    .notice{font-size:12px;color:#7a879e;white-space:pre-wrap;margin-top:10px}
    .tabs{display:flex;gap:6px;overflow-x:auto;margin:4px 0 8px;padding-bottom:2px;scrollbar-width:none}
    .tabs button{flex:none;border:1px solid #d6e0f2;background:transparent;color:#4a6bd8;border-radius:999px;padding:5px 10px;font:600 12px system-ui;cursor:pointer}
    .tabs button[aria-selected="true"]{background:#e8efff;border-color:#b9cdf5}
    .more{width:100%;margin-top:4px;min-height:32px;font:600 13px system-ui;border:1px dashed #cfd9ed;background:transparent;color:#4a6bd8;border-radius:9px;cursor:pointer}
    .ex{font-size:12px;color:#6c7a90;margin:2px 0 6px 26px}
    .section{border-top:1px dashed #e2e9f6;padding-top:8px;margin-top:8px}
    /* Dark card: the default look, matching the reader's dark chrome */
    .panel.theme-dark{background:#0f1e33;color:#e9f0fb;border-color:#22334d;box-shadow:0 10px 34px #0008}
    .theme-dark .word{color:#ffffff}
    .theme-dark .phonetic,.theme-dark .notice{color:#93a3ba}
    .theme-dark .source{color:#9fc6ff}
    .theme-dark .def-index{background:#1b2c45;color:#9fc6ff}
    .theme-dark .def-text{color:#e9f0fb}
    .theme-dark .ex{color:#93a3ba}
    .theme-dark .more{border-color:#2c3d5b;color:#9fc6ff}
    .theme-dark .actions{border-top-color:#22334d}
    .theme-dark .actions button{background:#16263c;border-color:#2c3d5b;color:#dbe7ff}
    .theme-dark .close{color:#93a3ba}
    .theme-dark .close:hover{background:#1b2c45}
    .theme-dark .section{border-top-color:#22334d}
    .section:first-child{border-top:0;padding-top:0;margin-top:0}
    .source-head{display:flex;justify-content:space-between;gap:8px;font-size:12px;color:#4a6bd8;font-weight:700;margin-bottom:4px}
    .source-head .state{color:#8794a8;font-weight:600}
    .pos{font-size:12px;color:#7a879e;margin:4px 0 0}
    .def{margin:2px 0;padding-left:10px;text-indent:-10px}
    .ex{font-size:12px;color:#6c7a90;margin:2px 0 6px 10px}
    .merriam-ok{font-size:12px}
    .empty{color:#8794a8;font-size:13px}
    .actions{display:flex;flex-wrap:wrap;gap:6px;margin-top:12px;padding-top:10px;border-top:1px solid #e6ecf7}
    .actions button{border:1px solid #d6e0f2;background:#f6f9ff;color:#28406d;border-radius:9px;padding:6px 10px;min-height:36px;font:600 12px system-ui;cursor:pointer}
    .actions button:hover{background:#eaf1ff}.actions button[hidden]{display:none}
    @media (prefers-color-scheme:dark){.panel{background:#151f31;color:#eaf1ff;border-color:#26344c}.phonetic{color:#9fb0c9}.tabs button{color:#8fb0ff;border-color:#2c3d5b}.section{border-top-color:#26344c}.source-head{color:#8fb0ff}.pos,.empty{color:#93a3ba}.close{color:#9fb0c9}.close:hover{background:#1e2b41}.definition .english{color:#bccbe0}.notice{color:#93a3ba}.actions{border-top-color:#26344c}.actions button{background:#1b2740;border-color:#2c3d5b;color:#dbe7ff}.actions button:hover{background:#22314e}.source{color:#8fb0ff}}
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
  const ukButton = el('button', 'voice', '🇬🇧 英式');
  const usButton = el('button', 'voice', '🇺🇸 美式');
  const favoriteButton = el('button', '', '收藏');
  const onlineButton = el('button', '', '联网补充');
  const settingsButton = el('button', '', '词典设置');
  [ukButton, usButton, favoriteButton, onlineButton, settingsButton].forEach(button => { button.type = 'button'; });
  ukButton.setAttribute('aria-label', '播放英式英语发音');
  usButton.setAttribute('aria-label', '播放美式英语发音');
  actions.append(ukButton, usButton, favoriteButton, onlineButton, settingsButton);
  const tabs = el('div', 'tabs');
  tabs.hidden = true;
  panel.append(heading, source, tabs, definition, notice, actions);
  shadow.append(style, panel);
  (document.body || document.documentElement).append(host);
  const speech = typeof window !== 'undefined' ? window.speechSynthesis : null;
  const UtteranceCtor = typeof window !== 'undefined' ? window.SpeechSynthesisUtterance : null;
  const voiceManager = VoiceApi && VoiceApi.createVoiceManager ? VoiceApi.createVoiceManager({
    synth: speech, Utterance: UtteranceCtor, getLocal: storageGet, setLocal: storageSet
  }) : null;
  const audioController = AudioApi && AudioApi.createAudioController ? AudioApi.createAudioController({
    AudioCtor: typeof window !== 'undefined' ? window.Audio : null
  }) : null;
  const audioReady = Boolean(audioController);
  const voiceReady = Boolean(voiceManager && voiceManager.supported);
  if (!audioReady && !voiceReady) {
    ukButton.hidden = true;
    usButton.hidden = true;
    log('info', 'speech synthesis unavailable on this browser');
  } else if (voiceManager) {
    // Warm the voice list once so switching to the local engine is instant.
    voiceManager.ready().catch(() => {});
  }

  function hide() {
    sequence++;
    // Closing the popup must also stop whatever the plugin is reading.
    if (voiceManager) voiceManager.stop();
    if (audioController) audioController.stop();
    resetVoiceButtons();
    host.style.setProperty('display', 'none', 'important');
    lastWord = '';
  }
  function resetVoiceButtons() { if (voiceReady) markSpeaking(''); }
  let speakingRegion = '';
  function markSpeaking(region) {
    ukButton.textContent = region === 'uk' ? '🇬🇧 播放中…' : '🇬🇧 英式';
    usButton.textContent = region === 'us' ? '🇺🇸 播放中…' : '🇺🇸 美式';
  }
  async function speakWord(region) {
    if (!lastWord) return;
    const source = settings.voiceSource === 'local' ? 'local' : 'online';
    markSpeaking(region);
    if (source === 'local') {
      if (!voiceReady) {
        notice.textContent = '本地语音不可用：当前浏览器没有语音合成。可在设置里改用「在线有道音频」。';
        markSpeaking('');
        return;
      }
      try {
        const result = await voiceManager.speak(lastWord, region, {
          voiceUK: settings.voiceUK, voiceUS: settings.voiceUS, rate: settings.rate
        });
        if (trace) step('发音', true, `local ${region}: ${result.voice} (${result.voiceLang})`);
        log('info', 'speech started', { source, region, voice: result.voice, voiceLang: result.voiceLang });
        notice.textContent = `${region === 'uk' ? '英式' : '美式'}本地语音：${result.voice}（${result.voiceLang}）`;
      } catch (error) {
        if (trace) step('发音', false, error.message);
        log('error', 'speech failed', { source, region, message: error.message });
        notice.textContent = error.message;
        markSpeaking('');
      }
      return;
    }
    if (!audioReady) {
      notice.textContent = '当前浏览器不支持音频播放，无法使用在线发音。';
      markSpeaking('');
      return;
    }
    try {
      const result = await audioController.play(lastWord, region, { rate: settings.rate });
      if (trace) step('发音', true, `online ${region}: ${result.url}`);
      log('info', 'online audio started', { region, word: result.word, url: result.url, duration: result.duration });
      notice.textContent = `有道在线发音 · ${region === 'uk' ? '英式' : '美式'}`
        + (result.duration ? `（${result.duration.toFixed(1)} 秒）` : '');
    } catch (error) {
      if (trace) step('发音', false, error.message);
      log('error', 'online audio failed', { region, message: error.message, code: error.code });
      notice.textContent = error.message + '（再点一次可重试）';
      markSpeaking('');
    }
  }
  if (audioReady) {
    audioController.onChange(event => {
      if (event.type === 'ended' || event.type === 'error' || event.type === 'stop') markSpeaking('');
    });
  }
  if (voiceReady) {
    voiceManager.onChange(event => {
      if (event.type === 'end' || event.type === 'error' || event.type === 'stop') markSpeaking('');
      if (event.type === 'voices') log('info', 'voices loaded', { count: event.count });
    });
  }
  if (audioReady || voiceReady) {
    ukButton.addEventListener('click', () => speakWord('uk'));
    usButton.addEventListener('click', () => speakWord('us'));
  }
  function inPopup(event) { return event.composedPath().includes(host); }
  function isBlocked(event, allowLinks = false) {
    return event.composedPath().some(node => node instanceof Element &&
      (node === host || node.matches(blocked(allowLinks)) || node.isContentEditable));
  }
  function selectionActive() {
    const selection = window.getSelection();
    return selection && !selection.isCollapsed && selection.toString().trim().length > 0;
  }
  function position() {
    if (state.forceEdge) {
      const width = Math.min(350, innerWidth - 16);
      const height = Math.min(panel.scrollHeight || 180, innerHeight * 0.34);
      panel.style.width = width + 'px';
      panel.style.maxHeight = Math.round(innerHeight * 0.34) + 'px';
      panel.style.left = Math.max(8, (innerWidth - width) / 2) + 'px';
      panel.style.top = Math.max(8, innerHeight - height - 12) + 'px';
      return;
    }
    if (selectionActive()) {
      // Never overlay the selected range or its handles.
      const width = Math.min(350, innerWidth - 16);
      panel.style.width = width + 'px';
      panel.style.maxHeight = Math.min(30, (innerHeight * 0.3)) + 'vh';
      panel.style.left = Math.max(8, (innerWidth - width) / 2) + 'px';
      panel.style.top = (innerHeight - Math.min(panel.scrollHeight || 180, innerHeight * 0.3) - 12) + 'px';
      return;
    }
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
  function popupVisible() {
    return getComputedStyle(host).display !== 'none' && panel.getBoundingClientRect().height > 0;
  }

  function applyTheme() {
    panel.classList.toggle('theme-dark', settings.theme !== 'classic');
  }
  function showState(word, anchor, display) {
    lastWord = word;
    lastRaw = display || word;
    lastAnchor = anchor;
    lastAnchorScroll = { scrollX, scrollY };
    wordNode.textContent = lastRaw;
    phonetic.textContent = '';
    definition.replaceChildren();
    applyTheme();
    host.style.setProperty('display', 'block', 'important');
    position();
    lookupLoading = true;
    if (trace) step('K showState 已执行', true, { word, display: getComputedStyle(host).display });
  }
  function renderTestCard(word) {
    wordNode.textContent = 'WordTap Test';
    phonetic.textContent = '';
    source.textContent = '自检窗口 · 尚未查询词典';
    const lines = [el('div', 'testline'), el('div', 'testline')];
    lines[0].append('Word: ', el('b', '', word));
    lines[1].append('Status: ', el('b', '', 'Click detected'));
    definition.replaceChildren(...lines);
    notice.textContent = '能看到这张卡片，说明点击识别、脚本注入和弹窗渲染都正常。';
  }
  const state = { entry: null, briefOnly: false };
  // The last fully rendered panel, kept so it can be redrawn after a swipe.
  let panelPayload = null;
  const payloadFor = () => panelPayload;
  function firstDefinitionText(result) {
    for (const source of result.sources || []) {
      for (const group of source.groups || []) {
        const item = (group.definitions || [])[0];
        if (item && item.definition) return String(item.definition).slice(0, 300);
      }
    }
    return '';
  }
  function sourceStateText(source) {
    if (source.status === 'ok') return `${(source.groups || []).length} 组释义`;
    if (source.status === 'skipped') return '未配置';
    if (source.status === 'miss') return '未收录';
    return '请求失败';
  }
  function renderSections(result, activeId) {
    const nodes = [];
    for (const source of result.sources || []) {
      if (activeId !== 'all' && source.id !== activeId) continue;
      const section = el('section', 'section');
      const head = el('div', 'source-head');
      head.append(el('span', '', source.label));
      head.append(el('span', 'state', sourceStateText(source)));
      section.append(head);
      if (source.status === 'ok') {
        for (const group of (source.groups || []).slice(0, 4)) {
          if (group.partOfSpeech) section.append(el('div', 'pos', group.partOfSpeech));
          (group.definitions || []).slice(0, 6).forEach((item, index) => {
            section.append(el('div', 'def', `${index + 1}. ${item.definition}`));
            if (item.example) section.append(el('div', 'ex', item.example));
          });
        }
      } else {
        section.append(el('div', 'empty', source.message || '没有结果'));
      }
      nodes.push(section);
    }
    if (!nodes.length) nodes.push(el('div', 'empty', '这个来源还没有结果'));
    definition.replaceChildren(...nodes);
  }
  let lastManagerResult = null;
  function definitionGroups(result) {
    const source = (result.sources || []).find(item => !item.fallback) || (result.sources || [])[0];
    if (!source) return { groups: [], source: null };
    return { groups: source.groups || [], source };
  }
  // ECDICT packs a dozen senses into one string ("prep. 在…下；依靠…；在…期间").
  // Brief mode must not dump all of them; keep the part of speech and 1-2 senses.
  function compactDefinition(text, maxSenses) {
    const value = String(text || '').trim();
    const senses = value.split(/[;；]/).map(part => part.trim()).filter(Boolean);
    if (!senses.length) return value;
    const head = senses[0];
    const posMatch = head.match(/^([a-z]{1,5}\.)\s*/i);
    const pos = posMatch ? posMatch[1] + ' ' : '';
    const body = posMatch ? head.slice(posMatch[0].length) : head;
    const picked = [body].concat(senses.slice(1, Math.max(1, maxSenses))).map(item => item.replace(/^[a-z]{1,5}\.\s*/i, ''));
    let text2 = pos + picked.join('；');
    if (text2.length > 90) text2 = text2.slice(0, 88) + '…';
    return text2;
  }
  function renderDefinitionList(groups, limit) {
    const nodes = [];
    let shown = 0;
    if (limit) {
      for (const group of groups.slice(0, 2)) {
        const first = (group.definitions || [])[0];
        if (!first) continue;
        const row = el('div', 'def-row');
        row.append(el('span', 'def-index', String(shown + 1)), el('span', 'def-text', compactDefinition(first.definition, 2)));
        nodes.push(row);
        shown += 1;
      }
      return nodes;
    }
    for (const group of groups) {
      const list = group.definitions || [];
      for (const item of list) {
        if (limit && shown >= limit) return nodes;
        const row = el('div', 'def-row');
        row.append(el('span', 'def-index', String(shown + 1)), el('span', 'def-text', item.definition));
        nodes.push(row);
        shown += 1;
        if (limit) continue;
        if (item.example) nodes.push(el('div', 'ex', item.example));
      }
      if (!limit && group.partOfSpeech) nodes.push(el('div', 'pos', group.partOfSpeech));
    }
    return nodes;
  }
  function renderManager(result, display, options) {
    lastManagerResult = result;
    const { groups, source } = definitionGroups(result);
    const shown = display || result.word || '';
    const matched = result.matched && result.matched !== result.word ? result.matched : '';
    wordNode.textContent = matched ? `${shown} → ${matched}` : shown;
    const uk = result.phonetics?.uk || '', us = result.phonetics?.us || '', generic = result.phonetics?.generic || '';
    phonetic.textContent = (uk || us)
      ? [uk ? `英 /${uk}/` : '', us ? `美 /${us}/` : ''].filter(Boolean).join('　')
      : (generic ? `/${generic}/（通用音标）` : '');

    const label = source ? source.label : '未收录';
    source.textContent = source && source.fallback ? `${label}（默认词典无结果，已用离线备用）` : label;

    const blocks = [];
    const expanded = settings.displayMode === 'detailed' || state.expanded;
    if (groups.length) {
      blocks.push(...renderDefinitionList(groups, expanded ? 0 : 3));
      if (!expanded) {
        const more = el('button', 'more', '详情');
        more.type = 'button';
        more.addEventListener('click', () => {
          state.expanded = true;
          if (state.briefOnly) {
            lookup(lastWord, lastAnchor, false, Object.assign({}, options, { expand: true, fresh: true }));
            return;
          }
          renderManager(lastManagerResult, shown, options);
        });
        blocks.push(more);
      } else if (expanded && settings.displayMode !== 'detailed') {
        const less = el('button', 'more', '收起');
        less.type = 'button';
        less.addEventListener('click', () => {
          state.expanded = false;
          renderManager(lastManagerResult, shown, options);
        });
        blocks.push(less);
      }
    } else {
      blocks.push(el('div', 'empty', '这个词典暂时没有返回释义。可点「重试」或改用离线词典。'));
    }
    definition.replaceChildren(...blocks);

    // The source line must describe the finished result, never the loading state.
    if (result.status === 'ok') {
      source.textContent = '离线词典 · ECDICT';
    } else if (result.status === 'miss') {
      source.textContent = '离线未收录';
    } else {
      source.textContent = '暂时没有查到';
    }
    const hints = [];
    if (options.count > 1) hints.push(`选中了 ${options.count} 个词，这里显示第一个词。`);
    if (options.proper) hints.push(`「${shown}」首字母大写，可能是人名或专有名词；词典不提供人物资料。`);
    hints.push('滑动文章、轻点空白或按 Esc 收起');
    notice.textContent = hints.filter(Boolean).join('\n');
    onlineButton.hidden = settings.mode === 'offline';
    onlineButton.textContent = '重试';
    onlineButton.disabled = false;
    favoriteButton.textContent = favorites[result.word || shown] ? '已收藏' : '收藏';
    favoriteButton.disabled = !groups.length;
    state.entry = {
      word: result.word || shown, phonetic: uk || generic,
      translation: (groups[0]?.definitions?.[0]?.definition) || '',
      source: label, matched: matched || result.word || shown
    };
  }
  function popupVisible() {
    return getComputedStyle(host).display !== 'none' && panel.getBoundingClientRect().height > 0;
  }

  /* The source line must always describe the finished result; whatever set it while
     loading (正在查词…) is overwritten here, after the panel has been rendered. */
  const renderManagerInner = renderManager;
  renderManager = function (result, display, options) {
    renderManagerInner(result, display, options);
    const okLabels = (result.sources || [])
      .filter(item => item.status === 'ok' && (item.groups || []).length)
      .map(item => (item.fallback ? item.label + '（备用）' : item.label));
    if (okLabels.length) source.textContent = okLabels.join(' · ');
    else if (result.status === 'miss') source.textContent = '未收录';
    else source.textContent = '暂时没有查到';
  };

  async function lookup(word, anchor, online = false, options = {}) {
    txnLookedUp = true;
    const request = ++sequence;
    lastLookupAt = Date.now();
    if (voiceManager) voiceManager.stop();
    if (audioController) audioController.stop();
    const display = options.raw || word;
    const proper = options.proper === true;
    showState(word, anchor, display);
    if (settings.testCard) {
      renderTestCard(word);
      // Keep the self-test card visible long enough to prove rendering works before
      // any dictionary result can replace it.
      await new Promise(resolve => setTimeout(resolve, 700));
      if (request !== sequence) return;
      source.textContent = '自检通过 · 正在查词…';
      definition.replaceChildren(el('div', '', '请稍候'));
    } else {
      source.textContent = online ? '正在联网查词…' : '正在查词…';
      definition.textContent = '请稍候';
    }
    notice.textContent = '滑动文章或轻点空白处即可收起';
    onlineButton.hidden = true;
    onlineButton.disabled = true;
    favoriteButton.disabled = true;
    if (trace) step('J 调用 lookup()', true, { word, online, origin: options.origin || 'tap' });
    log('info', online ? 'online lookup started' : 'offline lookup started', word);
    const started = Date.now();
    try {
      let result;
      const wantBrief = settings.displayMode !== 'detailed' && !options.expand;
      if (engine && wantBrief) {
        try {
          const t0 = performance.now();
          const brief = await askBackground({ type: 'wordtap:brief', word }, 7000);
          if (brief && brief.status === 'ok' && brief.explain) {
            log('info', 'brief lookup timing', { word, ms: Math.round(performance.now() - t0) });
            state.briefOnly = true;
            renderManager({ status: 'ok', word, matched: word,
              phonetics: { generic: '', uk: '', us: '' }, audio: {},
              sources: [{ id: 'youdao', label: '有道（快速）', status: 'ok',
                groups: [{ partOfSpeech: '', definitions: [{ definition: brief.explain, example: '' }] }] }] }, display, options);
            favoriteButton.disabled = false;
            return;
          }
        } catch (error) { log('info', 'brief lookup failed, falling back', error.message); }
      }
      state.briefOnly = false;
      if (manager) {
        const key = cacheKeyFor(word);
        const hit = wordCache.get(key);
        if (!options.fresh && hit && Date.now() - hit.at < CACHE_TTL) {
          result = hit.result;
          log('info', 'cache hit', { word, ms: Math.round(performance.now() - started) });
        } else {
          const t0 = performance.now();
          result = await manager.lookup(word, { fresh: options.fresh === true });
          const ms = Math.round(performance.now() - t0);
          log('info', 'lookup timing', { word, ms, fresh: options.fresh === true });
          if (result.status === 'ok') {
            wordCache.set(key, { at: Date.now(), result });
            if (wordCache.size > CACHE_MAX) wordCache.delete(wordCache.keys().next().value);
          }
        }
      } else {
        result = await requestLookup(word, online);
      }
      if (request !== sequence) { log('info', 'stale result ignored', word); return; }
      renderManager(result, display, options);
      const okLabels = (result.sources || []).filter(source => source.status === 'ok').map(source => source.label);
      if (result.status === 'ok') {
        log('info', 'dictionary result received', { word, sources: okLabels, ms: Date.now() - started });
        const firstDefinition = firstDefinitionText(result);
        lowPriority(pushHistory({ word, translation: firstDefinition, source: okLabels.join(', '), phonetic: result.phonetics?.generic || '' }));
        if (trace) step('L 弹窗已显示', popupVisible(), { sources: okLabels.join(','), ms: Date.now() - started });
      } else {
        onlineButton.hidden = settings.mode === 'offline';
        onlineButton.textContent = '重试联网';
        onlineButton.disabled = false;
        favoriteButton.disabled = true;
        if (trace) step('L 弹窗已显示（无词条）', popupVisible(), okLabels.join(',') || '无来源');
        log('info', 'lookup finished without entry', { word, sources: okLabels });
      }
    } catch (error) {
      if (request !== sequence) return;
      source.textContent = error?.background ? '扩展后台不可用' : '查询失败';
      definition.textContent = error?.message || '查词失败，请刷新文章后重试。';
      if (proper) {
        definition.textContent += `\n「${display}」首字母大写，看起来是人名或专有名词；词典不提供人物资料，也不会编造。`;
      }
      notice.textContent = '如果持续失败：在 kiwi://extensions 确认扩展已启用，然后刷新本页。';
      onlineButton.disabled = false;
      onlineButton.textContent = '重试联网';
      favoriteButton.disabled = true;
      if (trace) step('L 弹窗已显示（错误）', popupVisible(), error?.message);
      log('error', 'lookup failed', { word, message: error?.message });
    } finally {
      if (request === sequence) {
        lookupLoading = false;
        onlineButton.disabled = false;
        position();
        lowPriority(commitTrace());
      }
    }
  }
  function lowPriority(promise) { Promise.resolve(promise).catch(() => {}); }

  /* ---------- word extraction: three fallbacks, each with a recorded reason ---------- */
  function textNodeAtCaret(x, y) {
    const reasons = [];
    if (typeof document.caretPositionFromPoint === 'function') {
      try {
        const caret = document.caretPositionFromPoint(x, y);
        const node = caret?.offsetNode;
        if (node && node.nodeType === Node.TEXT_NODE) return { node, offset: caret.offset, method: 'caretPositionFromPoint' };
        reasons.push('caretPositionFromPoint: ' + (node ? '非文本节点 ' + node.nodeName : '没有节点'));
      } catch (error) { reasons.push('caretPositionFromPoint 异常: ' + error.message); }
    } else reasons.push('caretPositionFromPoint 不存在');
    if (typeof document.caretRangeFromPoint === 'function') {
      try {
        const range = document.caretRangeFromPoint(x, y);
        const node = range?.startContainer;
        if (node && node.nodeType === Node.TEXT_NODE) return { node, offset: range.startOffset, method: 'caretRangeFromPoint' };
        reasons.push('caretRangeFromPoint: ' + (node ? '非文本节点 ' + node.nodeName : '没有节点'));
      } catch (error) { reasons.push('caretRangeFromPoint 异常: ' + error.message); }
    } else reasons.push('caretRangeFromPoint 不存在');
    return { reasons };
  }
  function wordAtNode(node, offset, x, y) {
    const offsets = [offset, offset - 1, offset + 1];
    for (const index of offsets) {
      if (index < 0 || index >= node.textContent.length) continue;
      const character = document.createRange();
      character.setStart(node, index);
      character.setEnd(node, index + 1);
      const rects = [...character.getClientRects()];
      if (!rects.some(rect => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom)) continue;
      const match = Core.wordAt(node.textContent, index);
      if (!match) continue;
      const range = document.createRange();
      range.setStart(node, match.start);
      range.setEnd(node, match.end);
      const anchor = [...range.getClientRects()].find(rect => y >= rect.top && y <= rect.bottom) || range.getBoundingClientRect();
      return { word: match.word, raw: match.raw || match.word,
        anchor: { left: anchor.left, top: anchor.top, right: anchor.right, bottom: anchor.bottom } };
    }
    return null;
  }
  // Last resort: scan the character rectangles of the text nodes under the point.
  function wordByRectScan(x, y) {
    const element = document.elementFromPoint(x, y);
    if (!element) return { reasons: ['elementFromPoint 返回空'] };
    if (element.closest(blocked(true))) return { reasons: ['坐标上方是受保护元素: ' + describe(element)] };
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let node, inspected = 0;
    while ((node = walker.nextNode()) && inspected < 24) {
      if (!node.textContent || !node.textContent.trim()) continue;
      const box = range.cloneRange();
      box.selectNodeContents(node);
      const bounds = box.getBoundingClientRect();
      if (x < bounds.left - 2 || x > bounds.right + 2 || y < bounds.top - 2 || y > bounds.bottom + 2) continue;
      inspected++;
      const limit = Math.min(node.textContent.length, 400);
      for (let i = 0; i < limit; i++) {
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const rects = range.getClientRects();
        for (const rect of rects) {
          if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) continue;
          const match = Core.wordAt(node.textContent, i);
          if (!match) continue;
          return { word: match.word, raw: match.raw || match.word, method: 'rect-scan',
            anchor: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom } };
        }
      }
    }
    return { reasons: ['矩形扫描未命中（检查了 ' + inspected + ' 个文本节点）'] };
  }
  function wordFromPoint(x, y) {
    const reasons = [];
    // Android reports caret positions a few pixels off the finger; retry around the point
    // before falling back to a scan. Cheap: at most 9 native lookups.
    const offsets = [[0, 0], [-4, 0], [4, 0], [0, -4], [0, 4], [-4, -4], [4, 4], [-4, 4], [4, -4]];
    for (const [dx, dy] of offsets) {
      const probe = textNodeAtCaret(x + dx, y + dy);
      if (!probe.node) continue;
      const hit = wordAtNode(probe.node, probe.offset, x + dx, y + dy);
      if (hit) return Object.assign(hit, { method: probe.method + (dx || dy ? '+offset' : '') });
    }
    const caret = textNodeAtCaret(x, y);
    if (caret.node) {
      const hit = wordAtNode(caret.node, caret.offset, x, y);
      if (hit) return Object.assign(hit, { method: caret.method });
      reasons.push(caret.method + ': 文本节点里没有落在该坐标的单词');
    } else reasons.push(...caret.reasons);
    const scanned = wordByRectScan(x, y);
    if (scanned.word) return scanned;
    reasons.push(...scanned.reasons);
    return { reasons };
  }

  function selectionAnchor() {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed) return null;
    const rect = selection.getRangeAt(0).getBoundingClientRect();
    if (!rect || (!rect.width && !rect.height)) return null;
    return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
  }
  function lookupSelection(source) {
    if (!selectionActive()) return false;
    const query = Core.selectionQuery(window.getSelection().toString());
    if (!query) return false;
    if (query.word === lastWord && Date.now() - lastLookupAt < 900) return true;
    const anchor = selectionAnchor();
    if (!anchor) return false;
    log('info', 'word extracted', { word: query.word, from: source, count: query.count });
    if (trace) step('I 取得单词（选区）', true, { word: query.word, count: query.count });
    lookup(query.word, anchor, false, { count: query.count, origin: source, raw: query.raw, proper: Core.isProperNoun(query.raw) });
    return true;
  }

  /* ---------- input handlers ---------- */
  document.addEventListener('pointerdown', event => {
    purgeStalePointers();
    activePointers.set(event.pointerId, Date.now());
    txnId += 1;
    txnLookedUp = false;
    lastPointerUp = null;
    // Remember any pre-existing selection so a stale one cannot veto this tap.
    selectionTextAtDown = selectionText();
    setGestureState('TAP_PENDING', 'pointerdown');
    selectionSeen = false;
    clearTimeout(longPressTimer);
    longPressTimer = setTimeout(() => {
      // Reaching the threshold only marks a long press; the mode switches when the
      // browser actually starts selecting (selectstart/contextmenu/selectionchange).
      longPressReached = true;
    }, LONG_PRESS_MS);
    if (inPopup(event)) return;
    gesture = { x: event.clientX, y: event.clientY, time: event.timeStamp, scrollX, scrollY,
      pointerId: event.pointerId, pointerType: event.pointerType || 'mouse', moved: false, multi: false, cancelled: false };
    if (activePointers.size > 1) { gesture.multi = true; return; }
    startTrace('pointerdown', { x: Math.round(event.clientX), y: Math.round(event.clientY),
      pointerType: event.pointerType, pointerId: event.pointerId, isPrimary: event.isPrimary, button: event.button });
    const linkBlocked = isBlocked(event);
    step('D 超链接/受保护元素规则', !linkBlocked, linkBlocked ? '点击落在受保护元素上（链接需在设置里允许）' : '可以通过');
    const selection = selectionActive();
    step('E 当前选区', !selection, selection ? '存在选区，本次不触发' : '无选区');
    if (linkBlocked || selection) { gesture = null; }
  }, { capture: true, passive: true });
  document.addEventListener('pointermove', event => {
    if (activePointers.has(event.pointerId)) activePointers.set(event.pointerId, Date.now());
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    const distance = Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y);
    const limit = (TAP_LIMITS[gesture.pointerType] || TAP_LIMITS.mouse).maxPx;
    // Same limit isTap uses: finger jitter under it is a tap, beyond it is a scroll.
    if (distance > 8) {
      // Tap and swipe are different gestures: as soon as the finger travels, the reader
      // is scrolling, so the panel disappears immediately and stays away.
      gesture.moved = true;
      clearTimeout(longPressTimer);
      clearTimeout(scrollIdleTimer);
      scrollRestore = null;
      if (host.style.display !== 'none') hide();
    }
    if (distance > 30) gesture.cancelled = true;
  }, { capture: true, passive: true });
  document.addEventListener('pointercancel', event => {
    activePointers.delete(event.pointerId);
    if (gesture?.pointerId === event.pointerId) {
      step('pointercancel', true, '手势被取消');
      lowPriority(commitTrace());
      gesture = null;
    }
  }, { capture: true, passive: true });
  window.addEventListener('blur', resetPointers, { passive: true });
  document.addEventListener('visibilitychange', () => { if (document.hidden) resetPointers(); }, { passive: true });
  window.addEventListener('pagehide', resetPointers, { passive: true });

  document.addEventListener('pointerup', event => {
    activePointers.delete(event.pointerId);
    if (inPopup(event)) { step('pointerup 在弹窗内', true, '忽略'); lowPriority(commitTrace()); return; }
    clearTimeout(longPressTimer);
    const start = gesture;
    if (start?.pointerId === event.pointerId) gesture = null;
    const currentSelection = selectionText();
    const ownsSelection = currentSelection && currentSelection !== selectionTextAtDown;
    if (gestureState === 'SELECTION_MODE' || ownsSelection) {
      // Long press / native selection created by this gesture: never open the word panel.
      enterSelectionMode('pointerup 时有选区');
      lowPriority(commitTrace());
      return;
    }
    longPressReached = false;
    if (!trace) startTrace('pointerup', { x: Math.round(event.clientX), y: Math.round(event.clientY) });
    step('B 收到 pointerup', true, { x: Math.round(event.clientX), y: Math.round(event.clientY) });
    if (!start) { step('F 手势判定', false, '没有匹配的 pointerdown（可能被其它脚本拦截）'); lowPriority(commitTrace()); return; }
    const limits = TAP_LIMITS[start.pointerType] || TAP_LIMITS.mouse;
    const metrics = {
      ms: Math.round(event.timeStamp - start.time),
      px: Math.round(Math.hypot(event.clientX - start.x, event.clientY - start.y)),
      moved: start.moved, multi: start.multi, cancelled: start.cancelled, limits
    };
    const tap = Core.isTap(start, { x: event.clientX, y: event.clientY, time: event.timeStamp,
      scrollX, scrollY, pointerId: event.pointerId }, limits);
    if (tap) lastTapAt = Date.now();
    // The click fallback needs the transaction even when classification failed.
    lastPointerUp = { txn: txnId, time: Date.now(), x: event.clientX, y: event.clientY };
    step('F 手势判定', tap, metrics);
    if (!tap) { log('info', 'click event not detected', metrics); lowPriority(commitTrace()); return; }
    if (selectionSeen || Date.now() < selectionHoldUntil) {
      step('E 当前选区', false, '存在选区（或刚清除），本次不点词');
      lowPriority(commitTrace());
      return;
    }
    const hit = wordFromPoint(event.clientX, event.clientY);
    if (hit.word) {
      step('G 坐标识别方法', true, hit.method);
      step('I 取得单词', true, hit.word);
      log('info', 'word extracted', { word: hit.word, method: hit.method });
      lookup(hit.word, hit.anchor, false, { origin: 'tap', raw: hit.raw, proper: Core.isProperNoun(hit.raw) });
    } else {
      step('G 坐标识别方法', false, (hit.reasons || []).join(' | '));
      step('H 是否获得文本节点', false, (hit.reasons || []).join(' | '));
      log('error', 'text extraction failed', { x: Math.round(event.clientX), y: Math.round(event.clientY), reasons: hit.reasons });
      // Do not hide here: closing and reopening is what made the panel flash.
      lowPriority(commitTrace());
    }
  }, { capture: true, passive: true });

  document.addEventListener('click', event => {
    if (inPopup(event)) return;
    if (isBlocked(event)) { hide(); return; }
    if (gestureState === 'SELECTION_MODE') return;
    {
      const currentSelection = selectionText();
      if (currentSelection && currentSelection !== selectionTextAtDown) return;
    }
    if (Date.now() < selectionHoldUntil) return;
    // Recover the interaction that just ended. pointerup publishes it even when the
    // gesture was rejected, so a failed classification no longer kills the fallback.
    const up = lastPointerUp;
    const sameTransaction = up && up.txn === txnId && Date.now() - up.time < 900 &&
      Math.abs(event.clientX - up.x) <= 24 && Math.abs(event.clientY - up.y) <= 24;
    const recentTap = Date.now() - lastTapAt < 900;
    if (!sameTransaction && !recentTap) { log('info', 'DUPLICATE_SUPPRESSED', 'click without a recent tap'); return; }
    if (txnLookedUp || Date.now() - lastLookupAt < 700) return;
    const hit = wordFromPoint(event.clientX, event.clientY);
    if (!hit.word) { hide(); return; }
    if (hit.word === lastWord && Date.now() - lastLookupAt < 900) return;
    log('info', 'word extracted', { word: hit.word, from: 'click', method: hit.method });
    lookup(hit.word, hit.anchor, false, { origin: 'click', raw: hit.raw, proper: Core.isProperNoun(hit.raw) });
  }, { capture: true, passive: true });

  // Mouse double click: the browser usually has the word selected already.
  document.addEventListener('dblclick', event => {
    if (inPopup(event)) return;
    if (lookupSelection('dblclick')) return;
    if (isBlocked(event)) return;
    const hit = wordFromPoint(event.clientX, event.clientY);
    if (hit.word) lookup(hit.word, hit.anchor, false, { origin: 'dblclick', raw: hit.raw, proper: Core.isProperNoun(hit.raw) });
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
    scheduleSelection('mouse', 260);
  }, { capture: true, passive: true });
  document.addEventListener('keyup', event => {
    const selecting = (event.shiftKey && event.key.startsWith('Arrow')) || (event.key === 'a' && (event.ctrlKey || event.metaKey));
    if (selecting) scheduleSelection('keyboard', 380);
  }, { capture: true, passive: true });

  // Document scrolls can fire with no real movement (reflow, sticky headers), so the
  // page-level case compares positions. A nested scroller that moves is always real.
  document.addEventListener('scroll', event => {
    if (event.composedPath().includes(host)) return;
    const moved = g => Math.abs(scrollY - (g?.scrollY || 0)) > 2 || Math.abs(scrollX - (g?.scrollX || 0)) > 2;
    const target = event.target;
    const pageLevel = !target || target === document || target === document.documentElement ||
      target === document.scrollingElement || target === window;
    if (!pageLevel) {
      if (gesture) gesture.cancelled = true;
      hide();
      return;
    }
    if (gesture && moved(gesture)) gesture.cancelled = true;
    if (!lastAnchorScroll || !moved(lastAnchorScroll)) return;
    // The panel must never sit on the text you are scrolling towards: hide it now,
    // then bring it back at the bottom edge once the page has settled.
    if (host.style.display !== 'none' && payloadFor()) {
      scrollRestore = payloadFor();
      hide();
    }
    clearTimeout(scrollIdleTimer);
    scrollIdleTimer = setTimeout(() => {
      const payload = scrollRestore;
      scrollRestore = null;
      if (!payload || lookupLoading || selectionActive()) return;
      state.forceEdge = true;
      renderManager(payload.result, payload.display, payload.options);
      state.forceEdge = false;
    }, 550);
  }, { capture: true, passive: true });
  document.addEventListener('contextmenu', () => { gesture = null; enterSelectionMode('contextmenu'); }, { capture: true, passive: true });
  document.addEventListener('selectstart', () => {
    // Some Android builds fire selectstart for a plain tap; only a real range counts.
    setTimeout(() => { if (selectionText()) { selectionSeen = true; enterSelectionMode('selectstart'); } }, 40);
  }, { capture: true, passive: true });
  document.addEventListener('selectionchange', () => {
    const current = selectionText();
    if (current) {
      // Selection owns the screen: close the word panel even if the range predates this tap.
      selectionSeen = true;
      enterSelectionMode('selectionchange');
    } else if (gestureState === 'SELECTION_MODE') {
      selectionHoldUntil = Date.now() + 400;
      setGestureState('IDLE', '选区已清除');
    }
  }, { passive: true });
  document.addEventListener('keydown', event => { if (event.key === 'Escape') hide(); });
  window.addEventListener('resize', hide, { passive: true });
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
  onlineButton.addEventListener('click', async () => {
    if (!lastWord || !lastAnchor || onlineButton.disabled) return;
    onlineButton.disabled = true;
    onlineButton.textContent = '正在联网…';
    try {
      await lookup(lastWord, lastAnchor, false, {
        origin: 'online-button', raw: lastRaw, proper: Core.isProperNoun(lastRaw), fresh: true
      });
    } finally {
      onlineButton.disabled = false;
      if (onlineButton.textContent === '正在联网…') onlineButton.textContent = '联网补充';
    }
  });
  favoriteButton.addEventListener('click', () => {
    if (!state.entry) return;
    favoriteButton.textContent = saveFavorite(state.entry) ? '已收藏' : '收藏';
  });
  settingsButton.addEventListener('click', async () => {
    try { await askBackground({ type: 'wordtap:settings' }, 4000); }
    catch (_) {
      try { runtime.openOptionsPage?.(); }
      catch (error) { notice.textContent = error.message; }
    }
  });

  /* Native selection translation: reads the browser's own selection and only adds a
     card. It never prevents the default behaviour or clears the range. */
  const selectionTranslator = globalThis.WordTapSelection?.createSelectionTranslator ? globalThis.WordTapSelection.createSelectionTranslator({
    document, window,
    getSettings: () => ({
      selectionMode: settings.selectionMode,
      selectionDelay: settings.selectionDelay,
      translateSelection: settings.translateSelection
    }),
    translate: async text => {
      try {
        // Offline phrases first: instant, no network, and a dictionary meaning beats
        // machine translation for set phrases like "take into account".
        const phrase = Core.normalizePhrase(text);
        if (phrase && engine) {
          const local = await engine.lookup(phrase, { online: false, offline: true }).catch(() => null);
          if (local && local.status === 'ok' && local.entry?.translation) {
            return { status: 'ok', text: local.entry.translation, provider: '词典' };
          }
        }
        const response = await askBackground({ type: 'wordtap:translate', text, target: settings.targetLang || 'zh-CN' }, 20000);
        if (!response || response.status === 'error') throw new Error(response?.message || '翻译失败');
        return { status: 'ok', text: response.text, provider: response.provider };
      } catch (error) {
        return { status: 'error', message: classifyBackgroundError(error.message, text.slice(0, 20)).message };
      }
    },
    lookupWord: (word, rect) => {
      const anchor = rect || lastAnchor || { left: 8, top: 8, right: 8, bottom: 8 };
      lookup(word, { left: anchor.left, top: anchor.top, right: anchor.right, bottom: anchor.bottom }, false, { origin: 'selection' });
    }
  }) : null;

  // One heartbeat per page so the diagnostics page can prove the script really injected.
  storageSet({ lastInjection: { at: Date.now(), href: location.href.slice(0, 200), version: VERSION } }).catch(() => {});
})();
