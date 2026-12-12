(function () {
  'use strict';
  const status = document.getElementById('save-status');
  const radios = [...document.querySelectorAll('input[name="mode"]')];
  const cacheButton = document.getElementById('clear-cache');
  if (globalThis.chrome?.runtime?.getManifest) {
    document.getElementById('version').textContent = chrome.runtime.getManifest().version;
  }
  if (!globalThis.chrome?.storage?.local) {
    status.textContent = '这是扩展设置页，请在 Kiwi 安装扩展后打开；本地体验请使用阅读体验页。';
    radios.forEach(radio => { radio.disabled = true; });
    cacheButton.disabled = true;
    return;
  }
  function display(settings) {
    const mode = WordTapCore.cleanSettings(settings).mode;
    radios.forEach(radio => { radio.checked = radio.value === mode; });
  }
  chrome.storage.local.get(['settings'], result => {
    if (chrome.runtime.lastError) { status.textContent = '读取失败，请重新加载扩展。'; return; }
    display(result.settings);
    status.textContent = '设置已就绪';
  });
  radios.forEach(radio => radio.addEventListener('change', () => {
    if (!radio.checked) return;
    const settings = WordTapCore.cleanSettings({ mode: radio.value });
    chrome.storage.local.set({ settings }, () => {
      status.textContent = chrome.runtime.lastError ? '保存失败，请重试。' : '已保存，下一次点词立即生效';
    });
  }));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.settings) display(changes.settings.newValue);
  });
  cacheButton.addEventListener('click', () => {
    cacheButton.disabled = true;
    chrome.storage.local.remove('onlineCache', () => {
      document.getElementById('cache-status').textContent = chrome.runtime.lastError ? '清除失败，请重试。' : '已清除联网缓存，离线词典不受影响。';
      cacheButton.disabled = false;
    });
  });
  fetch('dict/meta.json').then(response => response.json()).then(meta => {
    document.getElementById('dictionary-count').textContent = `内置 ${meta.entries.toLocaleString('zh-CN')} 条英汉单词释义（不含多词短语），无需另行下载。`;
  }).catch(() => {});
})();
