const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root = path.resolve(__dirname, '../extension');

function background(version) {
  const store = { settings: { mode: 'offline' } }, requests = [];
  let listener;
  const context = vm.createContext({
    console, URL, AbortController, setTimeout, clearTimeout,
    chrome: {
      runtime: { id: 'test-extension', getURL: file => `chrome-extension://test-extension/${file}`,
        onMessage: { addListener: fn => { listener = fn; } },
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
      return { ok: true, status: 200, json: async () => ({ responseStatus: 200, responseData: { translatedText: '韧性' } }) };
    }
  });
  function run(name) { vm.runInContext(fs.readFileSync(path.join(root, name), 'utf8'), context, { filename: name }); }
  if (version === 3) context.importScripts = (...names) => names.forEach(run);
  else { run('core.js'); run('engine.js'); }
  run('background.js');
  async function message(data, id = 'test-extension') {
    return new Promise((resolve, reject) => {
      const accepted = listener(data, { id }, resolve);
      if (!accepted) resolve({ rejected: true });
    });
  }
  return { message, store, requests };
}

for (const version of [3, 2]) {
  test(`MV${version} background boots and routes actual offline lookup via message handler`, async () => {
    const { message, requests } = background(version);
    const result = await message({ type: 'wordtap:lookup', word: 'resilience' });
    assert.equal(result.source, 'offline');
    assert.match(result.entry.translation, /恢复/);
    assert.ok(requests.every(request => request.url.startsWith('chrome-extension:')));
    const absent = await message({ type: 'wordtap:lookup', word: 'nqnotaword' });
    assert.equal(absent.status, 'miss');
    const options = await message({ type: 'wordtap:settings' });
    assert.equal(options.ok, true);
    assert.equal(options.message, '');
  });
}

test('online background fixes endpoint and sends only normalised word and language pair, without cookies/referrer/key', async () => {
  const { message, store, requests } = background(3);
  store.settings.mode = 'online';
  const result = await message({ type: 'wordtap:lookup', word: 'Resilience', url: 'https://evil.test/full-article', article: 'SECRET ARTICLE' });
  assert.equal(result.source, 'online');
  const remote = requests.filter(request => request.url.startsWith('https:'));
  assert.equal(remote.length, 1);
  const parsed = new URL(remote[0].url);
  assert.equal(parsed.origin, 'https://api.mymemory.translated.net');
  assert.equal(parsed.pathname, '/get');
  assert.deepEqual([...parsed.searchParams.entries()], [['q', 'resilience'], ['langpair', 'en|zh-CN']]);
  assert.equal(remote[0].options.credentials, 'omit');
  assert.equal(remote[0].options.referrerPolicy, 'no-referrer');
});

test('online accelerator route returns the raw translation for the content script', async () => {
  const { message, requests } = background(3);
  const raw = await message({ type: 'wordtap:online', word: 'Robotics', url: 'https://evil.test/x' });
  assert.equal(raw.responseData.translatedText, '韧性');
  const remote = requests.filter(request => request.url.startsWith('https:'));
  assert.equal(remote.length, 1);
  const parsed = new URL(remote[0].url);
  assert.equal(parsed.origin, 'https://api.mymemory.translated.net');
  assert.deepEqual([...parsed.searchParams.entries()], [['q', 'robotics'], ['langpair', 'en|zh-CN']]);
  assert.equal((await message({ type: 'wordtap:online', word: '../etc/passwd' })).status, 'error');
  assert.equal((await message({ type: 'wordtap:online', word: 'word' }, 'other-extension')).rejected, true);
  assert.equal(requests.filter(request => request.url.startsWith('https:')).length, 1);
});

test('untrusted sender, invalid word and unknown message cannot trigger a network request', async () => {
  const { message, requests } = background(3);
  assert.equal((await message({ type: 'wordtap:lookup', word: 'resilience' }, 'other-extension')).rejected, true);
  assert.equal((await message({ type: 'unknown' })).rejected, true);
  assert.equal((await message({ type: 'wordtap:lookup', word: '../secret' })).status, 'error');
  assert.equal(requests.length, 0);
});
