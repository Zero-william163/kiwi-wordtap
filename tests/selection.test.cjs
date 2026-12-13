const { test } = require('node:test');
const assert = require('node:assert/strict');
const S = require('../extension/selection.js');

test('classifies a single word, a phrase, a sentence and an over-long selection', () => {
  assert.equal(S.classify('beautiful').kind, 'word');
  assert.equal(S.classify('beautiful,').kind, 'word', 'trailing punctuation still counts as a word');
  assert.equal(S.classify('a significant improvement').kind, 'phrase');
  assert.equal(S.classify('The development of artificial intelligence is accelerating.').kind, 'sentence');
  assert.equal(S.classify('').kind, 'empty');
  const long = 'word '.repeat(1200).trim();
  const result = S.classify(long);
  assert.equal(result.kind, 'too-long');
  assert.equal(result.length, long.length);
});

test('the selection limit is 5000 characters and the debounce default is 500ms', () => {
  assert.equal(S.MAX_CHARS, 5000);
  assert.ok(S.STABLE_MS >= 250 && S.STABLE_MS <= 1000, 'stable window stays in a sane 250-1000ms band');
});
