(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const status = $('save-status');
  if (!globalThis.chrome?.storage?.local) {
    status.textContent = '这是扩展设置页，请在 Kiwi 安装扩展后打开；本地体验请使用阅读体验页。';
    document.querySelectorAll('input,button').forEach(node => { node.disabled = true; });
    return;
  }
  if (chrome.runtime?.getManifest) $('version').textContent = chrome.runtime.getManifest().version;
  let settings = WordTapCore.cleanSettings({});
  const audio = WordTapAudio.createAudioController({
    AudioCtor: typeof window !== 'undefined' ? window.Audio : null
  });
  const voices = WordTapVoice.createVoiceManager({
    synth: window.speechSynthesis, Utterance: window.SpeechSynthesisUtterance,
    getLocal: keys => new Promise(resolve => chrome.storage.local.get(keys, resolve)),
    setLocal: values => new Promise(resolve => chrome.storage.local.set(values, resolve))
  });
  const radios = [...document.querySelectorAll('input[name="mode"]')];
  const linkWords = $('opt-linkwords'), debug = $('opt-debug'), testCard = $('opt-testcard');
  const sourceRadios = [...document.querySelectorAll('input[name="voice-source"]')];
  const selectionRadios = [...document.querySelectorAll('input[name="selection-mode"]')];
  const regionRadios = [...document.querySelectorAll('input[name="region-mode"]')];
  let siteStatus = {};

  const timeText = ms => {
    if (!ms) return '暂无';
    const diff = Date.now() - ms;
    if (diff < 60000) return '刚刚';
    if (diff < 3600000) return `${Math.round(diff / 60000)} 分钟前`;
    if (diff < 86400000) return `${Math.round(diff / 3600000)} 小时前`;
    return new Date(ms).toLocaleString('zh-CN');
  };
  const wordOf = value => String(value || '').slice(0, 60);

  function display(next) {
    settings = WordTapCore.cleanSettings(next);
    radios.forEach(radio => { radio.checked = radio.value === settings.mode; });
    linkWords.checked = settings.linkWords;
    debug.checked = settings.debug;
    testCard.checked = settings.testCard;
    sourceRadios.forEach(radio => { radio.checked = radio.value === settings.voiceSource; });
    $('local-voice-settings').hidden = settings.voiceSource !== 'local';
    selectionRadios.forEach(radio => { radio.checked = radio.value === settings.selectionMode; });
    regionRadios.forEach(radio => { radio.checked = radio.value === settings.regionMode; });
    const select = $('default-site');
    if (globalThis.WordTapSites && select) {
      select.replaceChildren(...WordTapSites.SITES.map(site => {
        const option = document.createElement('option');
        option.value = site.id;
        option.textContent = `${site.label}（${site.region === 'cn' ? '国内' : '海外'}）`;
        option.selected = site.id === settings.defaultSite;
        return option;
      }));
    }
    $('selection-delay').value = String(settings.selectionDelay);
    $('delay-value').textContent = String(settings.selectionDelay);
    for (const id of ['freeDictionary', 'wiktionary', 'youdao', 'merriam', 'collins']) {
      const box = document.getElementById('src-' + id);
      if (box) box.checked = settings.dictionarySources.includes(id);
    }

    status.textContent = '设置已就绪';
  }
  function save(patch) {
    const next = WordTapCore.cleanSettings(Object.assign({}, settings, patch));
    chrome.storage.local.set({ settings: next }, () => {
      status.textContent = chrome.runtime.lastError ? '保存失败，请重试。' : '已保存，下一次点词立即生效';
      display(next);
    });
  }

  /* ---------- pronunciation ---------- */
  function fillVoiceSelect(node, region, selected) {
    const list = voices.voicesFor(region);
    const items = [{ value: '', label: '自动选择（优先本地语音）' }].concat(list.map(voice => ({
      value: voice.name, label: `${voice.name}（${voice.lang}${voice.localService === false ? '，网络语音' : ''}）`
    })));
    node.replaceChildren(...items.map(item => {
      const option = document.createElement('option');
      option.value = item.value;
      option.textContent = item.label;
      option.selected = item.value === (selected || '');
      return option;
    }));
    node.disabled = !list.length;
  }
  function renderVoices() {
    const status = voices.status();
    const audioOk = audio.status().supported;
    const parts = [];
    parts.push(audioOk ? '在线发音：可用（有道音频，无需安装语音包）' : '在线发音：不支持音频播放');
    parts.push(status.supported
      ? `本地语音：共 ${status.total} 个，英语 ${status.english.length} 个（英式 ${status.uk.length} / 美式 ${status.us.length}）`
      : '本地语音：当前浏览器不支持语音合成');
    if (settings.voiceSource === 'online' && audioOk) parts.push('当前使用在线音频');
    if (settings.voiceSource === 'local') parts.push('当前使用本地语音');
    $('voice-status').textContent = parts.join(' · ');
    fillVoiceSelect($('voice-uk'), 'uk', settings.voiceUK);
    fillVoiceSelect($('voice-us'), 'us', settings.voiceUS);
    const list = $('voice-list');
    if (!status.english.length) {
      list.replaceChildren(Object.assign(document.createElement('li'), { className: 'empty', textContent: '设备没有返回英语语音。' }));
    } else {
      list.replaceChildren(...status.english.map(text => {
        const li = document.createElement('li');
        li.textContent = text;
        return li;
      }));
    }
  }
  async function testVoice(region) {
    const out = $('voice-result');
    out.textContent = '播放中…';
    try {
      if (settings.voiceSource === 'local') {
        const result = await voices.speak('beautiful', region, { voiceUK: settings.voiceUK, voiceUS: settings.voiceUS, rate: settings.rate });
        out.textContent = `已播放本地语音：${result.voice}（${result.voiceLang}，语速 ${result.rate}）`;
      } else {
        const result = await audio.play('beautiful', region, { rate: settings.rate });
        out.textContent = `已播放在线音频：${region === 'uk' ? '英式' : '美式'} · ${result.provider}`
          + (result.duration ? ` · ${result.duration.toFixed(1)} 秒` : '');
      }
    } catch (error) {
      out.textContent = error.message;
    }
  }

  /* ---------- website list ---------- */
  function renderSites() {
    const list = $('site-list');
    if (!globalThis.WordTapSites) { list.replaceChildren(Object.assign(document.createElement('li'), { className: 'empty', textContent: '网站模块未加载' })); return; }
    const sites = WordTapSites.SITES;
    list.replaceChildren(...sites.map(site => {
      const li = document.createElement('li');
      const row = document.createElement('label');
      row.className = 'site-row-item';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = settings.enabledSites.includes(site.id);
      box.addEventListener('change', () => {
        const next = new Set(settings.enabledSites);
        if (box.checked) next.add(site.id); else next.delete(site.id);
        save({ enabledSites: [...next] });
      });
      const text = document.createElement('span');
      const name = document.createElement('strong');
      name.textContent = site.label + ' ';
      const note = document.createElement('small');
      note.textContent = `${site.region === 'cn' ? '国内' : '海外'} · ${site.note || ''}`;
      text.append(name, note);
      row.append(box, text);

      const state = siteStatus[site.id]?.state || 'unknown';
      const meta = document.createElement('div');
      meta.className = 'item-meta';
      meta.textContent = state === 'ok' ? '标记：可用' : state === 'down' ? '标记：不可用' : '标记：未验证';

      const actions = document.createElement('div');
      const open = document.createElement('button');
      open.type = 'button';
      open.textContent = '打开';
      open.addEventListener('click', () => window.open(site.url('beautiful'), '_blank', 'noopener'));
      const mark = document.createElement('button');
      mark.type = 'button';
      mark.textContent = state === 'down' ? '标记可用' : '标记不可用';
      mark.addEventListener('click', () => {
        siteStatus = Object.assign({}, siteStatus, { [site.id]: { state: state === 'down' ? 'ok' : 'down', at: Date.now() } });
        chrome.storage.local.set({ siteStatus }, renderSites);
      });
      actions.append(open, mark);
      li.append(row, meta, actions);
      return li;
    }));
  }
  function readPlaceholder() {}

  /* ---------- lists ---------- */
  function renderFavorites(favorites) {
    const list = $('favorites'), items = Object.values(favorites || {}).filter(item => item && item.word)
      .sort((a, b) => (b.time || 0) - (a.time || 0));
    $('fav-count').textContent = items.length ? `${items.length} 个` : '';
    if (!items.length) {
      list.replaceChildren(Object.assign(document.createElement('li'), { className: 'empty', textContent: '还没有收藏。在释义窗口点「收藏」即可加入。' }));
      return;
    }
    list.replaceChildren(...items.map(item => {
      const li = document.createElement('li');
      const head = document.createElement('div');
      head.className = 'item-word';
      head.textContent = item.matched && item.matched !== item.word ? `${item.word} → ${item.matched}` : item.word;
      const body = document.createElement('div');
      body.className = 'item-body';
      body.textContent = [item.phonetic ? `/${item.phonetic}/` : '', item.translation || '（无释义）'].filter(Boolean).join(' · ');
      const meta = document.createElement('div');
      meta.className = 'item-meta';
      meta.textContent = `${item.source === 'online' ? '在线' : item.source === 'both' ? '离线+在线' : '离线'} · ${timeText(item.time)}`;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = '移除';
      remove.addEventListener('click', () => {
        chrome.storage.local.get(['favorites'], stored => {
          const next = Object.assign({}, stored.favorites || {});
          delete next[item.word];
          chrome.storage.local.set({ favorites: next });
        });
      });
      li.append(head, body, meta, remove);
      return li;
    }));
  }
  function renderHistory(history) {
    const list = $('history'), items = (history || []).slice(0, 25);
    $('history-count').textContent = items.length ? `${items.length} 条` : '';
    if (!items.length) {
      list.replaceChildren(Object.assign(document.createElement('li'), { className: 'empty', textContent: '还没有查询记录。' }));
      return;
    }
    list.replaceChildren(...items.map(item => {
      const li = document.createElement('li');
      const head = document.createElement('div');
      head.className = 'item-word';
      head.textContent = wordOf(item.word);
      const body = document.createElement('div');
      body.className = 'item-body';
      body.textContent = item.translation || '（无释义）';
      const meta = document.createElement('div');
      meta.className = 'item-meta';
      meta.textContent = `${item.source === 'online' ? '在线' : item.source === 'both' ? '离线+在线' : '离线'} · ${timeText(item.time)}`;
      const again = document.createElement('button');
      again.type = 'button';
      again.textContent = '再次查询';
      again.addEventListener('click', async () => {
        again.disabled = true;
        again.textContent = '查询中…';
        const result = await testEngine.lookup(item.word);
        again.disabled = false;
        again.textContent = '再次查询';
        body.textContent = result.status === 'ok' ? result.entry.translation : (result.message || '没有查到');
        meta.textContent = `${timeText(Date.now())} · ${result.status === 'ok' ? (result.source === 'online' ? '在线' : '离线') : '失败'}`;
      });
      const favButton = document.createElement('button');
      favButton.type = 'button';
      favButton.textContent = '收藏';
      favButton.addEventListener('click', () => {
        chrome.storage.local.get(['favorites'], stored => {
          const next = Object.assign({}, stored.favorites || {});
          next[item.word] = { word: item.word, phonetic: item.phonetic || '', translation: item.translation || '', source: item.source || 'offline', time: Date.now() };
          chrome.storage.local.set({ favorites: next });
          favButton.textContent = '已收藏';
        });
      });
      li.append(head, body, meta, again, favButton);
      return li;
    }));
  }
  function renderTraces(traces) {
    const node = $('diag-traces');
    const list = (traces || []).slice(0, 3);
    if (!list.length) { node.textContent = '暂无（刷新一个网页并点击单词后再看）'; return; }
    node.textContent = list.map(record => {
      const head = `${timeText(record.at)} · ${record.kind} · ${record.href || ''}`;
      const steps = (record.steps || []).map(step => `${step.ok ? '✓' : '✗'} ${step.name}${step.detail ? ' — ' + step.detail : ''}`).join('\n');
      return head + '\n' + steps;
    }).join('\n\n');
  }
  function renderErrors(debugLog) {
    const node = $('diag-errors');
    const errors = (debugLog || []).filter(item => item.level === 'error').slice(-3);
    node.textContent = errors.length
      ? errors.map(item => `${timeText(item.time)} ${item.message}${item.detail ? ' — ' + item.detail : ''}`).join('\n')
      : '暂无';
  }

  /* ---------- engine for diagnostics ---------- */
  const deps = mode => ({
    core: WordTapCore,
    getLocal: keys => new Promise(resolve => chrome.storage.local.get(keys, values => resolve(
      mode ? Object.assign({}, values, { settings: { mode } }) : values))),
    setLocal: values => new Promise(resolve => chrome.storage.local.set(values, () => resolve())),
    loadShard: async prefix => {
      const response = await fetch(chrome.runtime.getURL(`dict/${prefix}.json`));
      if (!response.ok) throw new Error('词典分片读取失败');
      return response.json();
    },
    // No third-party APIs: any online path is disabled in the settings page.
    fetchOnline: async () => { throw new Error('本扩展不调用在线词典接口'); }
  });
  const testEngine = WordTapEngine.createEngine(deps('offline'));

  async function runOfflineTest(word = 'resilience') {
    const node = $('diag-offline'), button = $('test-offline');
    button.disabled = true;
    node.textContent = '查询中…';
    const started = performance.now();
    try {
      const offlineEngine = WordTapEngine.createEngine(deps('offline'));
      const result = await offlineEngine.lookup(word);
      const ms = Math.round(performance.now() - started);
      node.textContent = result.status === 'ok'
        ? `正常 · ${word} → ${result.entry.translation.slice(0, 40)}（${ms}ms）`
        : `不可用 · ${result.message || result.status}（${ms}ms）`;
    } catch (error) {
      node.textContent = `不可用 · ${error.message}`;
    }
    button.disabled = false;
  }
  // The dictionary site has no CORS headers: this must run in the extension background,
  // exactly like the content script does. A page fetch here would only prove CORS fails.
  function sendToBackground(message, timeout = 9000) {
    return new Promise((resolve, reject) => {
      if (!chrome.runtime?.sendMessage) { reject(new Error('扩展后台接口不可用')); return; }
      let settled = false;
      const timer = setTimeout(() => { if (!settled) { settled = true; reject(new Error('后台 2 秒无响应')); } }, timeout);
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        error ? reject(error) : resolve(value);
      };
      try {
        chrome.runtime.sendMessage(message, response => {
          const error = chrome.runtime.lastError;
          if (error) finish(new Error(error.message));
          else if (!response) finish(new Error('后台没有返回内容'));
          else if (response.status === 'error') finish(new Error(response.message || '后台报告失败'));
          else finish(null, response);
        });
      } catch (error) { finish(error); }
    });
  }
  async function probeBackground() {
    const node = $('diag-background');
    node.textContent = '检查中…';
    const started = performance.now();
    try {
      const pong = await sendToBackground({ type: 'wordtap:ping' }, 2000);
      node.textContent = `正常 · v${pong.version} · 已运行 ${Math.round((pong.uptimeMs || 0) / 1000)} 秒 · ${Math.round(performance.now() - started)}ms`;
      return true;
    } catch (error) {
      const text = String(error.message || '');
      node.textContent = /Receiving end|Could not establish|port closed|Extension context/i.test(text)
        ? `未启动 · ${text}（Kiwi 未运行 MV3 Service Worker，请用 MV2 兼容包）`
        : `不可用 · ${text}`;
      return false;
    }
  }
  const runOnlineTest = null;
  function renderDiagnostics(stored) {
    const injection = stored.lastInjection;
    $('diag-injection').textContent = injection
      ? `已注入 · ${timeText(injection.at)} · v${injection.version || '?'} · ${String(injection.href || '').slice(0, 60)}`
      : '还没有记录：请刷新一个网页后回来看（安装/更新后必须刷新文章页）。';
    const last = (stored.history || [])[0];
    $('diag-last').textContent = last
      ? `${last.word} · ${last.source === 'online' ? '在线' : last.source === 'both' ? '离线+在线' : '离线'} · ${timeText(last.time)}`
      : '暂无';
    renderErrors(stored.debugLog);
    renderTraces(stored.traces);
    voices.ready().then(renderVoices).catch(() => renderVoices());
    chrome.storage.local.get(['siteStatus'], stored => { siteStatus = stored.siteStatus || {}; renderSites(); });
  }

  /* ---------- wiring ---------- */
  chrome.storage.local.get(['settings', 'favorites', 'history', 'debugLog', 'lastInjection', 'traces'], stored => {
    if (chrome.runtime.lastError) { status.textContent = '读取失败，请重新加载扩展。'; return; }
    display(stored.settings);
    $('voice-rate').value = String(settings.rate);
    $('rate-value').textContent = Number(settings.rate).toFixed(2);
    renderFavorites(stored.favorites);
    renderHistory(stored.history);
    renderDiagnostics(stored);
    probeBackground();
    chrome.storage.local.get(['lastInjection'], latest => {
      if (latest.lastInjection) $('diag-injection').textContent =
        `已注入 · ${timeText(latest.lastInjection.at)} · v${latest.lastInjection.version || '?'} · ${String(latest.lastInjection.href || '').slice(0, 60)}`;
    });
    if (!$('diag-offline').textContent.includes('正常')) runOfflineTest();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.settings) display(changes.settings.newValue);
    if (changes.favorites) renderFavorites(changes.favorites.newValue);
    if (changes.history) renderHistory(changes.history.newValue);
    if (changes.debugLog) renderErrors(changes.debugLog.newValue);
    if (changes.traces) renderTraces(changes.traces.newValue);
    if (changes.settings) voices.ready().then(renderVoices).catch(() => {});
    if (changes.lastInjection) {
      const value = changes.lastInjection.newValue;
      $('diag-injection').textContent = value ? `已注入 · ${timeText(value.at)} · v${value.version || '?'} · ${String(value.href || '').slice(0, 60)}` : '还没有记录';
    }
  });
  radios.forEach(radio => radio.addEventListener('change', () => { if (radio.checked) save({ mode: radio.value }); }));
  linkWords.addEventListener('change', () => save({ linkWords: linkWords.checked }));
  debug.addEventListener('change', () => save({ debug: debug.checked }));
  testCard.addEventListener('change', () => save({ testCard: testCard.checked }));
  sourceRadios.forEach(radio => radio.addEventListener('change', () => { if (radio.checked) save({ voiceSource: radio.value }); }));
  selectionRadios.forEach(radio => radio.addEventListener('change', () => { if (radio.checked) save({ selectionMode: radio.value }); }));
  regionRadios.forEach(radio => radio.addEventListener('change', () => { if (radio.checked) save({ regionMode: radio.value }); }));
  $('default-site').addEventListener('change', () => save({ defaultSite: $('default-site').value }));
  $('selection-delay').addEventListener('input', () => { $('delay-value').textContent = $('selection-delay').value; });
  $('selection-delay').addEventListener('change', () => save({ selectionDelay: Number($('selection-delay').value) }));
  for (const id of ['freeDictionary', 'wiktionary', 'youdao', 'merriam', 'collins']) {
    const box = document.getElementById('src-' + id);
    if (!box) continue;
    box.addEventListener('change', () => {
      const next = new Set(settings.dictionarySources);
      if (box.checked) next.add(id); else next.delete(id);
      save({ dictionarySources: [...next] });
    });
  }

  $('clear-cache').addEventListener('click', () => {
    chrome.storage.local.remove('onlineCache', () => {
      $('cache-status').textContent = chrome.runtime.lastError ? '清除失败，请重试。' : '已清除联网缓存，离线词典不受影响。';
    });
  });
  $('clear-history').addEventListener('click', () => chrome.storage.local.set({ history: [] }));
  $('clear-favorites').addEventListener('click', () => chrome.storage.local.set({ favorites: {} }));
  $('clear-debug').addEventListener('click', () => chrome.storage.local.set({ debugLog: [], lastInjection: null, traces: [] }));
  $('voice-uk').addEventListener('change', () => save({ voiceUK: $('voice-uk').value }));
  $('voice-us').addEventListener('change', () => save({ voiceUS: $('voice-us').value }));
  $('voice-rate').addEventListener('input', () => {
    $('rate-value').textContent = Number($('voice-rate').value).toFixed(2);
  });
  $('voice-rate').addEventListener('change', () => save({ rate: Number($('voice-rate').value) }));
  $('test-uk').addEventListener('click', () => testVoice('uk'));
  $('test-us').addEventListener('click', () => testVoice('us'));
  voices.onChange(event => { if (event.type === 'voices') renderVoices(); });
  $('test-offline').addEventListener('click', () => runOfflineTest());

  fetch('dict/meta.json').then(response => response.json()).then(meta => {
    $('dictionary-count').textContent = `内置 ${meta.entries.toLocaleString('zh-CN')} 条英汉单词释义（不含多词短语），无需另行下载。`;
  }).catch(() => {});
})();
