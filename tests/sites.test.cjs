const { test } = require('node:test');
const assert = require('node:assert/strict');
const S = require('../extension/dictionary-sites.js');

test('builds normal public query pages for every dictionary website', () => {
  assert.match(S.byId('youdao').url('beautiful'), /^https:\/\/dict\.youdao\.com\/result\?word=beautiful/);
  assert.equal(S.byId('cambridge').url('beautiful'), 'https://dictionary.cambridge.org/dictionary/english/beautiful');
  assert.equal(S.byId('oxford').url('beautiful'), 'https://www.oxfordlearnersdictionaries.com/definition/english/beautiful');
  assert.equal(S.byId('merriam').url('beautiful'), 'https://www.merriam-webster.com/dictionary/beautiful');
  assert.equal(S.byId('collins').url('beautiful'), 'https://www.collinsdictionary.com/dictionary/english/beautiful');
  assert.equal(S.byId('longman').url('beautiful'), 'https://www.ldoceonline.com/dictionary/beautiful');
  assert.equal(S.byId('wiktionary').url('beautiful'), 'https://en.wiktionary.org/wiki/beautiful');
  assert.equal(S.byId('dictcn').url('beautiful'), 'https://dict.cn/beautiful');
  assert.equal(S.byId('iciba').url('beautiful'), 'https://www.iciba.com/word?w=beautiful');
  assert.equal(S.byId('baidu').url('beautiful'), 'https://fanyi.baidu.com/#en/zh/beautiful');
  assert.equal(S.byId('missing'), null);
});

test('urls are encoded, so multi-word phrases and apostrophes stay valid', () => {
  const url = S.byId('cambridge').url("don't stop");
  assert.equal(url, "https://dictionary.cambridge.org/dictionary/english/don't%20stop");
  assert.throws(() => S.byId('youdao').url(''), /./, 'empty word is not a valid page');
});

test('region ordering puts the chosen region first and keeps both regions', () => {
  const cn = S.orderSites({ regionMode: 'cn' });
  assert.equal(cn[0].region, 'cn');
  assert.ok(cn.some(site => site.region === 'intl'));
  const intl = S.orderSites({ regionMode: 'intl' });
  assert.equal(intl[0].region, 'intl');
  const auto = S.orderSites({ regionMode: 'auto' });
  assert.equal(auto[0].region, 'cn', 'auto defaults to the local region when nothing is marked');
});

test('disabled sites disappear and marked-down sites sort last', () => {
  const list = S.orderSites({ regionMode: 'cn', enabled: ['youdao', 'cambridge', 'oxford'],
    availability: { youdao: 'down', cambridge: 'ok' } });
  assert.deepEqual(list.map(site => site.id).sort(), ['cambridge', 'oxford', 'youdao']);
  assert.equal(list[list.length - 1].id, 'youdao', 'a site marked as unavailable sorts last');
  const onlyEnabled = S.orderSites({ enabled: ['dictcn'] });
  assert.deepEqual(onlyEnabled.map(site => site.id), ['dictcn']);
});

test('translation helpers are plain website urls with the text prefilled where supported', () => {
  const baidu = S.translateById('baiduTranslate').url('The development of AI.');
  assert.match(baidu, /^https:\/\/fanyi\.baidu\.com\/#en\/zh\//);
  assert.match(baidu, /The%20development%20of%20AI\./);
  assert.equal(S.translateById('youdaoTranslate').url('x'), 'https://fanyi.youdao.com/');
  assert.match(S.translateById('googleTranslate').url('hello'), /translate\.google\.com\/\?sl=en&tl=zh-CN&text=hello/);
});
