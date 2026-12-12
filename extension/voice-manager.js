/* Voice manager: one place that knows which English voices this device really has.
   It never claims a region it cannot produce — a missing en-GB voice is reported,
   not silently replaced by en-US. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.WordTapVoice = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const REGIONS = {
    uk: { tag: 'en-GB', label: '英式', hint: '请在系统「文字转语音」设置中安装英语（英国）语音。' },
    us: { tag: 'en-US', label: '美式', hint: '请在系统「文字转语音」设置中安装英语（美国）语音。' }
  };
  const RATE_MIN = 0.7, RATE_MAX = 1.2, RATE_DEFAULT = 0.9;

  // Normalise "en_GB", "en-gb-x-rp", "EN-GB" ... to a comparable lower-case form.
  function normalizeLang(lang) {
    return String(lang || '').replace(/_/g, '-').toLowerCase();
  }
  function regionOf(lang) {
    const normalized = normalizeLang(lang);
    if (!/^en(-|$)/.test(normalized)) return null;
    if (/^en-gb(-|$)/.test(normalized)) return 'uk';
    if (/^en-us(-|$)/.test(normalized)) return 'us';
    return null;
  }
  function clampRate(value) {
    const rate = Number(value);
    if (!Number.isFinite(rate)) return RATE_DEFAULT;
    return Math.min(RATE_MAX, Math.max(RATE_MIN, Math.round(rate * 100) / 100));
  }
  function describe(voice) {
    if (!voice) return '';
    return `${voice.name || '(未命名)'} (${voice.lang || '?'})`;
  }

  function createVoiceManager(options) {
    const opts = options || {};
    const synth = opts.synth || null;
    const Utterance = opts.Utterance || null;
    const getLocal = opts.getLocal || (async () => ({}));
    const setLocal = opts.setLocal || (async () => {});
    const now = opts.now || Date.now;
    const setTimeoutImpl = opts.setTimeoutImpl || setTimeout;
    const clearTimeoutImpl = opts.clearTimeoutImpl || clearTimeout;

    const state = {
      supported: Boolean(synth && Utterance && typeof synth.speak === 'function'),
      loaded: false,
      loading: null,
      voices: [],
      error: '',
      lastSpoken: null,
      speaking: null
    };
    let listeners = [];

    function emit(event) {
      listeners.forEach(listener => { try { listener(event); } catch (_) {} });
    }
    function onChange(listener) {
      listeners.push(listener);
      return () => { listeners = listeners.filter(item => item !== listener); };
    }

    // Voices arrive asynchronously on Android (often empty at first, then 'voiceschanged').
    // Bounded retries only: never an infinite poll.
    async function loadVoices(timeoutMs) {
      if (!state.supported) return [];
      const deadline = now() + (timeoutMs || 3000);
      const attempt = () => {
        const list = (synth.getVoices ? synth.getVoices() : []) || [];
        return Array.from(list).filter(voice => voice && typeof voice.lang === 'string');
      };
      let voices = attempt();
      let waits = 0;
      while (!voices.length && now() < deadline && waits < 6) {
        await new Promise(resolve => setTimeoutImpl(resolve, 250));
        waits += 1;
        voices = attempt();
      }
      state.voices = voices;
      state.loaded = true;
      if (!voices.length) state.error = '设备尚未返回任何语音；请稍后重试或检查系统 TTS 引擎。';
      emit({ type: 'voices', count: voices.length });
      return voices;
    }
    async function ready() {
      if (!state.supported) throw new Error('当前浏览器不支持语音合成（SpeechSynthesis）。');
      if (state.loaded) return state.voices;
      if (!state.loading) {
        state.loading = (async () => {
          try {
            if (typeof synth.addEventListener === 'function') {
              synth.addEventListener('voiceschanged', () => {
                state.voices = Array.from(synth.getVoices() || []);
                emit({ type: 'voices', count: state.voices.length });
              });
            } else if (typeof synth.onvoiceschanged !== 'undefined') {
              synth.onvoiceschanged = () => { state.voices = Array.from(synth.getVoices() || []); };
            }
          } catch (_) {}
          return loadVoices();
        })().finally(() => { state.loading = null; });
      }
      return state.loading;
    }

    function englishVoices() {
      return state.voices.filter(voice => /^en(-|$)/.test(normalizeLang(voice.lang)));
    }
    function voicesFor(region) {
      return state.voices.filter(voice => regionOf(voice.lang) === region);
    }
    // Exact region match only. A generic 'en' voice is never presented as British or American.
    function pick(region, preferredName) {
      const candidates = voicesFor(region);
      if (preferredName) {
        const preferred = candidates.find(voice => voice.name === preferredName);
        if (preferred) return preferred;
      }
      const local = candidates.filter(voice => voice.localService !== false);
      const pool = local.length ? local : candidates;
      return pool.find(voice => voice.default) || pool[0] || null;
    }
    function missingMessage(region) {
      const info = REGIONS[region];
      return `当前设备没有检测到${info.label}英语语音（${info.tag}）。${info.hint}`;
    }

    function stop() {
      if (!state.supported) return;
      try { synth.cancel(); } catch (_) {}
      state.speaking = null;
      emit({ type: 'stop' });
    }

    async function speak(word, region, settings) {
      const info = REGIONS[region];
      if (!info) throw new Error('未知的发音地区');
      const text = String(word || '').trim();
      if (!text) throw new Error('没有可朗读的单词');
      await ready();
      const saved = settings || {};
      const voice = pick(region, region === 'uk' ? saved.voiceUK : saved.voiceUS);
      if (!voice) {
        const error = new Error(missingMessage(region));
        error.code = `no-${region}-voice`;
        error.voices = englishVoices().map(describe);
        emit({ type: 'missing', region, error });
        throw error;
      }
      // Never leave a previous utterance in the queue.
      try { synth.cancel(); } catch (_) {}
      const utterance = new Utterance(text);
      utterance.voice = voice;
      utterance.lang = info.tag;
      utterance.rate = clampRate(saved.rate);
      const result = { region, word: text, voice: voice.name, lang: info.tag, voiceLang: voice.lang, rate: utterance.rate };
      state.speaking = result;
      state.lastSpoken = result;
      emit({ type: 'start', result });
      if (opts.persistLast !== false) {
        setLocal({ lastSpeech: Object.assign({ time: now() }, result) }).catch(() => {});
      }
      utterance.onend = () => {
        if (state.speaking === result) state.speaking = null;
        emit({ type: 'end', result });
      };
      utterance.onerror = event => {
        if (state.speaking === result) state.speaking = null;
        const reason = event && event.error ? String(event.error) : '语音播放失败';
        const error = new Error(`语音播放失败：${reason}`);
        error.code = 'speak-error';
        emit({ type: 'error', result, error });
      };
      try {
        synth.speak(utterance);
      } catch (error) {
        state.speaking = null;
        throw new Error('无法启动语音播放：' + (error && error.message ? error.message : '未知错误'));
      }
      return result;
    }

    function status() {
      return {
        supported: state.supported,
        loaded: state.loaded,
        total: state.voices.length,
        english: englishVoices().map(describe),
        uk: voicesFor('uk').map(describe),
        us: voicesFor('us').map(describe),
        speaking: state.speaking,
        lastSpoken: state.lastSpoken,
        error: state.error
      };
    }

    return { ready, speak, stop, status, englishVoices, voicesFor, pick, missingMessage, onChange,
      get supported() { return state.supported; }, get voices() { return state.voices; } };
  }

  return { createVoiceManager, regionOf, normalizeLang, clampRate, describe, RATE_MIN, RATE_MAX, RATE_DEFAULT, REGIONS };
});
