const { test } = require('node:test');
const assert = require('node:assert/strict');
const Core = require('../extension/core.js');

test('recognises one English word, normalises smart punctuation, rejects phrases and paths', () => {
  assert.equal(Core.normalizeWord('  Resilience  '), 'resilience');
  assert.equal(Core.normalizeWord('don’t'), "don't");
  assert.equal(Core.normalizeWord('well‑known'), 'well-known');
  for (const input of ['two words', '../secret', '经济', '<script>', 'a'.repeat(65), null]) {
    assert.equal(Core.normalizeWord(input), '');
  }
});

test('picks just the touched word and does not select nearby whitespace', () => {
  const text = 'Markets show resilience, despite uncertainty.';
  assert.deepEqual(Core.wordAt(text, 16), { word: 'resilience', raw: 'resilience', start: 13, end: 23 });
  assert.equal(Core.wordAt(text, 12), null);
  assert.equal(Core.wordAt(text, 23), null);
  assert.equal(Core.wordAt('你好 world', 1), null);
  assert.equal(Core.wordAt("It's well-known.", 11).word, 'well-known');
});

test('a stationary short tap looks up; swipe, long press, cancel and pinch do not', () => {
  const start = { x: 10, y: 20, time: 100, scrollX: 0, scrollY: 100, pointerId: 1, pointerType: 'touch' };
  const end = { x: 12, y: 22, time: 250, scrollX: 0, scrollY: 100, pointerId: 1 };
  assert.equal(Core.isTap(start, end), true);
  assert.equal(Core.isTap(start, { ...end, y: 100 }), false);
  assert.equal(Core.isTap(start, { ...end, time: 700 }), false);
  assert.equal(Core.isTap({ ...start, moved: true }, end), false);
  assert.equal(Core.isTap({ ...start, cancelled: true }, end), false);
  assert.equal(Core.isTap({ ...start, multi: true }, end), false);
  assert.equal(Core.isTap(start, { ...end, scrollY: 110 }), false);
  assert.equal(Core.isTap(start, { ...end, pointerId: 2 }), false);
});

test('settings only choose dictionary strategy; there is no extra enable switch', () => {
  assert.equal(Core.cleanSettings({ mode: 'invalid', enabled: false }).mode, 'auto');
  assert.equal(Core.cleanSettings({ mode: 'offline' }).mode, 'offline');
  const both = Core.cleanSettings({ mode: 'both', debug: true, linkWords: true });
  assert.equal(both.mode, 'both');
  assert.equal(both.debug, true);
  assert.equal(both.linkWords, true);
  const selection = Core.cleanSettings({ selectionMode: 'manual', selectionDelay: 9999, translateSelection: false, targetLang: 'zh-TW' });
  assert.equal(selection.selectionMode, 'manual');
  assert.equal(selection.selectionDelay, 1500, 'delay is clamped');
  assert.equal(selection.translateSelection, false);
  assert.equal(selection.targetLang, 'zh-TW');
  const defaults = Core.cleanSettings({});
  assert.deepEqual(defaults.dictionarySources, ['freeDictionary', 'wiktionary', 'youdao', 'merriam', 'collins']);
  assert.deepEqual(Core.cleanSettings({ dictionarySources: ['youdao', 'bogus'] }).dictionarySources, ['youdao']);
});

test('positions the compact popup inside a small phone viewport', () => {
  const rect = { left: 290, top: 200, right: 350, bottom: 222 };
  const position = Core.placePopup(rect, { width: 320, height: 560, left: 0, top: 0 }, { width: 360, height: 250 });
  assert.ok(position.left >= 8);
  assert.ok(position.left + position.width <= 312);
  assert.ok(position.top >= 8);
  assert.ok(position.top + position.maxHeight <= 552);
  const zoomed = Core.placePopup(rect, { width: 180, height: 250, left: 120, top: 120 }, { width: 340, height: 280 });
  assert.ok(zoomed.left >= 128);
  assert.ok(zoomed.left + zoomed.width <= 292);
});


test('extracts accented, hyphenated and possessive words without punctuation', () => {
  assert.equal(Core.normalizeWord('beautiful,'), 'beautiful');
  assert.equal(Core.normalizeWord('world.'), 'world');
  assert.equal(Core.normalizeWord("don't"), "don't");
  assert.equal(Core.normalizeWord('well-known'), 'well-known');
  assert.equal(Core.normalizeWord("people's"), "people's");
  assert.equal(Core.normalizeWord('AI-powered'), 'ai-powered');
  assert.equal(Core.normalizeWord('café'), 'café');
  assert.equal(Core.normalizeWord('naïve'), 'naïve');
  assert.equal(Core.asciiFold('café'), 'cafe');
  assert.equal(Core.normalizeWord('中文'), '');
  assert.equal(Core.normalizeWord('word123'), '');
  const text = 'A café in Zürich, well-known for naïve art.';
  assert.equal(Core.wordAt(text, 3).word, 'café');
  assert.equal(Core.wordAt(text, text.indexOf('well') + 2).word, 'well-known');
});

