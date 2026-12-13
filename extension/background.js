'use strict';
// This extension deliberately uses no third-party data APIs. The background page only
// answers a health ping and opens the settings page; all dictionary websites are opened
// as ordinary tabs by the content script.
const STARTED_AT = Date.now();

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || !message || typeof message !== 'object') return false;
  if (message.type === 'wordtap:ping') {
    sendResponse({ ok: true, version: chrome.runtime.getManifest?.().version || '',
      startedAt: STARTED_AT, uptimeMs: Date.now() - STARTED_AT });
    return false;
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
