const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root = path.resolve(__dirname, '../extension');

const YOUDAO = {
  ec: { word: [{ usphone: 'ˈbjuːtɪfəl', ukphone: 'ˈbjuːtɪf(ə)l', 'return-phrase': 'beautiful',
    trs: [{ tr: [{ l: { i: ['adj. 美丽的，漂亮的；令人愉悦的，美妙的'] } }] }] }] }
};

function background(version) {
  const store = { settings: { mode: 'offline' } }, requests = [];
  let listener;
  const context = vm.createContext({
    console, URL, AbortController, setTimeout, clearTimeout,
    chrome: {
      runtime: { id: 'test-extension', getURL: file => `chrome-extension://test-extension/${file}`,
        onMessage: { addListener: fn => { listener = fn; } },
        getManifest: () => ({ version: '1.2.1' }),
        openOptionsPage: callback => callback(), lastError: undefined },
      storage: { local: {
        get: (keys, callback) => callback(Object.fromEntries(keys.map(key => [key, store[key]]))),
        set: (values, callback) => { Object.assign(store, values); callback(); }
      } }
    },
    fetch: async (url, options) => {
      requests.push({ url: String(url), options });
      if (String(url).startsWith('chrome-extension:')) {
        const name = new URL(url).pathname.slice(1);
        const data = fs.readFileSync(path.join(root, name), 'utf8');
        return { ok: true, status: 200, json: async () => JSON.parse(data) };
      }
      return { ok: true, status: 200, json: async () => YOUDAO };
    }
  });
  function run(name) { vm.runInContext(fs.readFileSync(path.join(root, name), 'utf8'), context, { filename: name }); }
  if (version === 3) context.importScripts = (...names) => names.forEach(run);
  else { run('core.js'); run('engine.js'); run('online.js'); }
  run('background.js');
  async function message(data, id = 'test-extension') {
    return new Promise(resolve => {
      let accepted = false;
      try { accepted = listener(data, { id }, resolve); }
      catch (error) { resolve({ rejected: true }); return; }
      // A handler that returns false and never answers is a rejected message.
      if (accepted !== true) setTimeout(() => resolve({ rejected: true }), 0);
    });
  }
  return { message, store, requests };
}

for (const version of [3, 2]) {
  test(`MV${version} background boots and routes actual offline lookup via message handler`, async () => {
    const { message, requests } = background(version);
    const result = await message({ type: 'wordtap:lookup', word: 'resilience' });
    assert.equal(result.status, 'ok');
    assert.equal(result.source, 'offline');
    assert.match(result.entry.translation, /恢复/);
    assert.ok(requests.every(request => request.url.startsWith('chrome-extension:')));
    const absent = await message({ type: 'wordtap:lookup', word: 'nqnotaword' });
    assert.equal(absent.status, 'miss');
    const options = await message({ type: 'wordtap:settings' });
    assert.equal(options.ok, true);
  });
}

test('online route uses Youdao dictionary, sends only the word, and returns an entry', async () => {
  const { message, requests } = background(3);
  const entry = await message({ type: 'wordtap:online', word: 'Beautiful', url: 'https://evil.test/x' });
  assert.equal(entry.provider, 'youdao');
  assert.match(entry.translation, /美丽/);
  const remote = requests.filter(request => request.url.startsWith('https:'));
  assert.equal(remote.length, 1);
  const parsed = new URL(remote[0].url);
  assert.equal(parsed.origin, 'https://dict.youdao.com');
  assert.equal(parsed.pathname, '/jsonapi');
  assert.deepEqual([...parsed.searchParams.entries()], [['q', 'beautiful'], ['dict', 'ec']]);
  assert.equal(remote[0].options.credentials, 'omit');
  assert.equal(remote[0].options.referrerPolicy, 'no-referrer');
});

test('untrusted sender, invalid word and unknown message cannot trigger a network request', async () => {
  const { message, requests } = background(3);
  assert.equal((await message({ type: 'wordtap:lookup', word: 'resilience' }, 'other-extension')).rejected, true);
  assert.equal((await message({ type: 'unknown' })).rejected, true);
  assert.equal((await message({ type: 'wordtap:online', word: '../secret' })).status, 'error');
  assert.equal(requests.length, 0);
});

test('background answers a health ping so the caller can tell "not running" from "request failed"', async () => {
  const { message } = background(3);
  const pong = await message({ type: 'wordtap:ping' });
  assert.equal(pong.ok, true);
  assert.match(pong.version, /^\d+\.\d+\.\d+$/);
  assert.equal(typeof pong.uptimeMs, 'number');
});
