'use strict';
// The same script also runs as a non-persistent MV2 background page in the compatibility build.
if (typeof importScripts === 'function') importScripts('core.js', 'engine.js');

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

async function fetchOnline(word) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    // Fixed public endpoint: never accept a URL, article text, or page URL from a content script.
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

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || !message || typeof message !== 'object') return false;
  if (message.type === 'wordtap:lookup') {
    engine.lookup(message.word, { online: message.online === true })
      .then(sendResponse, () => sendResponse({ status: 'error', message: '查词失败，请刷新文章后重试。' }));
    return true;
  }
  if (message.type === 'wordtap:online') {
    // Optional accelerator for the content script: it reaches the network from the
    // extension context, so a strict page CSP cannot block it.
    const word = WordTapCore.normalizeWord(message.word);
    if (!word) { sendResponse({ status: 'error', message: '请轻点一个英文单词' }); return false; }
    fetchOnline(word).then(sendResponse, error => sendResponse({ status: 'error', message: error?.message || '联网查词失败' }));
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
