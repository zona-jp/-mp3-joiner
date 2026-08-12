/* ===========================================================
   mp3.js — MP3フレーム解析 & 無劣化（再エンコードなし）結合
   -----------------------------------------------------------
   ・MP3はフレームの連なりなので、条件が一致するファイル同士は
     フレームをそのまま連結するだけで1つのMP3になる。
   ・ID3タグ／Xing・VBRIヘッダを取り除き、
     最後に正しいXing(Info)ヘッダを新規作成して先頭に付ける。
     （これが無いとプレイヤーが再生時間を誤表示する）
   =========================================================== */

var MP3 = (function () {
  'use strict';

  // --- 各種テーブル -----------------------------------------

  // Layer III のビットレート表（kbps）
  var BITRATE_V1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
  var BITRATE_V2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];

  // サンプリング周波数（Hz）  versionId: 3=MPEG1 / 2=MPEG2 / 0=MPEG2.5
  var SAMPLE_RATES = {
    3: [44100, 48000, 32000],
    2: [22050, 24000, 16000],
    0: [11025, 12000, 8000]
  };

  var VERSION_NAME = { 3: 'MPEG1', 2: 'MPEG2', 0: 'MPEG2.5' };

  // --- ヘッダ解析 -------------------------------------------

  /**
   * 4バイトのフレームヘッダを解析する。Layer III 以外・不正値は null。
   */
  function parseHeader(b, i) {
    if (b[i] !== 0xff || (b[i + 1] & 0xe0) !== 0xe0) return null;

    var versionId = (b[i + 1] >> 3) & 0x03;   // 1 は予約（不正）
    var layerId   = (b[i + 1] >> 1) & 0x03;   // 1 = Layer III
    if (versionId === 1 || layerId !== 1) return null;

    var protection = b[i + 1] & 0x01;         // 0 = CRCあり
    var brIndex    = (b[i + 2] >> 4) & 0x0f;
    var srIndex    = (b[i + 2] >> 2) & 0x03;
    var padding    = (b[i + 2] >> 1) & 0x01;
    var chMode     = (b[i + 3] >> 6) & 0x03;  // 3 = モノラル

    if (brIndex === 0 || brIndex === 15 || srIndex === 3) return null;

    var isV1       = versionId === 3;
    var bitrate    = (isV1 ? BITRATE_V1 : BITRATE_V2)[brIndex] * 1000;
    var sampleRate = SAMPLE_RATES[versionId][srIndex];
    var spf        = isV1 ? 1152 : 576;       // 1フレームのサンプル数
    var length     = Math.floor(spf / 8 * bitrate / sampleRate) + padding;

    if (length < 24) return null;

    return {
      versionId: versionId,
      layerId: layerId,
      protection: protection,
      brIndex: brIndex,
      srIndex: srIndex,
      padding: padding,
      chMode: chMode,
      channels: chMode === 3 ? 1 : 2,
      bitrate: bitrate,
      sampleRate: sampleRate,
      samplesPerFrame: spf,
      length: length
    };
  }

  /** サイド情報のバイト数（Xingヘッダの位置決めに必要） */
  function sideInfoSize(h) {
    if (h.versionId === 3) return h.channels === 1 ? 17 : 32;  // MPEG1
    return h.channels === 1 ? 9 : 17;                          // MPEG2 / 2.5
  }

  /** そのフレームが Xing / Info / VBRI ヘッダ（＝音声ではない）か */
  function isTagFrame(b, off, h) {
    var p = off + 4 + sideInfoSize(h);
    if (p + 4 <= b.length) {
      var s = String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]);
      if (s === 'Xing' || s === 'Info') return true;
    }
    var v = off + 36;
    if (v + 4 <= b.length &&
        b[v] === 0x56 && b[v + 1] === 0x42 && b[v + 2] === 0x52 && b[v + 3] === 0x49) {
      return true; // 'VBRI'
    }
    return false;
  }

  // --- タグのスキップ ---------------------------------------

  /** 先頭の ID3v2 タグを飛ばした位置を返す */
  function skipID3v2(b) {
    var p = 0;
    while (p + 10 <= b.length &&
           b[p] === 0x49 && b[p + 1] === 0x44 && b[p + 2] === 0x33) { // 'ID3'
      var size = (b[p + 6] & 0x7f) << 21 | (b[p + 7] & 0x7f) << 14 |
                 (b[p + 8] & 0x7f) << 7  | (b[p + 9] & 0x7f);
      var footer = (b[p + 5] & 0x10) ? 10 : 0;
      p += 10 + size + footer;
    }
    return p;
  }

  /** 末尾の ID3v1 / APE タグを除いた終端位置を返す */
  function trimTrailingTags(b) {
    var end = b.length;

    // APEv2 footer（32バイト固定）
    if (end >= 32) {
      var a = end - 32;
      if (b[a] === 0x41 && b[a + 1] === 0x50 && b[a + 2] === 0x45 &&
          b[a + 3] === 0x54 && b[a + 4] === 0x41 && b[a + 5] === 0x47) { // 'APETAG'
        var apeSize = b[a + 12] | b[a + 13] << 8 | b[a + 14] << 16 | b[a + 15] << 24;
        if (apeSize > 0 && apeSize <= end) end -= apeSize;
      }
    }

    // ID3v1（128バイト固定）
    if (end >= 128) {
      var t = end - 128;
      if (b[t] === 0x54 && b[t + 1] === 0x41 && b[t + 2] === 0x47) end -= 128; // 'TAG'
    }

    return end;
  }

  // --- ファイル全体の解析 -----------------------------------

  /**
   * MP3を解析して、音声フレームの範囲・長さ・形式情報を返す。
   * 音声データは持たない（メモリ節約のため、結合時に読み直す）。
   */
  function parse(arrayBuffer) {
    var b   = new Uint8Array(arrayBuffer);
    var end = trimTrailingTags(b);
    var p   = skipID3v2(b);

    // 最初の正しいフレームを探す（連続2フレーム一致で確定）
    var first = -1, firstHeader = null;
    for (var s = p; s < end - 4; s++) {
      if (b[s] !== 0xff) continue;
      var h = parseHeader(b, s);
      if (!h) continue;
      var n = s + h.length;
      if (n + 4 <= end && parseHeader(b, n)) { first = s; firstHeader = h; break; }
      if (n >= end) { first = s; firstHeader = h; break; } // 1フレームだけのファイル
    }
    if (first < 0) return null;

    // Xing / VBRI ヘッダフレームなら音声ではないので飛ばす
    if (isTagFrame(b, first, firstHeader)) {
      var skipped = first + firstHeader.length;
      var h2 = skipped + 4 <= end ? parseHeader(b, skipped) : null;
      if (h2) { first = skipped; firstHeader = h2; }
    }

    // フレームを順に読む
    var offsets    = [];   // 先頭フレームからの相対バイト位置
    var frames     = 0;
    var samples    = 0;
    var bitrateSum = 0;
    var cbr        = true;
    var firstBrIdx = firstHeader.brIndex;
    var maxCh      = 1;
    var pos        = first;

    while (pos + 4 <= end) {
      var fh = parseHeader(b, pos);
      if (!fh) {
        // 途中にゴミがある場合は次の同期を探し直す
        var re = -1;
        for (var q = pos + 1; q < end - 4; q++) {
          if (b[q] === 0xff && parseHeader(b, q)) { re = q; break; }
        }
        if (re < 0) break;
        pos = re;
        continue;
      }
      if (pos + fh.length > end) break;

      offsets.push(pos - first);
      frames++;
      samples    += fh.samplesPerFrame;
      bitrateSum += fh.bitrate;
      if (fh.brIndex !== firstBrIdx) cbr = false;
      if (fh.channels > maxCh) maxCh = fh.channels;

      pos += fh.length;
    }

    if (frames === 0) return null;

    return {
      versionId:       firstHeader.versionId,
      versionName:     VERSION_NAME[firstHeader.versionId],
      srIndex:         firstHeader.srIndex,
      sampleRate:      firstHeader.sampleRate,
      channels:        maxCh,
      chMode:          firstHeader.chMode,
      samplesPerFrame: firstHeader.samplesPerFrame,
      cbr:             cbr,
      avgBitrate:      Math.round(bitrateSum / frames),
      frameCount:      frames,
      duration:        samples / firstHeader.sampleRate,
      audioStart:      first,          // 音声フレーム開始位置
      audioEnd:        pos,            // 音声フレーム終了位置
      audioBytes:      pos - first,
      frameOffsets:    offsets
    };
  }

  // --- Xing(Info) ヘッダの生成 ------------------------------

  /**
   * 結合後ストリーム用の Xing / Info ヘッダフレームを1つ作る。
   * これにより再生時間・シークが正しく扱われる。
   */
  function buildXingFrame(info) {
    var isV1    = info.versionId === 3;
    var table   = isV1 ? BITRATE_V1 : BITRATE_V2;
    var spf     = isV1 ? 1152 : 576;
    var chMode  = info.chMode;
    var chCount = chMode === 3 ? 1 : 2;
    var siSize  = isV1 ? (chCount === 1 ? 17 : 32) : (chCount === 1 ? 9 : 17);
    var needed  = 4 + siSize + 4 /*'Xing'*/ + 4 /*flags*/ + 4 /*frames*/ + 4 /*bytes*/ + 100 /*TOC*/;

    // 必要な長さが収まる最小のビットレートを選ぶ
    var brIndex = 0, frameLen = 0;
    for (var i = 1; i <= 14; i++) {
      var len = Math.floor(spf / 8 * (table[i] * 1000) / info.sampleRate);
      if (len >= needed) { brIndex = i; frameLen = len; break; }
    }
    if (!brIndex) { brIndex = 14; frameLen = needed; }

    var f = new Uint8Array(frameLen);

    // フレームヘッダ（CRCなし / パディングなし / mode ext 0 / original）
    f[0] = 0xff;
    f[1] = 0xe0 | (info.versionId << 3) | (1 << 1) | 1;
    f[2] = (brIndex << 4) | (info.srIndex << 2);
    f[3] = (chMode << 6) | 0x04;

    var p = 4 + siSize;   // サイド情報部分は 0 のままでよい

    // 'Xing'（可変ビットレート）/ 'Info'（固定ビットレート）
    var tag = info.vbr ? 'Xing' : 'Info';
    f[p++] = tag.charCodeAt(0); f[p++] = tag.charCodeAt(1);
    f[p++] = tag.charCodeAt(2); f[p++] = tag.charCodeAt(3);

    // flags: frames | bytes | TOC
    f[p++] = 0; f[p++] = 0; f[p++] = 0; f[p++] = 0x07;

    var totalBytes = frameLen + info.audioBytes;
    p = writeU32(f, p, info.frameCount);   // Xingフレーム自身は含めない
    p = writeU32(f, p, totalBytes);        // ファイル全体のバイト数

    // TOC: 再生位置0〜99% → ファイル内のバイト位置(0〜255)
    for (var t = 0; t < 100; t++) {
      var fi  = Math.floor(t / 100 * info.frameCount);
      var off = frameLen + (info.frameOffsets[fi] || 0);
      var v   = Math.floor(off / totalBytes * 256);
      f[p++] = v > 255 ? 255 : v;
    }

    return f;
  }

  function writeU32(a, p, v) {
    a[p]     = (v >>> 24) & 0xff;
    a[p + 1] = (v >>> 16) & 0xff;
    a[p + 2] = (v >>> 8)  & 0xff;
    a[p + 3] = v & 0xff;
    return p + 4;
  }

  // --- 互換判定 ---------------------------------------------

  /**
   * 全ファイルを再エンコードなしで連結できるか。
   * サンプリング周波数・チャンネル数・MPEGバージョンが揃っていればOK。
   */
  function canFastJoin(metas) {
    if (!metas.length) return false;
    var a = metas[0];
    if (!a) return false;
    for (var i = 1; i < metas.length; i++) {
      var m = metas[i];
      if (!m) return false;
      if (m.sampleRate !== a.sampleRate) return false;
      if (m.channels   !== a.channels)   return false;
      if (m.versionId  !== a.versionId)  return false;
    }
    return true;
  }

  // --- 無劣化結合 -------------------------------------------

  /**
   * items: [{ file, meta }] を順番どおりに連結して Blob を返す。
   * onProgress(0〜1) で進捗を通知する。
   */
  async function fastJoin(items, onProgress) {
    var parts        = [];
    var frameOffsets = [];
    var base         = 0;
    var frameCount   = 0;
    var duration     = 0;
    var vbr          = false;
    var brIndex      = items[0].meta.avgBitrate;

    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      var m  = it.meta;

      var buf   = await it.file.arrayBuffer();
      var bytes = new Uint8Array(buf, m.audioStart, m.audioBytes);
      parts.push(bytes.slice());   // 元のArrayBufferを解放できるようコピー

      for (var k = 0; k < m.frameOffsets.length; k++) {
        frameOffsets.push(base + m.frameOffsets[k]);
      }
      base       += m.audioBytes;
      frameCount += m.frameCount;
      duration   += m.duration;
      if (!m.cbr || m.avgBitrate !== brIndex) vbr = true;

      if (onProgress) onProgress((i + 1) / items.length);
    }

    var head = buildXingFrame({
      versionId:    items[0].meta.versionId,
      srIndex:      items[0].meta.srIndex,
      sampleRate:   items[0].meta.sampleRate,
      chMode:       items[0].meta.chMode,
      frameCount:   frameCount,
      audioBytes:   base,
      frameOffsets: frameOffsets,
      vbr:          vbr
    });

    parts.unshift(head);
    return { blob: new Blob(parts, { type: 'audio/mpeg' }), duration: duration };
  }

  // --- 表示用フォーマット -----------------------------------

  function formatTime(sec) {
    if (!isFinite(sec) || sec < 0) sec = 0;
    var total = Math.round(sec);
    var h = Math.floor(total / 3600);
    var m = Math.floor(total % 3600 / 60);
    var s = total % 60;
    var mm = (h > 0 && m < 10 ? '0' : '') + m;
    return (h > 0 ? h + ':' : '') + mm + ':' + (s < 10 ? '0' : '') + s;
  }

  function formatSize(bytes) {
    if (bytes >= 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + 'MB';
    if (bytes >= 1024)        return Math.round(bytes / 1024) + 'KB';
    return bytes + 'B';
  }

  return {
    parse: parse,
    canFastJoin: canFastJoin,
    fastJoin: fastJoin,
    formatTime: formatTime,
    formatSize: formatSize
  };
})();
