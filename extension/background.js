'use strict';
// The same script also runs as a non-persistent MV2 background page in the compatibility build.
// All cross-origin requests live here: pages only ever send a word or a selected phrase.
if (typeof importScripts === 'function') importScripts('core.js', 'engine.js', 'online.js', 'online-dictionaries.js');

function storageGet(keys) {
  return new Promise((resolve, reject) => chrome.storage.local.get(keys, values => {
    const error = chrome.runtime.lastError;
    error ? reject(new Error(error.message)) : resolve(values);
  }));
}
function storageSet(values) {
  return new Promise((resolve, reject) => chrome.storage.local.set(values, () => {
    const error = chrome.runtime.lastError;
    error ? reject(new Error(error.message)) : resolve();
  }));
}

// Pronunciation: Youdao's EC endpoint (no key, real dictionary entries).
async function fetchOnline(word) {
  if (!globalThis.WordTapOnline) throw new Error('在线词典模块未加载');
  return WordTapOnline.youdaoLookup(word);
}

const engine = WordTapEngine.createEngine({
  core: WordTapCore, getLocal: storageGet, setLocal: storageSet,
  loadShard: async prefix => {
    if (!/^[a-z][a-z_]$/.test(prefix)) throw new Error('无效词典分片');
    const response = await fetch(chrome.runtime.getURL(`dict/${prefix}.json`));
    if (!response.ok) {
      if (response.status === 404) return { entries: {}, aliases: {} };
      throw new Error('离线词典读取失败');
    }
    return response.json();
  },
  fetchOnline: fetchOnline
});

const STARTED_AT = Date.now();

/* Text translation for whole selections. Deliberately separate from the dictionaries:
   machine translation of a sentence is never presented as a dictionary definition. */
async function translateText(text, target) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) throw new Error('没有可翻译的文字');
  const paragraphs = clean.split(/\n+/);
  const chunks = [];
  for (const paragraph of paragraphs) {
    let rest = paragraph;
    while (rest.length > 450) {
      // Cut at a sentence boundary when possible so meaning is not split mid-clause.
      const window = rest.slice(0, 450);
      const cut = Math.max(window.lastIndexOf('. '), window.lastIndexOf('! '), window.lastIndexOf('? '), window.lastIndexOf('; '));
      const index = cut > 120 ? cut + 1 : 450;
      chunks.push(rest.slice(0, index).trim());
      rest = rest.slice(index).trim();
    }
    if (rest) chunks.push(rest);
  }
  if (!chunks.length) throw new Error('没有可翻译的文字');
  const output = [];
  for (const chunk of chunks) {
    const url = new URL('https://api.mymemory.translated.net/get');
    url.searchParams.set('q', chunk);
    url.searchParams.set('langpair', 'en|' + (target || 'zh-CN'));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch(url.href, {
        signal: controller.signal, credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store'
      });
      if (response.status === 429) throw new Error('翻译服务今日免费额度已用完');
      if (!response.ok) throw new Error('翻译服务返回 HTTP ' + response.status);
      const json = await response.json();
      const status = Number(json?.responseStatus);
      if (status === 429 || status === 403) throw new Error('翻译服务今日免费额度已用完');
      const translated = json?.responseData?.translatedText;
      if (typeof translated !== 'string' || !translated.trim()) throw new Error('翻译服务没有返回内容');
      output.push(translated.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').trim());
    } catch (error) {
      if (error.name === 'AbortError') throw new Error('翻译请求超时（10 秒）');
      throw error;
    } finally { clearTimeout(timer); }
  }
  return { text: output.join('\n'), chunks: chunks.length, provider: 'MyMemory' };
}

