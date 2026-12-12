/* Diagnostic probe for the 「点词」 extension. Shipped only in the self-check build.
   It never changes article content: it reports whether the content script loaded,
   whether the dictionary shard can be read, and what element a tap actually hit. */
(function () {
  'use strict';
  const ID = 'wordtap-diagnostic';
  if (document.getElementById(ID)) return;

  const box = document.createElement('div');
  box.id = ID;
  box.setAttribute('data-wordtap-ignore', '');
  box.style.cssText = [
    'all:initial', 'position:fixed', 'left:8px', 'top:8px', 'z-index:2147483646',
    'font:12px/1.5 system-ui,sans-serif', 'background:#0d1b2a', 'color:#e8f0ff',
    'border:1px solid #35507a', 'border-radius:10px', 'padding:8px 10px',
    'max-width:min(300px,calc(100vw - 32px))', 'box-shadow:0 4px 18px #0006',
    'pointer-events:auto', 'white-space:pre-wrap', 'overflow-wrap:anywhere'
  ].join(';');

  const title = document.createElement('div');
  title.textContent = '点词自查 · 1.0.2';
  title.style.cssText = 'all:initial;font:700 13px system-ui,sans-serif;color:#9fd2ff;display:block;margin-bottom:4px';
  const body = document.createElement('div');
  body.style.cssText = 'all:initial;font:12px/1.55 system-ui,sans-serif;color:#e8f0ff;display:block;white-space:pre-wrap';
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = '×';
  close.setAttribute('aria-label', '关闭自查面板');
  close.style.cssText = 'all:initial;position:absolute;right:4px;top:2px;font:16px system-ui;color:#9fd2ff;padding:6px 8px;cursor:pointer';
  box.append(title, body, close);
  close.addEventListener('click', () => box.remove());

  const lines = [];
  const show = () => { body.textContent = lines.join('\n'); };
  const push = text => { lines.push(text); show(); };

  function describe(element) {
    if (!element) return '无';
    const tag = element.tagName.toLowerCase();
    const id = element.id ? '#' + element.id : '';
    const cls = typeof element.className === 'string' && element.className
      ? '.' + element.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
    return tag + id + cls;
  }
  // Report anything stacked above the article at the tap point: that is how a
  // subtitle/other overlay makes a tap "do nothing".
  function overlaysAt(x, y) {
    const stack = document.elementsFromPoint(x, y) || [];
    const found = [];
    for (const element of stack.slice(0, 4)) {
      if (element.id === ID || element.closest('#' + ID)) continue;
      const style = getComputedStyle(element);
      const fixed = style.position === 'fixed' || style.position === 'sticky';
      const big = element.getBoundingClientRect().width > innerWidth * 0.5;
      if (fixed && big) found.push(describe(element) + '(固定层)');
    }
    return found;
  }
  function caretWord(x, y) {
    let node, offset;
    if (document.caretPositionFromPoint) {
      const caret = document.caretPositionFromPoint(x, y);
      node = caret?.offsetNode; offset = caret?.offset;
    } else if (document.caretRangeFromPoint) {
      const range = document.caretRangeFromPoint(x, y);
      node = range?.startContainer; offset = range?.startOffset;
    }
    if (!node) return '取词失败：光标处没有文字节点';
    if (node.nodeType !== Node.TEXT_NODE) return '取词失败：光标停在 ' + describe(node.parentElement || node) + '（不是文字）';
    const text = node.textContent || '';
    const around = text.slice(Math.max(0, offset - 12), offset + 12).replace(/\s+/g, ' ');
    return '文字节点正常：“' + around + '”';
  }
  function popupShown() {
    const host = document.getElementById('wordtap-dictionary-popup');
    if (!host) return '释义框元素不存在';
    return getComputedStyle(host).display === 'none' ? '释义框未显示' : '释义框已显示';
  }

  (document.body || document.documentElement).append(box);
  push('内容脚本：已注入');
  push('文章元素：' + (document.querySelector('article') ? '有 <article>' : '无 <article>'));
  const words = (document.body.innerText || '').split(/\s+/).filter(word => /^[A-Za-z]{3,}$/.test(word)).length;
  push('可点英文词：约 ' + words + ' 个');

  // Can this page actually read the dictionary shards?
  lines.push('词典读取：检查中…');
  show();
  const dictLine = lines.length - 1;
  const setDict = text => { lines[dictLine] = text; show(); };
  try {
    fetch(chrome.runtime.getURL('dict/a_.json'))
      .then(response => setDict('词典读取：' + (response.ok ? '成功' : 'HTTP ' + response.status)))
      .catch(error => setDict('词典读取：失败（' + (error.message || error) + '）'));
  } catch (error) {
    setDict('词典读取：失败（' + (error.message || error) + '）');
  }

  let count = 0;
  document.addEventListener('pointerup', event => {
    if (event.composedPath().includes(box)) return;
    const x = Math.round(event.clientX), y = Math.round(event.clientY);
    count += 1;
    if (count > 3) return; // keep the panel readable; 4 taps are enough
    const hit = document.elementFromPoint(x, y);
    const overlays = overlaysAt(x, y);
    setTimeout(() => {
      push('第' + count + '次点击 (' + x + ',' + y + ')');
      push('  命中：' + describe(hit));
      push('  ' + caretWord(x, y));
      if (overlays.length) push('  覆盖层：' + overlays.join(' / '));
      push('  ' + popupShown());
    }, 500);
  }, { capture: true, passive: true });
})();
