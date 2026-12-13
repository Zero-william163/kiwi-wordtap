/* Dictionary website registry. These are normal public web pages that a person
   would open in a browser tab — nothing here fetches a data API.
   Region tags only describe where a site is usually reachable; they are not a
   claim about the user's current network. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.WordTapSites = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const enc = value => {
    const word = String(value || '').trim();
    if (!word) throw new Error('需要一个英文单词');
    return encodeURIComponent(word);
  };

  const SITES = [
    {
      id: 'youdao', label: '有道词典', region: 'cn', home: 'https://dict.youdao.com/',
      note: '英汉释义、音标、例句',
      url: word => `https://dict.youdao.com/result?word=${enc(word)}&lang=en`
    },
    {
      id: 'baidu', label: '百度翻译', region: 'cn', home: 'https://fanyi.baidu.com/',
      note: '单词 / 短语 / 句子翻译',
      url: word => `https://fanyi.baidu.com/#en/zh/${enc(word)}`
    },
    {
      id: 'iciba', label: '金山词霸', region: 'cn', home: 'https://www.iciba.com/',
      note: '英汉释义、例句',
      url: word => `https://www.iciba.com/word?w=${enc(word)}`
    },
    {
      id: 'dictcn', label: '海词词典', region: 'cn', home: 'https://dict.cn/',
      note: '英汉释义、短语',
      url: word => `https://dict.cn/${enc(word)}`
    },
    {
      id: 'cambridge', label: 'Cambridge', region: 'intl', home: 'https://dictionary.cambridge.org/',
      note: '学习者英语、英汉对照',
      url: word => `https://dictionary.cambridge.org/dictionary/english/${enc(word)}`
    },
    {
      id: 'oxford', label: 'Oxford Learner', region: 'intl', home: 'https://www.oxfordlearnersdictionaries.com/',
      note: '权威释义、用法',
      url: word => `https://www.oxfordlearnersdictionaries.com/definition/english/${enc(word)}`
    },
    {
      id: 'merriam', label: 'Merriam-Webster', region: 'intl', home: 'https://www.merriam-webster.com/',
      note: '美式英语、词源',
      url: word => `https://www.merriam-webster.com/dictionary/${enc(word)}`
    },
    {
      id: 'collins', label: 'Collins', region: 'intl', home: 'https://www.collinsdictionary.com/',
      note: '英汉 / 英英、例句',
      url: word => `https://www.collinsdictionary.com/dictionary/english/${enc(word)}`
    },
    {
      id: 'longman', label: 'Longman', region: 'intl', home: 'https://www.ldoceonline.com/',
      note: '常用词、搭配',
      url: word => `https://www.ldoceonline.com/dictionary/${enc(word)}`
    },
    {
      id: 'wiktionary', label: 'Wiktionary', region: 'intl', home: 'https://en.wiktionary.org/',
      note: '词源、词形',
      url: word => `https://en.wiktionary.org/wiki/${enc(word)}`
    }
  ];

  // Sentence / paragraph helpers: these open the site's own translate page with the
  // text prefilled. Nothing is fetched; the site does the translating in the tab.
  const TRANSLATE_SITES = [
    {
      id: 'baiduTranslate', label: '百度翻译', region: 'cn',
      url: text => `https://fanyi.baidu.com/#en/zh/${encodeURIComponent(String(text || ''))}`
    },
    {
      id: 'youdaoTranslate', label: '有道翻译', region: 'cn',
      url: () => 'https://fanyi.youdao.com/'
    },
    {
      id: 'googleTranslate', label: 'Google 翻译', region: 'intl',
      url: text => `https://translate.google.com/?sl=en&tl=zh-CN&text=${encodeURIComponent(String(text || ''))}&op=translate`
    },
    {
      id: 'deeplTranslate', label: 'DeepL', region: 'intl',
      url: text => `https://www.deepl.com/translator#en/zh/${encodeURIComponent(String(text || ''))}`
    }
  ];

  const DEFAULT_ENABLED = SITES.map(site => site.id);

  function byId(id) {
    return SITES.find(site => site.id === id) || null;
  }
  function translateById(id) {
    return TRANSLATE_SITES.find(site => site.id === id) || null;
  }
  // Order the dictionary entries for the chosen region strategy, then put the other
  // region after. Availability marks (from the settings page) override the order.
  function orderSites(options) {
    const opts = options || {};
    const enabled = Array.isArray(opts.enabled) ? opts.enabled : DEFAULT_ENABLED;
    const availability = opts.availability || {};
    const mode = opts.regionMode === 'cn' || opts.regionMode === 'intl' ? opts.regionMode : 'auto';
    let first = mode;
    if (mode === 'auto') {
      const cnOk = SITES.some(site => site.region === 'cn' && enabled.includes(site.id) && availability[site.id] !== 'down');
      const intlOk = SITES.some(site => site.region === 'intl' && enabled.includes(site.id) && availability[site.id] !== 'down');
      first = cnOk || !intlOk ? 'cn' : 'intl';
    }
    const second = first === 'cn' ? 'intl' : 'cn';
    // A site the user marked as unreachable gives way to working ones, even when it
    // belongs to the preferred region; region only orders the sites that can open.
    const down = site => (availability[site.id] === 'down' ? 1 : 0);
    const rank = site => (availability[site.id] === 'ok' ? 0 : 1);
    return SITES
      .filter(site => enabled.includes(site.id))
      .sort((a, b) => {
        const regionRank = value => (value.region === first ? 0 : value.region === second ? 1 : 2);
        return down(a) - down(b) || regionRank(a) - regionRank(b) || rank(a) - rank(b);
      });
  }
  function googleWord(word) {
    return `https://www.google.com/search?q=${encodeURIComponent('define ' + word)}`;
  }
  return { SITES, TRANSLATE_SITES, DEFAULT_ENABLED, byId, translateById, orderSites, googleWord };
});
