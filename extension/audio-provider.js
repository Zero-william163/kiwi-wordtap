/* Online pronunciation provider: Youdao dictionary audio.
   Playback uses HTMLAudioElement directly — no fetch-to-blob, no crossOrigin, and no
   assumption that the response is JSON. The controller keeps one utterance at a time
   and classifies failures instead of calling everything "CORS". */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.WordTapAudio = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const YOUDAO_VOICE = 'https://dict.youdao.com/dictvoice';
  const ACCENTS = {
    uk: { type: '1', label: '英式', tag: 'en-GB' },
    us: { type: '2', label: '美式', tag: 'en-US' }
  };
  const MAX_CACHED = 6;

  function audioUrl(word, accent) {
    const info = ACCENTS[accent];
    if (!info) throw new Error('未知的发音地区');
    const url = new URL(YOUDAO_VOICE);
    url.searchParams.set('audio', String(word));
    url.searchParams.set('type', info.type);
    return url.toString();
  }
  // MediaError codes are the only real signal a media element gives us.
  function describeMediaError(code, word) {
    switch (Number(code)) {
      case 1: return '播放被中止（可能切换了发音或关闭了弹窗）。';
      case 2: return '网络连接失败，音频服务器不可访问；请检查网络后重试。';
      case 3: return '返回的内容不是有效音频（解码失败），该词可能没有发音资源。';
      case 4: return '音频地址不可用，或当前页面禁止加载远程媒体；该词可能没有发音资源。';
      default: return `无法播放该词的发音（错误码 ${code || '未知'}）（${word}）。`;
    }
  }

  function createAudioController(options) {
    const opts = options || {};
    const AudioCtor = opts.AudioCtor || (typeof Audio !== 'undefined' ? Audio : null);
    const timeoutMs = opts.timeoutMs || 9000;
    const now = opts.now || Date.now;
    const cache = new Map();
    const listeners = [];
    let current = null;
    let sequence = 0;

    function emit(event) {
      listeners.forEach(listener => { try { listener(event); } catch (_) {} });
    }
    function onChange(listener) {
      listeners.push(listener);
      return () => { listeners = listeners.filter(item => item !== listener); };
    }
    function elementFor(word, accent) {
      const key = `${accent}:${String(word).toLowerCase()}`;
      if (cache.has(key)) {
        const cached = cache.get(key);
        cache.delete(key);
        cache.set(key, cached);
        return { key, audio: cached };
      }
      const audio = new AudioCtor();
      audio.preload = 'auto';
      // Deliberately no crossOrigin: this is same-origin-free media playback, and
      // setting it would turn a playable file into a CORS failure.
      cache.set(key, audio);
      if (cache.size > MAX_CACHED) {
        const oldest = cache.keys().next().value;
        const stale = cache.get(oldest);
        try { stale.pause(); stale.removeAttribute('src'); stale.load(); } catch (_) {}
        cache.delete(oldest);
      }
      return { key, audio };
    }

    function stop() {
      sequence += 1;
      if (!current) return;
      const { audio } = current;
      current = null;
      try { audio.pause(); } catch (_) {}
      try { audio.removeAttribute('src'); audio.load(); } catch (_) {}
      emit({ type: 'stop' });
    }

    async function play(word, accent, settings) {
      if (!AudioCtor) throw new Error('当前浏览器不支持音频播放（HTMLAudioElement）。');
      const info = ACCENTS[accent];
      if (!info) throw new Error('未知的发音地区');
      const text = String(word || '').trim();
      if (!text) throw new Error('没有可朗读的单词');
      stop();
      const request = ++sequence;
      const { audio } = elementFor(text, accent);
      const url = audioUrl(text, accent);
      const rate = Number(settings && settings.rate);
      const playbackRate = Number.isFinite(rate) ? Math.min(1.2, Math.max(0.7, rate)) : 0.9;
      const result = { provider: 'youdao', accent, word: text, url, tag: info.tag, rate: playbackRate };

      return new Promise((resolve, reject) => {
        let settled = false;
        const cleanup = () => {
          audio.removeEventListener('playing', onPlaying);
          audio.removeEventListener('error', onError);
          clearTimeout(timer);
        };
        const finish = (error, value) => {
          if (settled) return;
          settled = true;
          cleanup();
          if (error) {
            if (current && current.audio === audio) current = null;
            const wrapped = new Error(error.message);
            wrapped.code = error.code || 'audio-error';
            wrapped.mediaCode = error.mediaCode;
            emit({ type: 'error', result, error: wrapped });
            reject(wrapped);
          } else {
            emit({ type: 'playing', result: value });
            resolve(value);
          }
        };
        function onPlaying() {
          const duration = Number.isFinite(audio.duration) ? audio.duration : null;
          finish(null, Object.assign({}, result, { duration }));
        }
        function onError() {
          const mediaCode = audio.error ? audio.error.code : 0;
          finish({ message: describeMediaError(mediaCode, text), code: 'media-' + mediaCode, mediaCode });
        }
        const timer = setTimeout(() => finish({
          message: `加载音频超时（${Math.max(1, Math.round(timeoutMs / 1000))} 秒）：网络较慢或音频服务器无响应。`, code: 'timeout'
        }), timeoutMs);
        audio.addEventListener('playing', onPlaying);
        audio.addEventListener('error', onError);
        audio.addEventListener('ended', () => {
          if (current && current.audio === audio) current = null;
          emit({ type: 'ended', result });
        }, { once: true });

        current = { audio, result, request };
        try {
          audio.playbackRate = playbackRate;
          audio.src = url;
          audio.load();
        } catch (error) {
          finish({ message: '无法设置音频地址：' + (error && error.message ? error.message : '未知错误'), code: 'src' });
          return;
        }
        const playing = audio.play();
        if (playing && typeof playing.catch === 'function') {
          playing.catch(error => {
            if (error && error.name === 'NotAllowedError') {
              finish({ message: '浏览器要求先有一次真实点击才能播放；请再点一次发音按钮。', code: 'not-allowed' });
            } else if (error && error.name === 'AbortError') {
              // Superseded by another play() call; the newer request reports its own state.
              finish({ message: '播放被新的请求取代。', code: 'aborted' });
            } else {
              finish({ message: '无法开始播放：' + (error && error.message ? error.message : '未知错误'), code: error && error.name });
            }
          });
        }
      });
    }

    function status() {
      return {
        supported: Boolean(AudioCtor),
        playing: current ? {
          word: current.result.word, accent: current.result.accent, url: current.result.url,
          ms: now() - (current.result.startedAt || now())
        } : null,
        cached: cache.size
      };
    }

    return { play, stop, status, onChange, audioUrl, describeMediaError };
  }

  return { YOUDAO_VOICE, ACCENTS, audioUrl, describeMediaError, createAudioController };
});
