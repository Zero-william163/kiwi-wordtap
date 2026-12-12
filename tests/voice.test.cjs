const { test } = require('node:test');
const assert = require('node:assert/strict');
const V = require('../extension/voice-manager.js');

class FakeUtterance {
  constructor(text) { this.text = text; }
}
function fakeSynth(voices) {
  return {
    voices, spoken: [], cancels: 0, listeners: {},
    getVoices() { return this.voices; },
    speak(utterance) { this.spoken.push(utterance); },
    cancel() { this.cancels += 1; },
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  };
}
const EN_US = { name: 'English United States', lang: 'en-US', localService: true, default: true };
const EN_GB = { name: 'English United Kingdom', lang: 'en-GB', localService: true };
const EN_GB_NET = { name: 'English UK (network)', lang: 'en-GB', localService: false };
const DE = { name: 'Deutsch', lang: 'de-DE', localService: true };

function manager(synth, extra = {}) {
  return V.createVoiceManager(Object.assign({
    synth, Utterance: FakeUtterance,
    getLocal: async () => ({}), setLocal: async () => {},
    setTimeoutImpl: fn => setTimeout(fn, 0), clearTimeoutImpl: clearTimeout
  }, extra));
}

test('classifies region variants and refuses to treat generic "en" as British or American', () => {
  assert.equal(V.regionOf('en-GB'), 'uk');
  assert.equal(V.regionOf('en_GB'), 'uk');
  assert.equal(V.regionOf('en-GB-x-rp'), 'uk');
  assert.equal(V.regionOf('en-US'), 'us');
  assert.equal(V.regionOf('en-us'), 'us');
  assert.equal(V.regionOf('en'), null);
  assert.equal(V.regionOf('de-DE'), null);
  assert.equal(V.regionOf(''), null);
});

test('clamps the speech rate into the supported range', () => {
  assert.equal(V.clampRate(0.9), 0.9);
  assert.equal(V.clampRate(0.1), 0.7);
  assert.equal(V.clampRate(9), 1.2);
  assert.equal(V.clampRate(undefined), 0.9);
  assert.equal(V.clampRate('0.85'), 0.85);
});

test('waits for voiceschanged instead of declaring the device unsupported', async () => {
  const synth = fakeSynth([]);
  const vm = manager(synth);
  const ready = vm.ready();
  setTimeout(() => {
    synth.voices = [EN_US, EN_GB];
    (synth.listeners.voiceschanged || []).forEach(fn => fn());
  }, 0);
  const voices = await ready;
  assert.equal(voices.length, 2);
  assert.equal(vm.status().uk.length, 1);
  assert.equal(vm.status().us.length, 1);
});

test('speaks each region with its own real voice and language tag', async () => {
  const synth = fakeSynth([EN_US, EN_GB, DE]);
  const vm = manager(synth);
  const uk = await vm.speak('beautiful', 'uk', { rate: 0.9 });
  assert.equal(uk.voice, 'English United Kingdom');
  assert.equal(uk.lang, 'en-GB');
  assert.equal(uk.voiceLang, 'en-GB');
  assert.equal(synth.spoken.at(-1).voice.name, 'English United Kingdom');
  assert.equal(synth.spoken.at(-1).lang, 'en-GB');

  const us = await vm.speak('beautiful', 'us', { rate: 1.1 });
  assert.equal(us.voice, 'English United States');
  assert.equal(us.lang, 'en-US');
  assert.equal(synth.spoken.at(-1).voice.name, 'English United States');
  assert.equal(synth.spoken.at(-1).rate, 1.1);
});

test('prefers a locally installed voice and honours an explicit user choice', async () => {
  const synth = fakeSynth([EN_GB_NET, EN_GB, EN_US]);
  const chosen = manager(synth);
  assert.equal((await chosen.speak('word', 'uk')).voice, 'English United Kingdom', 'local voice preferred');
  const explicit = manager(fakeSynth([EN_GB_NET, EN_GB]));
  const result = await explicit.speak('word', 'uk', { voiceUK: 'English UK (network)' });
  assert.equal(result.voice, 'English UK (network)', 'explicit choice wins');
});

test('a missing region is reported, never replaced by the other accent', async () => {
  const synth = fakeSynth([EN_US]);
  const vm = manager(synth);
  await assert.rejects(vm.speak('beautiful', 'uk'), error => {
    assert.match(error.message, /英式/);
    assert.match(error.message, /安装/);
    return true;
  });
  assert.equal(synth.spoken.length, 0, 'nothing was played for the missing region');
  assert.equal(vm.pick('uk'), null);
  assert.equal(vm.pick('us').name, 'English United States');
});

test('switching accents cancels the previous utterance instead of queueing', async () => {
  const synth = fakeSynth([EN_US, EN_GB]);
  const vm = manager(synth);
  await vm.speak('water', 'uk');
  await vm.speak('water', 'us');
  assert.equal(synth.cancels, 2, 'cancel runs before each new utterance');
  assert.equal(synth.spoken.length, 2);
  vm.stop();
  assert.equal(synth.cancels, 3);
});

test('a browser without speech synthesis says so plainly', async () => {
  const vm = V.createVoiceManager({ synth: null, Utterance: null, getLocal: async () => ({}), setLocal: async () => {} });
  assert.equal(vm.supported, false);
  await assert.rejects(vm.speak('beautiful', 'us'), /不支持语音合成/);
});

test('an empty voice list is reported after bounded retries, not looped forever', async () => {
  const synth = fakeSynth([]);
  let calls = 0;
  const counting = Object.assign({}, synth, { getVoices() { calls += 1; return []; } });
  const vm = manager(counting);
  const voices = await vm.ready();
  assert.equal(voices.length, 0);
  assert.ok(calls <= 8, `getVoices called ${calls} times`);
  assert.match(vm.status().error, /语音/);
});
