/* ===========================================================
   encode.js — 再エンコードによる結合（形式がそろっていない場合）
   -----------------------------------------------------------
   サンプリング周波数やチャンネル数が違うMP3が混ざっている場合は、
   Web Audio API で復号 → 同じ形式にそろえ直し → LAME で再エンコード。
   処理はすべてブラウザ内。ファイルは外部に送信しない。
   =========================================================== */

var Encoder = (function () {
  'use strict';

  var LAME_URL = 'https://cdn.jsdelivr.net/npm/lamejs@1.2.1/lame.min.js';

  // LAMEが対応するサンプリング周波数
  var LAME_RATES = [8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000];
  var LAME_KBPS  = [8, 16, 24, 32, 40, 48, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];

  var lamePromise = null;

  /** lamejs を必要になったときだけ読み込む（高速結合時は読み込まない） */
  function loadLame() {
    if (window.lamejs) return Promise.resolve(window.lamejs);
    if (lamePromise) return lamePromise;

    lamePromise = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = LAME_URL;
      s.onload = function () {
        window.lamejs ? resolve(window.lamejs)
                      : reject(new Error('lamejs の読み込みに失敗しました'));
      };
      s.onerror = function () {
        lamePromise = null;
        reject(new Error('エンコーダの読み込みに失敗しました（ネットワーク接続を確認してください）'));
      };
      document.head.appendChild(s);
    });
    return lamePromise;
  }

  function nearest(list, v) {
    var best = list[0];
    for (var i = 1; i < list.length; i++) {
      if (Math.abs(list[i] - v) < Math.abs(best - v)) best = list[i];
    }
    return best;
  }

  /** 出力形式を決める：一番高い品質にそろえる */
  function pickTarget(metas) {
    var rate = 0, ch = 1, kbps = 0;
    for (var i = 0; i < metas.length; i++) {
      var m = metas[i];
      if (!m) continue;
      if (m.sampleRate > rate) rate = m.sampleRate;
      if (m.channels   > ch)   ch   = m.channels;
      var k = Math.round(m.avgBitrate / 1000);
      if (k > kbps) kbps = k;
    }
    if (!rate) rate = 44100;
    if (!kbps) kbps = 128;

    rate = nearest(LAME_RATES, rate);
    kbps = nearest(LAME_KBPS, kbps);
    if (kbps < 96)  kbps = 96;
    if (rate < 32000 && kbps > 160) kbps = 160;   // MPEG2 の上限
    if (kbps > 320) kbps = 320;

    return { sampleRate: rate, channels: ch, kbps: kbps };
  }

  // --- 復号 -------------------------------------------------

  function decode(ctx, arrayBuffer) {
    // Safari の旧実装（コールバック形式）にも対応
    return new Promise(function (resolve, reject) {
      var p = ctx.decodeAudioData(arrayBuffer, resolve, reject);
      if (p && typeof p.then === 'function') p.then(resolve, reject);
    });
  }

  /** サンプリング周波数・チャンネル数を出力形式にそろえる */
  async function conform(buf, target) {
    if (buf.sampleRate === target.sampleRate &&
        buf.numberOfChannels === target.channels) return buf;

    var frames = Math.max(1, Math.ceil(buf.duration * target.sampleRate));
    var off = new OfflineAudioContext(target.channels, frames, target.sampleRate);
    var src = off.createBufferSource();
    src.buffer = buf;
    src.connect(off.destination);
    src.start(0);
    return off.startRendering();
  }

  function toInt16(float32, out) {
    for (var i = 0; i < float32.length; i++) {
      var s = float32[i];
      if (s > 1) s = 1; else if (s < -1) s = -1;
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
  }

  function idle() {
    return new Promise(function (r) { setTimeout(r, 0); });
  }

  // --- 本体 -------------------------------------------------

  /**
   * items: [{ file, meta }] を再エンコードしながら順に連結する。
   * onProgress(0〜1, ラベル) で進捗を通知。
   */
  async function reencode(items, target, onProgress) {
    var lame = await loadLame();

    var DecCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    var decCtx = new DecCtx(1, 1, 44100);

    var enc   = new lame.Mp3Encoder(target.channels, target.sampleRate, target.kbps);
    var chunks = [];
    var BLOCK = 1152 * 40;          // 1回のエンコード単位
    var duration = 0;

    // ファイルごとの重み（長さ）で進捗を按分する
    var totalDur = 0;
    for (var i = 0; i < items.length; i++) {
      totalDur += (items[i].meta && items[i].meta.duration) || 1;
    }
    var doneDur = 0;

    for (var n = 0; n < items.length; n++) {
      var it = items[n];
      var label = (n + 1) + '/' + items.length + '　' + it.file.name;

      var raw = await it.file.arrayBuffer();
      var audio;
      try {
        audio = await decode(decCtx, raw);
      } catch (e) {
        throw new Error('「' + it.file.name + '」を読み込めませんでした。');
      }
      audio = await conform(audio, target);
      duration += audio.duration;

      var left  = audio.getChannelData(0);
      var right = target.channels > 1
        ? (audio.numberOfChannels > 1 ? audio.getChannelData(1) : left)
        : null;

      var li = new Int16Array(BLOCK);
      var ri = right ? new Int16Array(BLOCK) : null;
      var len = left.length;
      var fileDur = audio.duration || 1;

      for (var p = 0; p < len; p += BLOCK) {
        var size = Math.min(BLOCK, len - p);
        var lChunk = li.subarray(0, size);
        toInt16(left.subarray(p, p + size), lChunk);

        var buf;
        if (right) {
          var rChunk = ri.subarray(0, size);
          toInt16(right.subarray(p, p + size), rChunk);
          buf = enc.encodeBuffer(lChunk, rChunk);
        } else {
          buf = enc.encodeBuffer(lChunk);
        }
        if (buf.length > 0) chunks.push(new Uint8Array(buf));

        if (onProgress) {
          var inner = (p + size) / len;
          onProgress((doneDur + fileDur * inner) / totalDur, label);
        }
        await idle();   // 画面を固まらせない
      }

      doneDur += fileDur;
      audio = left = right = null;
    }

    var tail = enc.flush();
    if (tail.length > 0) chunks.push(new Uint8Array(tail));
    if (onProgress) onProgress(1, '');

    return { blob: new Blob(chunks, { type: 'audio/mpeg' }), duration: duration };
  }

  return {
    pickTarget: pickTarget,
    reencode: reencode
  };
})();
