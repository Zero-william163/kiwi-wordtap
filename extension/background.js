'use strict';
// The same script also runs as a non-persistent MV2 background page in the compatibility build.
// The background is optional: the content script owns the offline dictionary and only asks
// here for the online provider (which needs extension host permissions to avoid CORS).
if (typeof importScripts === 'function') importScripts('core.js', 'engine.js', 'online.js');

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

// Online dictionary: Youdao's EC endpoint (no key, real dictionary entries).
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

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || !message || typeof message !== 'object') return false;
  if (message.type === 'wordtap:ping') {
    // Proves the background really executed, and how long it has been alive.
    sendResponse({ ok: true, version: chrome.runtime.getManifest?.().version || '',
      startedAt: STARTED_AT, uptimeMs: Date.now() - STARTED_AT, online: Boolean(globalThis.WordTapOnline) });
    return false;
  }
  if (message.type === 'wordtap:lookup') {
    engine.lookup(message.word, { online: message.online === true })
      .then(sendResponse, () => sendResponse({ status: 'error', message: '查词失败，请刷新文章后重试。' }));
    return true;
  }
  if (message.type === 'wordtap:online') {
    // Optional accelerator for the content script: the request runs in the extension
    // context, so page CORS cannot block the dictionary site.
    const word = WordTapCore.normalizeWord(message.word);
    if (!word) { sendResponse({ status: 'error', message: '请轻点一个英文单词' }); return false; }
    fetchOnline(word).then(sendResponse,
      error => sendResponse({ status: 'error', message: error?.message || '在线词典请求失败' }));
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
