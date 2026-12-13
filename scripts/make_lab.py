"""Build the local test bench from the real SCMP article + current extension source.

Run after every change:  python3 scripts/make_lab.py
Open:                    http://localhost:8765/.debug/lab.html
The ?v=<version>-<stamp> suffix defeats WebView caching, so a reload always runs
the code you just built.
"""
import json, pathlib, re, time

root = pathlib.Path(__file__).resolve().parent.parent
version = json.loads((root / 'extension' / 'manifest.json').read_text(encoding='utf-8'))['version']
stamp = str(int(time.time()))
html = (root / '.debug' / 'scmp-article.html').read_text(encoding='utf-8')
html = re.sub(r'<script\b[^>]*>.*?</script>', '', html, flags=re.S)
html = re.sub(r'<script\b[^>]*/>', '', html)

shim = f"""
<script>
window.__LAB = {{ events: [], shadow: null, card: null, version: '{version}' }};
(function(){{
  const orig = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function(o){{
    const r = orig.call(this,o);
    if (this.id === 'wordtap-dictionary-popup') window.__LAB.shadow = r;
    if (this.id === 'wordtap-selection-card') window.__LAB.card = r;
    return r;
  }};
  const store = {{ settings: {{ mode: 'auto', selectionDelay: 350 }} }};
  window.chrome = {{
    runtime: {{ id:'lab', lastError:undefined,
      getURL: p => new URL('../extension/'+p, location.href).href,
      getManifest: () => ({{version:'{version}'}}),
      sendMessage(m,cb){{ chrome.runtime.lastError={{message:'Could not establish connection. Receiving end does not exist.'}};
        setTimeout(()=>{{try{{cb&&cb(undefined);}}finally{{chrome.runtime.lastError=undefined;}}}},20); }} }},
    storage: {{ local: {{
      get(keys,cb){{ const l=typeof keys==='string'?[keys]:Array.isArray(keys)?keys:Object.keys(keys||{{}});
        const o={{}}; l.forEach(k=>{{ if(k in store)o[k]=store[k]; }}); setTimeout(()=>cb(o),0); }},
      set(v,cb){{ Object.assign(store,v); setTimeout(()=>cb&&cb(),0); }} }},
      onChanged:{{addListener(){{}}}} }}
  }};
}})();
</script>"""

panel = """
<style>
#lab{position:fixed;left:6px;right:6px;bottom:4px;z-index:2147483647;background:#0d1b2a;color:#e8f0ff;
 font:11px/1.4 ui-monospace,monospace;border:1px solid #35507a;border-radius:9px;padding:7px 8px;max-height:30vh;overflow:auto}
#lab b{color:#9fd2ff}#lab .ok{color:#7ee787}#lab .bad{color:#ff8b8b}
#lab-x{float:right;background:#1b2740;color:#9fd2ff;border:0;border-radius:6px;padding:1px 7px;font:12px monospace}
</style>
<div id="lab"><button id="lab-x">×</button><b>测试台 v__VERSION__</b>
<div id="lab-last">点词 / 长按划词 / 滑动试试，这里会显示结果</div>
<pre id="lab-log" style="margin:5px 0 0;white-space:pre-wrap"></pre></div>
<script>
(function(){
  const L = window.__LAB, log = document.getElementById('lab-log');
  document.getElementById('lab-x').onclick = () => document.getElementById('lab').remove();
  const push = line => { L.events.push(line); if (L.events.length > 80) L.events.shift();
    log.textContent = L.events.slice(-10).join('\n'); };
  const host = () => document.getElementById('wordtap-dictionary-popup');
  const shown = () => host() ? getComputedStyle(host()).display : 'none';
  const word = () => { try { return L.shadow?.querySelector('.word')?.textContent?.trim() || ''; } catch(_) { return ''; } };
  const card = () => { try { return L.card?.querySelector('.card') ? 'card' : '-'; } catch(_) { return '-'; } };
  let down = null;
  document.addEventListener('pointerdown', e => { down = { t: Date.now(), x: e.clientX, y: e.clientY, type: e.pointerType };
    push(`▼ down ${down.type} (${Math.round(e.clientX)},${Math.round(e.clientY)})`); }, true);
  document.addEventListener('pointerup', e => {
    const ms = down ? Date.now() - down.t : -1;
    const px = down ? Math.round(Math.hypot(e.clientX - down.x, e.clientY - down.y)) : -1;
    setTimeout(() => {
      const s = shown();
      document.getElementById('lab-last').innerHTML = `最近：${ms}ms / ${px}px → 点词:${s} 划词:${card()}`;
      push(`▲ up ${ms}ms ${px}px → panel:${s}${word() ? ' · ' + word() : ''} card:${card()}`);
    }, 300); }, true);
  let scrollAt = 0;
  window.addEventListener('scroll', () => {
    const now = Date.now();
    if (now - scrollAt > 120) { scrollAt = now; push(`~ scroll panel:${shown()} card:${card()}`); }
  }, { passive: true });
  document.addEventListener('selectstart', () => push('◇ selectstart'), true);
  document.addEventListener('selectionchange', () => {
    const s = getSelection(); const t = s && !s.isCollapsed ? s.toString().trim() : '';
    if (t) push(`◆ selection «${t.slice(0,30)}» card:${card()}`);
  }, true);
})();
</script>"""

html = html.replace('</body>', shim
    + f'<script src="../extension/core.js?v={version}-{stamp}"></script>'
    + f'<script src="../extension/engine.js?v={version}-{stamp}"></script>'
    + f'<script src="../extension/dictionary-manager.js?v={version}-{stamp}"></script>'
    + f'<script src="../extension/voice-manager.js?v={version}-{stamp}"></script>'
    + f'<script src="../extension/audio-provider.js?v={version}-{stamp}"></script>'
    + f'<script src="../extension/selection.js?v={version}-{stamp}"></script>'
    + f'<script src="../extension/content.js?v={version}-{stamp}"></script>'
    + panel.replace('__VERSION__', version) + '</body>')
out = root / '.debug' / 'lab.html'
out.write_text(html, encoding='utf-8')
print(f'wrote {out.relative_to(root)} · version {version} · cache-bust {stamp}')