test('turns a browser selection into one lookup and reports the extra words', () => {
  assert.equal(Core.selectionQuery('  artificial  ').word, 'artificial');
  assert.equal(Core.selectionQuery('artificial,').word, 'artificial');
  const phrase = Core.selectionQuery('artificial intelligence is accelerating');
  assert.equal(phrase.word, 'artificial');
  assert.equal(phrase.count, 4);
  assert.equal(Core.selectionQuery('...'), null);
  assert.equal(Core.selectionQuery('中文'), null);
});

test('touch taps get wider tolerances than mouse clicks', () => {
  const start = { x: 0, y: 0, time: 0, scrollX: 0, scrollY: 0, pointerId: 1, pointerType: 'touch' };
  const end = { x: 12, y: 0, time: 500, scrollX: 0, scrollY: 0, pointerId: 1 };
  assert.equal(Core.isTap(start, end), false, 'default limits stay strict');
  assert.equal(Core.isTap(start, end, { maxMs: 650, maxPx: 14 }), true, 'touch limits accept a normal finger tap');
  assert.equal(Core.isTap(start, { ...end, x: 40 }, { maxMs: 650, maxPx: 14 }), false, 'a swipe is still rejected');
  assert.equal(Core.isTap(start, { ...end, time: 900 }, { maxMs: 650, maxPx: 14 }), false, 'a long press is still rejected');
});

test('keeps the clicked spelling and flags likely proper nouns', () => {
  const hit = Core.wordAt('Ethony Wu Haorong, whose family', 11);
  assert.equal(hit.word, 'haorong');
  assert.equal(hit.raw, 'Haorong');
  assert.equal(Core.isProperNoun('Haorong'), true);
  assert.equal(Core.isProperNoun('Miami'), true);
  assert.equal(Core.isProperNoun('haorong'), false);
  assert.equal(Core.isProperNoun('beautiful'), false);
  assert.equal(Core.selectionQuery('Phoebe Zhang').raw, 'Phoebe');
});

test('the tap movement boundary matches the configured limit exactly', () => {
  const limits = { maxMs: 700, maxPx: 16 };
  const start = { x: 0, y: 0, time: 0, scrollX: 0, scrollY: 0, pointerId: 1, pointerType: 'touch' };
  const at = (dx, dt = 120) => Core.isTap(start, { x: dx, y: 0, time: dt, scrollX: 0, scrollY: 0, pointerId: 1 }, limits);
  assert.equal(at(16), true, '16px of jitter is still a tap');
  assert.equal(at(16.1), false, 'beyond 16px is a scroll');
  assert.equal(at(5, 700), true, '700ms is still within the tap window');
  assert.equal(at(5, 701), false, 'beyond the window is a long press');
  // A gesture already marked moved (by a real scroll) must never pass, whatever the distance.
  assert.equal(Core.isTap({ ...start, moved: true }, { x: 2, y: 0, time: 120, scrollX: 0, scrollY: 0, pointerId: 1 }, limits), false);
});

test('phrase normalisation accepts 2-5 word phrases and rejects sentences', () => {
  assert.equal(Core.normalizePhrase('take into account'), 'take into account');
  assert.equal(Core.normalizePhrase('  Take   Into  Account! '), 'take into account');
  assert.equal(Core.normalizeQuery('take into account'), 'take into account');
  assert.equal(Core.normalizeQuery('beautiful'), 'beautiful');
  assert.equal(Core.normalizePhrase('a significant improvement'), 'a significant improvement');
  assert.equal(Core.normalizePhrase('one'), '', 'a single word is not a phrase');
  assert.equal(Core.normalizePhrase('the cat sat on the mat today'), '', 'more than five words is rejected');
  assert.equal(Core.normalizePhrase('hello 123'), '');
});

test('version comparison orders dotted versions', () => {
  assert.equal(Core.compareVersions('4.7.0', '4.6.2'), 1);
  assert.equal(Core.compareVersions('4.6.2', '4.7.0'), -1);
  assert.equal(Core.compareVersions('4.7.0', '4.7.0'), 0);
  assert.equal(Core.compareVersions('4.10.0', '4.9.9'), 1);
});
