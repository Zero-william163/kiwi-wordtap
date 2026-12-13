const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root = path.resolve(__dirname, '../extension');

function background(version) {
  let listener, opened = 0;
  const context = vm.createContext({
    console, setTimeout, clearTimeout,
    chrome: {
      runtime: {
        id: 'test-extension',
        getManifest: () => ({ version: '3.0.0' }),
        onMessage: { addListener: fn => { listener = fn; } },
        openOptionsPage: callback => { opened += 1; callback && callback(); },
        lastError: undefined
      }
    }
  });
  const source = fs.readFileSync(path.join(root, 'background.js'), 'utf8');
  vm.runInContext(source, context, { filename: 'background.js' });
  async function message(data, id = 'test-extension') {
    return new Promise(resolve => {
      let accepted = false;
      try { accepted = listener(data, { id }, resolve); } catch (_) { resolve({ rejected: true }); return; }
      if (accepted !== true) setTimeout(() => resolve({ rejected: true }), 0);
    });
  }
  return { message, opened: () => opened };
}

for (const version of [3, 2]) {
  test(`MV${version} background answers a health ping without any network access`, async () => {
    const { message } = background(version);
    const pong = await message({ type: 'wordtap:ping' });
    assert.equal(pong.ok, true);
    assert.equal(pong.version, '3.0.0');
    assert.equal(typeof pong.uptimeMs, 'number');
  });
}

test('unknown messages and foreign senders are rejected', async () => {
  const { message } = background(3);
  assert.equal((await message({ type: 'wordtap:lookup', word: 'x' })).rejected, true);
  assert.equal((await message({ type: 'wordtap:dict', word: 'x' })).rejected, true);
  assert.equal((await message({ type: 'wordtap:ping' }, 'other-extension')).rejected, true);
});

test('the settings message opens the options page', async () => {
  const { message, opened } = background(3);
  const result = await message({ type: 'wordtap:settings' });
  assert.equal(result.ok, true);
  assert.equal(opened(), 1);
});