async function briefLookup(word) {
  const url = new URL('https://dict.youdao.com/suggest');
  url.searchParams.set('num', '1');
  url.searchParams.set('ver', '3.0');
  url.searchParams.set('doctype', 'json');
  url.searchParams.set('cache', 'false');
  url.searchParams.set('le', 'en');
  url.searchParams.set('q', word);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const response = await fetch(url.href, { signal: controller.signal, credentials: 'omit', cache: 'no-store' });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const data = await response.json();
    const entry = (data?.data?.entries || []).find(item => String(item.entry).toLowerCase() === word) || data?.data?.entries?.[0];
    const explain = String(entry?.explain || '').replace(/\.\.\.$/, '').trim();
    if (!explain) throw new Error('未收录');
    return { status: 'ok', word, explain, provider: 'youdao-suggest' };
  } catch (error) {
    if (error.name === 'AbortError') throw new Error('联网查词超时（6 秒）');
    throw error;
  } finally { clearTimeout(timer); }
}

/* One tiny request per background start warms DNS + TCP + TLS so the first real
   lookup reuses the socket (~80ms saved). 257 bytes, never repeated on a timer. */
function warmConnection() {
  briefLookup('beautiful').catch(() => {});
}

setTimeout(warmConnection, 1200);

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || !message || typeof message !== 'object') return false;
  if (message.type === 'wordtap:ping') {
    // Proves the background really executed, and how long it has been alive.
    sendResponse({ ok: true, version: chrome.runtime.getManifest?.().version || '',
      startedAt: STARTED_AT, uptimeMs: Date.now() - STARTED_AT,
      online: Boolean(globalThis.WordTapOnline), dictionaries: Boolean(globalThis.WordTapDictionaries) });
    return false;
  }
  if (message.type === 'wordtap:lookup') {
    engine.lookup(message.word, { online: message.online === true })
      .then(sendResponse, () => sendResponse({ status: 'error', message: '查词失败，请刷新文章后重试。' }));
    return true;
  }
  if (message.type === 'wordtap:online') {
    const word = WordTapCore.normalizeWord(message.word);
    if (!word) { sendResponse({ status: 'error', message: '请轻点一个英文单词' }); return false; }
    fetchOnline(word).then(sendResponse,
      error => sendResponse({ status: 'error', message: error?.message || '在线词典请求失败' }));
    return true;
  }
  if (message.type === 'wordtap:brief') {
    const word = WordTapCore.normalizeWord(message.word);
    if (!word) { sendResponse({ status: 'error', message: '请轻点一个英文单词' }); return false; }
    briefLookup(word).then(sendResponse, error => sendResponse({ status: 'error', message: error?.message || '在线词典暂不可用' }));
    return true;
  }
  if (message.type === 'wordtap:dict') {
    // Multi-dictionary aggregation. Each provider reports its own state.
    const word = WordTapCore.normalizeWord(message.word);
    if (!word) { sendResponse({ status: 'error', message: '请轻点一个英文单词' }); return false; }
    if (!globalThis.WordTapDictionaries) {
      sendResponse({ status: 'error', message: '多词典模块未加载' });
      return false;
    }
    storageGet(['settings']).then(stored => {
      const settings = WordTapCore.cleanSettings(stored.settings);
      const sources = Array.isArray(settings.dictionarySources) ? settings.dictionarySources : undefined;
      return WordTapDictionaries.lookupAll(word, {
        sources, keys: { merriam: settings.merriamKey || '', collins: settings.collinsKey || '' }
      });
    }).then(results => sendResponse({ status: 'ok', word, results }),
      error => sendResponse({ status: 'error', message: error?.message || '多词典查询失败' }));
    return true;
  }
  if (message.type === 'wordtap:translate') {
    const text = typeof message.text === 'string' ? message.text : '';
    translateText(text, message.target)
      .then(result => sendResponse(Object.assign({ status: 'ok' }, result)),
        error => sendResponse({ status: 'error', message: error?.message || '翻译失败' }));
    return true;
  }
  if (message.type === 'wordtap:settings') {
    chrome.runtime.openOptionsPage(() => {
      const error = chrome.runtime.lastError;
      sendResponse({ ok: !error, message: error?.message || '' });
    });
    return true;
  }
  return false;
});
