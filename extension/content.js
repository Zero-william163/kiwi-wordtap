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
  const TAP_LIMITS = { touch: { maxMs: 450, maxPx: 14 }, pen: { maxMs: 450, maxPx: 12 }, mouse: { maxMs: 450, maxPx: 9 } };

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
  /* No third-party data APIs: online dictionaries are ordinary public web pages.
     The popup opens them in a new tab; ECDICT stays the only programmatic source. */
  const Sites = globalThis.WordTapSites;
  const siteManager = globalThis.WordTapSiteManager?.createSiteManager
    ? globalThis.WordTapSiteManager.createSiteManager({ getLocal: storageGet, setLocal: storageSet, sites: Sites })
    : null;
  let orderedSites = Sites ? Sites.orderSites({ regionMode: 'auto' }) : [];

  function refreshSites() {
    if (!Sites) return;
    if (!siteManager) {
      orderedSites = Sites.orderSites({ regionMode: settings.regionMode, enabled: settings.enabledSites });
      return;
    }
    siteManager.ordered(settings.regionMode, settings.enabledSites)
      .then(sites => { orderedSites = sites; })
      .catch(() => { orderedSites = Sites.orderSites({ regionMode: settings.regionMode, enabled: settings.enabledSites }); });
  }
  function openSite(siteId, word) {
    const site = Sites?.byId(siteId);
    if (!site || !word) return;
    const url = site.url(word);
    try { window.open(url, '_blank', 'noopener'); } catch (_) {}
    if (siteManager) siteManager.recordOpen(siteId).catch(() => {});
    if (trace) step('打开词典网站', true, `${site.label} ${url}`);
    log('info', 'dictionary site opened', { site: siteId, url });
  }
  function openTranslateSite(siteId, text) {
    const site = Sites?.translateById(siteId);
    if (!site) return;
    try { window.open(site.url(text), '_blank', 'noopener'); } catch (_) {}
    log('info', 'translation site opened', { site: siteId, chars: String(text || '').length });
  }
  refreshSites();
  log('info', engine ? 'dictionary manager initialized' : 'dictionary manager unavailable');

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
    .panel{position:fixed;pointer-events:auto;font:15px/1.55 system-ui,-apple-system,"Noto Sans",sans-serif;letter-spacing:normal;text-align:left;direction:ltr;background:#fff;color:#192840;border:1px solid #cfd9ed;border-radius:14px;box-shadow:0 10px 34px #15234230;overflow:auto;overscroll-behavior:auto;padding:14px 16px 10px;max-width:calc(100vw - 16px);scrollbar-width:thin}
    .heading{display:flex;align-items:flex-start;gap:8px}.word{font-size:23px;font-weight:750;overflow-wrap:anywhere;line-height:1.3;margin:3px 0}.headtext{flex:1;min-width:0}.phonetic{color:#596b86;font-size:13px}
    .close{flex:none;border:0;background:transparent;color:#7b8aa5;font-size:24px;line-height:1;padding:2px 6px;min-width:36px;min-height:36px;border-radius:9px;cursor:pointer}.close:hover{background:#eef2fa}
    .source{font-size:12px;color:#4a6bd8;margin:6px 0 8px;font-weight:650}
    .definition{font-size:16px;white-space:pre-wrap;overflow-wrap:anywhere}
    .definition .english{margin-top:6px;color:#3b4a63;font-size:14px;white-space:pre-wrap}
    .testline{font-size:14px;margin:2px 0}.testline b{font-weight:700}
    .notice{font-size:12px;color:#7a879e;white-space:pre-wrap;margin-top:10px}
    .tabs{display:flex;gap:6px;overflow-x:auto;margin:4px 0 8px;padding-bottom:2px;scrollbar-width:none}
    .tabs button{flex:none;border:1px solid #d6e0f2;background:transparent;color:#4a6bd8;border-radius:999px;padding:5px 10px;font:600 12px system-ui;cursor:pointer}
    .tabs button[aria-selected="true"]{background:#e8efff;border-color:#b9cdf5}
    .online-block{position:relative;margin-bottom:10px;padding-right:96px}
    .block-title{font-size:12px;color:#4a6bd8;font-weight:700;margin:2px 0 6px}
    .site.primary{width:100%;min-height:44px;font-size:14px;background:#e8efff;border-color:#b9cdf5}
    .cycle{position:absolute;right:12px;top:12px;min-height:32px;padding:4px 8px;font-size:12px}
    .others{margin-top:6px}
    .others summary{font-size:12px;color:#5b6c87;cursor:pointer;padding:4px 0}
    .others .site-row{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}
    .site-row .site{min-height:36px;font-size:12px;padding:5px 9px}
    .section{border-top:1px dashed #e2e9f6;padding-top:8px;margin-top:8px}
    .section:first-child{border-top:0;padding-top:0;margin-top:0}
    .source-head{display:flex;justify-content:space-between;gap:8px;font-size:12px;color:#4a6bd8;font-weight:700;margin-bottom:4px}
    .source-head .state{color:#8794a8;font-weight:600}
    .pos{font-size:12px;color:#7a879e;margin:4px 0 0}
    .def{margin:2px 0;padding-left:10px;text-indent:-10px}
    .ex{font-size:12px;color:#6c7a90;margin:2px 0 6px 10px}
    .merriam-ok{font-size:12px}
    .empty{color:#8794a8;font-size:13px}
    .actions{display:flex;flex-wrap:wrap;gap:6px;margin-top:12px;padding-top:10px;border-top:1px solid #e6ecf7}
    .actions button{border:1px solid #d6e0f2;background:#f6f9ff;color:#28406d;border-radius:9px;padding:8px 12px;min-height:40px;font:600 13px system-ui;cursor:pointer}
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

  function showState(word, anchor, display) {
    lastWord = word;
    lastRaw = display || word;
    lastAnchor = anchor;
    lastAnchorScroll = { scrollX, scrollY };
    wordNode.textContent = lastRaw;
    phonetic.textContent = '';
    definition.replaceChildren();
    host.style.setProperty('display', 'block', 'important');
    position();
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
  const state = { entry: null, siteOverride: '', lastRender: null };
  function entryLines(entry) {
    if (!entry || typeof entry.translation !== 'string') return [];
    return entry.translation.split('\n').map(line => line.trim()).filter(Boolean);
  }
  function firstDefinitionText(result) {
    const lines = entryLines(result && result.entry);
    return lines.length ? lines[0].slice(0, 300) : '';
  }
  /* Online-first presentation: dictionary website buttons first, then the offline
     ECDICT entry. Nothing here claims an online definition was fetched. */
  function renderEntry(result, display, options) {
    state.lastRender = { result, display, options };
    const shown = display || result.word || '';
    const entry = result.entry || {};
    const matched = result.matched && result.matched !== result.word ? result.matched : '';
    wordNode.textContent = matched ? `${shown} → ${matched}` : shown;
    const uk = entry.ukPhonetic || '', us = entry.usPhonetic || '', generic = entry.phonetic || '';
    phonetic.textContent = (uk || us)
      ? [uk ? `英 /${uk}/` : '', us ? `美 /${us}/` : ''].filter(Boolean).join('　')
      : (generic ? `/${generic}/（通用音标）` : '');

    const blocks = [];
    const sites = orderedSites;
    let preferred = null;
    if (Sites && settings.mode !== 'offline' && sites.length) {
      preferred = sites.find(site => site.id === (state.siteOverride || settings.defaultSite)) || sites[0];
      const online = el('div', 'online-block');
      const head = el('div', 'block-title');
      head.textContent = `在线词典 · 默认「${(sites.find(site => site.id === settings.defaultSite) || preferred).label}」`;
      online.append(head);
      const primary = el('button', 'site primary', `在 ${preferred.label} 查「${result.word || shown}」`);
      primary.type = 'button';
      primary.addEventListener('click', () => openSite(preferred.id, result.word || shown));
      online.append(primary);
      if (sites.length > 1) {
        const cycle = el('button', 'cycle', '换一个词典');
        cycle.type = 'button';
        cycle.addEventListener('click', () => {
          const index = sites.findIndex(site => site.id === preferred.id);
          state.siteOverride = sites[(index + 1) % sites.length].id;
          if (state.lastRender) renderEntry(state.lastRender.result, state.lastRender.display, state.lastRender.options);
        });
        const details = el('details', 'others');
        const summary = document.createElement('summary');
        summary.textContent = `其他词典（${sites.length - 1}）`;
        const row = el('div', 'site-row');
        for (const site of sites) {
          if (site.id === preferred.id) continue;
          const button = el('button', 'site', site.label);
          button.type = 'button';
          button.title = site.note || '';
          button.addEventListener('click', () => openSite(site.id, result.word || shown));
          row.append(button);
        }
        details.append(summary, row);
        online.append(cycle, details);
      }
      blocks.push(online);
      source.textContent = `在线词典 · ${preferred.label}`;
    } else if (settings.mode === 'offline') {
      source.textContent = '仅离线模式';
    }

    const offline = el('div', 'offline-block');
    offline.append(el('div', 'block-title', '离线词典 · ECDICT'));
    if (result.status === 'ok') {
      const lines = entryLines(entry);
      lines.slice(0, 8).forEach((line, index) => offline.append(el('div', 'def', `${index + 1}. ${line}`)));
      if (lines.length > 8) offline.append(el('div', 'empty', `还有 ${lines.length - 8} 条释义`));
    } else if (result.status === 'miss') {
      offline.append(el('div', 'empty', 'ECDICT 未收录这个词；可用上面的在线词典查询。'));
    } else {
      offline.append(el('div', 'empty', result.message || '离线词典暂时不可用'));
    }
    blocks.push(offline);
    definition.replaceChildren(...blocks);

    const hints = [];
    if (options.count > 1) hints.push(`选中了 ${options.count} 个词，这里显示第一个词。`);
    if (options.origin === 'link') hints.push('这个词是链接文字：单指点词不影响原链接跳转。');
    if (options.proper && result.status !== 'ok') {
      hints.push(`「${shown}」首字母大写，可能是人名或专有名词；词典不提供人物资料，也不会编造。`);
    }
    if (result.status !== 'ok' && preferred) {
      hints.unshift(`离线词典未收录这个词，已临时改用「${preferred.label}」；下次查词仍使用默认词典。`);
    }
    hints.push('滑动文章、轻点空白或按 Esc 收起');
    notice.textContent = hints.filter(Boolean).join('\n');

    favoriteButton.textContent = favorites[result.word || shown] ? '已收藏' : '收藏';
    favoriteButton.disabled = false;
    onlineButton.hidden = settings.mode === 'offline';
    onlineButton.textContent = '打开词典';
    onlineButton.disabled = false;
    state.entry = {
      word: result.word || shown, phonetic: uk || generic,
      translation: firstDefinitionText(result) || (result.status === 'miss' ? '（ECDICT 未收录）' : ''),
      source: 'ECDICT', matched: matched || result.word || shown
    };
  }
  function popupVisible() {
    return getComputedStyle(host).display !== 'none' && panel.getBoundingClientRect().height > 0;
  }

  async function lookup(word, anchor, online = false, options = {}) {
    const request = ++sequence;
    lastLookupAt = Date.now();
    // A dictionary substitution only lasts for this word; the next lookup uses the default again.
    state.siteOverride = '';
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
      const result = engine
        ? await engine.lookup(word, { online: false, offline: true })
        : { status: 'error', word, message: '离线词典未加载' };
      if (request !== sequence) { log('info', 'stale result ignored', word); return; }
      renderEntry(result, display, options);
      if (result.status === 'ok') {
        log('info', 'offline entry received', { word, ms: Date.now() - started });
        lowPriority(pushHistory({
          word, translation: firstDefinitionText(result), source: 'ECDICT',
          phonetic: (result.entry && result.entry.phonetic) || ''
        }));
        if (trace) step('L 弹窗已显示', popupVisible(), { source: 'ECDICT', ms: Date.now() - started });
      } else {
        if (trace) step('L 弹窗已显示（仅在线入口）', popupVisible(), result.status);
        log('info', 'no offline entry', { word, status: result.status });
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
    if (distance > 9) gesture.moved = true;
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
    const start = gesture;
    if (start?.pointerId === event.pointerId) gesture = null;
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
    step('F 手势判定', tap, metrics);
    if (!tap) { log('info', 'click event not detected', metrics); lowPriority(commitTrace()); return; }
    if (selectionActive()) { step('E 当前选区', false, '存在选区，交给选区查询'); lowPriority(commitTrace()); return; }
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
      hide();
      lowPriority(commitTrace());
    }
  }, { capture: true, passive: true });

  document.addEventListener('click', event => {
    if (inPopup(event)) return;
    if (isBlocked(event)) { hide(); return; }
    if (selectionActive()) return;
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
    if (host.style.display !== 'none' && lastAnchorScroll && moved(lastAnchorScroll)) hide();
  }, { capture: true, passive: true });
  document.addEventListener('contextmenu', () => { gesture = null; hide(); }, { capture: true, passive: true });
  document.addEventListener('keydown', event => { if (event.key === 'Escape') hide(); });
  window.addEventListener('resize', hide, { passive: true });
  window.visualViewport?.addEventListener('resize', () => {
    if (viewportFrame) return;
    viewportFrame = requestAnimationFrame(() => { viewportFrame = 0; hide(); });
  }, { passive: true });
  chrome.storage?.onChanged?.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.settings) {
      settings = Core.cleanSettings(changes.settings.newValue);
      refreshSites();
      hide();
    }
    if (changes.favorites) { favorites = changes.favorites.newValue || favorites; if (lastWord) favoriteButton.textContent = favorites[lastWord] ? '已收藏' : '收藏'; }
  });
  closeButton.addEventListener('click', hide);
  onlineButton.addEventListener('click', () => {
    if (!lastWord) return;
    const site = orderedSites[0];
    if (site) openSite(site.id, lastWord);
    else notice.textContent = '没有启用的在线词典，请在设置里打开至少一个。';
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
    getSettings: () => ({ selectionDelay: settings.selectionDelay }),
    getTranslateSites: () => (Sites ? Sites.TRANSLATE_SITES : []),
    openTranslate: (siteId, text) => openTranslateSite(siteId, text),
    lookupWord: (word, rect) => {
      const anchor = rect || lastAnchor || { left: 8, top: 8, right: 8, bottom: 8 };
      lookup(word, { left: anchor.left, top: anchor.top, right: anchor.right, bottom: anchor.bottom }, false, { origin: 'selection' });
    }
  }) : null;

  // One heartbeat per page so the diagnostics page can prove the script really injected.
  storageSet({ lastInjection: { at: Date.now(), href: location.href.slice(0, 200), version: VERSION } }).catch(() => {});
})();
