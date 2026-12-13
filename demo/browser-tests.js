(function () {
  'use strict';
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const state = window.__wordtapDemo;
  let pointerId = 20;
  const host = () => document.getElementById('wordtap-dictionary-popup');
  const visible = () => host() && getComputedStyle(host()).display !== 'none';
  const text = () => state.shadow?.textContent || '';
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  function point(element) {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const index = node.textContent.search(/[a-z]/i);
      if (index < 0) continue;
      const range = document.createRange(); range.setStart(node, index + 1); range.setEnd(node, index + 2);
      const rect = range.getBoundingClientRect();
      if (rect.width && rect.height) return { x: (rect.left + rect.right) / 2, y: (rect.top + rect.bottom) / 2 };
    }
    const rect = element.getBoundingClientRect();
    return { x: (rect.left + rect.right) / 2, y: (rect.top + rect.bottom) / 2 };
  }
  function dispatch(target, type, coords, extra = {}) {
    const event = new PointerEvent(type, { bubbles: true, composed: true, cancelable: true,
      pointerType: 'touch', pointerId, isPrimary: true, button: 0, buttons: type === 'pointerup' ? 0 : 1,
      clientX: coords.x, clientY: coords.y, ...extra });
    const allowed = target.dispatchEvent(event);
    return allowed && !event.defaultPrevented;
  }
  async function prepare(element) {
    window.getSelection().removeAllRanges();
    element.scrollIntoView({ block: 'center', behavior: 'instant' });
    await sleep(90);
  }
  async function tap(element, wait = 100) {
    pointerId++;
    const coords = point(element);
    dispatch(element, 'pointerdown', coords);
    dispatch(element, 'pointerup', coords);
    await sleep(wait);
  }
  async function close() {
    state.shadow?.querySelector('.close')?.click();
    await sleep(10);
  }
  async function waitText(fragment, timeout = 2500) {
    const start = performance.now();
    while (!text().includes(fragment)) {
      if (performance.now() - start > timeout) throw new Error(`未显示 ${fragment}`);
      await sleep(30);
    }
  }
  const tests = [
    ['轻点正文单词出现中文离线释义，原文结构不变', async () => {
      const target = document.getElementById('resilience-word');
      const onlineBefore = state.online.length;
      const original = target.innerHTML;
      await prepare(target); await tap(target); await waitText('恢复');
      assert(visible(), '释义弹窗未出现');
      assert(state.lookups.at(-1).word === 'resilience', '没有只查询单词');
      assert(text().includes('ECDICT'), '未使用离线词典');
      assert(target.innerHTML === original, '修改了原文章文字结构');
      assert(state.online.length === onlineBefore, '离线命中不应联网');
      const rect = state.shadow.querySelector('.panel').getBoundingClientRect();
      assert(rect.left >= 0 && rect.right <= innerWidth + 1 && rect.top >= 0 && rect.bottom <= innerHeight + 1, '弹窗超出屏幕');
      await close();
    }],
    ['滑动、移出去再移回、取消手势都不查词，且不阻止默认事件', async () => {
      const target = document.getElementById('resilience-word');
      await prepare(target); const start = state.lookups.length; const coords = point(target);
      pointerId++;
      assert(dispatch(target, 'pointerdown', coords), '阻止了按下事件');
      assert(dispatch(target, 'pointermove', { x: coords.x, y: coords.y + 50 }), '阻止了滑动事件');
      assert(dispatch(target, 'pointermove', coords), '阻止了移回事件');
      assert(dispatch(target, 'pointerup', coords), '阻止了抬起事件');
      await sleep(70);
      assert(state.lookups.length === start, '滑动后误触查词');
      pointerId++; dispatch(target, 'pointerdown', coords); dispatch(target, 'pointercancel', coords); dispatch(target, 'pointerup', coords);
      await sleep(40); assert(state.lookups.length === start, '取消手势误触查词');
    }],
    ['长按选词与双指缩放不触发查词', async () => {
      const target = document.getElementById('resilience-word');
      await prepare(target); const start = state.lookups.length; const coords = point(target);
      pointerId++; dispatch(target, 'pointerdown', coords); await sleep(460); dispatch(target, 'pointerup', coords);
      await sleep(50); assert(state.lookups.length === start, '长按误触');
      pointerId++; const firstId = pointerId;
      dispatch(target, 'pointerdown', coords);
      pointerId++; dispatch(target, 'pointerdown', coords, { isPrimary: false });
      dispatch(target, 'pointerup', coords, { isPrimary: false });
      pointerId = firstId; dispatch(target, 'pointerup', coords);
      await sleep(50); assert(state.lookups.length === start, '双指误触');
    }],
    ['链接、按钮、输入框、可编辑内容保持原行为', async () => {
      for (const id of ['test-link', 'page-button', 'test-input', 'editable']) {
        const target = document.getElementById(id); await prepare(target);
        const before = state.lookups.length; await tap(target);
        assert(state.lookups.length === before, `${id} 误触查词`);
      }
      document.getElementById('page-button').click();
      assert(document.getElementById('button-status').textContent.includes('正常'), '按钮失效');
    }],
    ['文字选择不被清除，且选择存在时不查词', async () => {
      const target = document.getElementById('resilience-word'); await prepare(target);
      const range = document.createRange(); range.selectNodeContents(target);
      const selection = window.getSelection(); selection.addRange(range);
      const before = state.lookups.length; await tap(target);
      assert(selection.toString() === 'resilience', '修改了原选择');
      assert(state.lookups.length === before, '选词时误触');
      selection.removeAllRanges();
    }],
    ['只点空白不会取附近的词', async () => {
      const target = document.getElementById('resilience-word'); await prepare(target);
      const before = state.lookups.length;
      pointerId++; const coords = { x: 3, y: innerHeight / 2 };
      dispatch(document.body, 'pointerdown', coords); dispatch(document.body, 'pointerup', coords);
      await sleep(50); assert(state.lookups.length === before && !visible(), '空白误触查词');
    }],
    ['文章滚动与内嵌容器滚动都会收起释义', async () => {
      const target = document.getElementById('resilience-word'); await prepare(target); await tap(target); await waitText('ECDICT');
      const before = state.lookups.length; window.scrollBy(0, 35); await sleep(80);
      assert(!visible(), '滚动后未收起');
      assert(state.lookups.length === before, '滚动触发查词');
      await prepare(target); await tap(target); await waitText('ECDICT');
      const container = document.getElementById('scrollbox'); container.scrollTop += 30; await sleep(80);
      assert(!visible(), '内嵌容器滚动未收起');
    }],
    ['异步旧结果不能盖过后点的单词', async () => {
      const a = document.getElementById('probe-a'), b = document.getElementById('probe-b'); await prepare(a);
      state.delays.uncertainty = 450;
      await tap(a, 10); await tap(b, 10); await sleep(600);
      assert(state.shadow.querySelector('.word').textContent === 'recovery', '旧请求覆盖新请求');
      delete state.delays.uncertainty; await close();
    }],
    ['外部释义以纯文字呈现，不执行 HTML', async () => {
      const target = document.getElementById('cooperation-word'); await prepare(target);
      state.overrides.cooperation = { status: 'ok', source: 'online', mode: 'auto', entry: { word: 'cooperation', translation: '<img src=x onerror="window.__unsafe=1"> & <script>alert(1)</script>' } };
      await tap(target); await waitText('<img');
      assert(!state.shadow.querySelector('img'), '把释义作为 HTML 插入');
      assert(!window.__unsafe, '执行了不可信 HTML');
      delete state.overrides.cooperation; await close();
    }],
    ['关闭按钮与 Escape 能收起弹窗，慢请求不重新弹出', async () => {
      const target = document.getElementById('probe-a'); await prepare(target);
      state.delays.uncertainty = 200; await tap(target, 10); await close(); await sleep(250);
      assert(!visible(), '关闭后请求又弹出');
      delete state.delays.uncertainty; await tap(target); await waitText('ECDICT');
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      assert(!visible(), 'Escape 未关闭');
    }],
    ['纯离线即使未收录也不发在线请求', async () => {
      const before = state.online.length;
      const result = await state.engine.lookup('zznotawordzz');
      assert(result.status === 'miss', '未收录状态不正确');
      assert(state.online.length === before, '纯离线模式发出网络请求');
      assert(!document.body.style.overflow && !document.documentElement.style.overflow, '锁住文章滚动');
    }],
    ['后台不可用时仍能用离线词典查词，不依赖扩展后台', async () => {
      const target = document.getElementById('resilience-word');
      await prepare(target);
      await close();
      const before = state.messages.length;
      await tap(target); await waitText('恢复');
      assert(visible(), '后台不可用时释义弹窗未出现');
      assert(text().includes('ECDICT'), '没有使用离线词典');
      const viaBackground = state.messages.slice(before).filter(message => message.type.startsWith('wordtap:'));
      assert(viaBackground.length === 0, `离线查词仍然依赖后台：${viaBackground.map(message => message.type).join(',')}`);
      await close();
    }],
    ['在线优先：弹窗给出词典网站入口且不发起任何网络请求', async () => {
      state.setMode('auto');
      const target = document.getElementById('investment-word');
      await prepare(target);
      const before = state.online.length;
      await tap(target);
      await waitText('在线词典');
      const buttons = [...state.shadow.querySelectorAll('.site')];
      assert(buttons.length >= 4, `网站入口太少：${buttons.length}`);
      assert(buttons.some(button => button.textContent.includes('有道')), '缺少国内词典入口');
      assert(buttons.some(button => button.textContent.includes('Cambridge')), '缺少海外词典入口');
      assert(state.shadow.textContent.includes('ECDICT'), '缺少离线词典区块');
      const opened = [];
      const originalOpen = window.open;
      window.open = url => { opened.push(String(url)); return null; };
      buttons[0].click();
      window.open = originalOpen;
      assert(opened.length === 1 && /^https:\/\//.test(opened[0]), '点击网站按钮没有打开网页');
      assert(state.online.length === before, '打开网站入口不应触发任何程序化请求');
      state.setMode('offline');
    }],
    ['指针序列丢失（pointerup 没到达）后仍能点词', async () => {
      const target = document.getElementById('investment-word');
      await prepare(target);
      await close();
      // Two pointers that never report pointerup: the classic way a page leaves a
      // tap detector permanently "busy" and stops reacting to any touch.
      for (const id of [901, 902]) {
        document.body.dispatchEvent(new PointerEvent('pointerdown', {
          bubbles: true, cancelable: true, composed: true, clientX: 4, clientY: 4,
          pointerId: id, pointerType: 'touch', isPrimary: true, button: 0, buttons: 1
        }));
      }
      const coords = point(target);
      const before = state.lookups.length;
      pointerId++;
      dispatch(target, 'pointerdown', coords);
      dispatch(target, 'pointerup', coords);
      // A real browser still fires click after a tap whose pointer sequence was odd.
      target.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, cancelable: true, clientX: coords.x, clientY: coords.y }));
      await waitText('投资');
      assert(visible(), '指针序列丢失后点词失效');
      assert(state.lookups.length > before, '没有发起查词');
      await close();
      // Drop the simulated stale pointers so they cannot poison the next check.
      for (const id of [901, 902]) {
        document.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: id, pointerType: 'touch' }));
      }
    }]
  ];
  window.runWordTapBrowserTests = async function () {
    const output = document.getElementById('test-log'), button = document.getElementById('run-tests');
    button.disabled = true; state.results = []; state.online.length = 0; state.setMode('offline');
    document.getElementById('demo-mode').value = 'offline'; output.textContent = '正在检查…';
    for (const [name, run] of tests) {
      try { await run(); state.results.push({ name, pass: true }); }
      catch (error) { state.results.push({ name, pass: false, error: error.message }); await close(); }
      output.textContent = state.results.map(item => `${item.pass ? '通过' : '失败'} · ${item.name}${item.error ? '\n  ' + item.error : ''}`).join('\n');
    }
    const passed = state.results.filter(item => item.pass).length;
    output.textContent += `\n\n${passed}/${tests.length} 项通过（合成手势 + 实际布局，不是 Kiwi 真机验收）`;
    button.disabled = false; output.scrollIntoView({ block: 'center' });
    return state.results;
  };
  document.getElementById('run-tests').addEventListener('click', window.runWordTapBrowserTests);
})();
