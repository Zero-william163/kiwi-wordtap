const { test } = require('node:test');
const assert = require('node:assert/strict');
const A = require('../extension/audio-provider.js');

class FakeAudio {
  constructor() {
    this.listeners = {};
    this.paused = true;
    this.playCalls = 0;
    this.loadCalls = 0;
    this.duration = 1.4;
    this.error = null;
    this.playbackRate = 1;
    FakeAudio.instances.push(this);
  }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter(item => item !== fn); }
  fire(type) { (this.listeners[type] || []).slice().forEach(fn => fn({})); }
  set src(value) { this._src = value; }
  get src() { return this._src || ''; }
  load() { this.loadCalls += 1; }
  play() {
    this.playCalls += 1;
    this.paused = false;
    return Promise.resolve();
  }
  pause() { this.paused = true; }
  removeAttribute(name) { if (name === 'src') this._src = ''; }
}
FakeAudio.instances = [];

function controller(options = {}) {
  FakeAudio.instances = [];
  return A.createAudioController(Object.assign({ AudioCtor: FakeAudio, timeoutMs: 500 }, options));
}
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

test('builds Youdao audio urls with the accent type', () => {
  const uk = new URL(A.audioUrl('beautiful', 'uk'));
  assert.equal(uk.origin, 'https://dict.youdao.com');
  assert.equal(uk.pathname, '/dictvoice');
  assert.deepEqual([...uk.searchParams.entries()], [['audio', 'beautiful'], ['type', '1']]);
  const us = new URL(A.audioUrl('beautiful', 'us'));
  assert.deepEqual([...us.searchParams.entries()], [['audio', 'beautiful'], ['type', '2']]);
  assert.equal(new URL(A.audioUrl("don't", 'uk')).searchParams.get('audio'), "don't");
});

test('plays the requested accent and reports what actually played', async () => {
  const c = controller();
  const promise = c.play('beautiful', 'uk', { rate: 0.05 });
  const audio = FakeAudio.instances[0];
  await tick();
  audio.fire('playing');
  const result = await promise;
  assert.equal(result.accent, 'uk');
  assert.equal(result.url.includes('type=1'), true);
  assert.equal(result.duration, 1.4);
  assert.equal(audio.playbackRate, 0.7, 'rate is clamped into 0.7-1.2');
  assert.equal(audio.playCalls, 1);
});

test('switching accents stops the previous audio instead of mixing them', async () => {
  const c = controller();
  const uk = c.play('water', 'uk', {});
  const firstAudio = FakeAudio.instances[0];
  await tick();
  firstAudio.fire('playing');
  await uk;

  const us = c.play('water', 'us', {});
  const secondAudio = FakeAudio.instances[1];
  assert.notEqual(firstAudio, secondAudio);
  assert.equal(firstAudio.paused, true, 'the British clip is paused when American starts');
  await tick();
  secondAudio.fire('playing');
  const result = await us;
  assert.equal(result.accent, 'us');
  assert.equal(secondAudio.src.includes('type=2'), true);
});

test('classifies media errors instead of blaming CORS', async () => {
  const cases = [
    [2, /网络连接失败/],
    [3, /不是有效音频/],
    [4, /音频地址不可用|没有发音资源/]
  ];
  for (const [code, pattern] of cases) {
    const c = controller();
    const promise = c.play('thought', 'us', {});
    const audio = FakeAudio.instances[0];
    await tick();
    audio.error = { code };
    audio.fire('error');
    await assert.rejects(promise, error => {
      assert.match(error.message, pattern);
      assert.doesNotMatch(error.message, /CORS/i);
      assert.equal(error.mediaCode, code);
      return true;
    });
  }
});

test('a blocked autoplay is reported as needing another tap', async () => {
  const original = FakeAudio.prototype.play;
  FakeAudio.prototype.play = () => Promise.reject(Object.assign(new Error('blocked'), { name: 'NotAllowedError' }));
  try {
    const c = controller();
    await assert.rejects(c.play('privacy', 'uk', {}), /再点一次/);
  } finally {
    FakeAudio.prototype.play = original;
  }
});

test('times out with a readable message when the server never responds', async () => {
  const c = controller({ timeoutMs: 40 });
  await assert.rejects(c.play('opportunity', 'uk', {}), /加载音频超时/);
});

test('reuses cached audio elements and releases unused ones', async () => {
  const c = controller();
  const first = c.play('beautiful', 'uk', {});
  const audio = FakeAudio.instances[0];
  await tick();
  audio.fire('playing');
  await first;
  const second = c.play('beautiful', 'uk', {});
  await tick();
  audio.fire('playing');
  await second;
  assert.equal(FakeAudio.instances.length, 1, 'same word + accent reuses one element');

  for (const word of ['family', 'water', 'schedule', 'advertisement', 'privacy', 'opportunity', 'thought']) {
    const pending = c.play(word, 'us', {});
    const created = FakeAudio.instances.at(-1);
    await tick();
    created.fire('playing');
    await pending;
  }
  assert.ok(FakeAudio.instances.length <= 8, `created ${FakeAudio.instances.length} elements`);
  assert.ok(c.status().cached <= 6, 'cache stays bounded');
});

test('stop() halts playback and clears the source', async () => {
  const c = controller();
  const pending = c.play('water', 'uk', {});
  const audio = FakeAudio.instances[0];
  await tick();
  audio.fire('playing');
  await pending;
  c.stop();
  assert.equal(audio.paused, true);
  assert.equal(audio.src, '');
  assert.equal(c.status().playing, null);
});
