/* ===========================================================
   app.js — 画面まわり（追加 → 並べ替え → 結合 → 保存）
   =========================================================== */

(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };

  var dropzone   = $('dropzone');
  var fileInput  = $('fileInput');
  var pickBtn    = $('pickBtn');
  var alertBox   = $('alert');
  var listSec    = $('listSection');
  var listEl     = $('list');
  var countEl    = $('count');
  var totalEl    = $('total');
  var clearBtn   = $('clearBtn');
  var mergeBtn   = $('mergeBtn');
  var progBox    = $('progressBox');
  var progBar    = $('progressBar');
  var progText   = $('progressText');
  var progNote   = $('progressNote');
  var resultSec  = $('resultSection');
  var resultMeta = $('resultMeta');
  var resultAudio= $('resultAudio');
  var saveBtn    = $('saveBtn');
  var preview    = $('preview');

  var items     = [];      // { id, file, meta, url }
  var seq       = 0;
  var playingId = null;
  var busy      = false;
  var resultUrl = null;

  // =========================================================
  // お知らせ表示
  // =========================================================

  var alertTimer = null;

  function showAlert(msg) {
    alertBox.textContent = msg;
    alertBox.hidden = false;
    clearTimeout(alertTimer);
    alertTimer = setTimeout(hideAlert, 7000);
  }

  function hideAlert() {
    alertBox.hidden = true;
    alertBox.textContent = '';
  }

  // =========================================================
  // ファイル追加
  // =========================================================

  function isMp3(file) {
    if (/\.mp3$/i.test(file.name)) return true;
    return file.type === 'audio/mpeg' || file.type === 'audio/mp3';
  }

  async function addFiles(fileList) {
    if (busy) return;

    var files    = Array.prototype.slice.call(fileList);
    var accepted = files.filter(isMp3);
    var rejected = files.length - accepted.length;

    if (rejected > 0) showAlert('MP3ファイルのみ追加できます。');
    if (!accepted.length) return;
    if (rejected === 0) hideAlert();

    var broken = [];

    for (var i = 0; i < accepted.length; i++) {
      var file = accepted[i];
      var meta = null;
      try {
        meta = MP3.parse(await file.arrayBuffer());
      } catch (e) {
        meta = null;
      }
      if (!meta) { broken.push(file.name); continue; }

      items.push({ id: ++seq, file: file, meta: meta, url: null });
    }

    if (broken.length) {
      showAlert('読み込めないファイルがありました：' + broken.join('、'));
    }

    clearResult();
    render();
  }

  // =========================================================
  // 一覧の描画
  // =========================================================

  function render() {
    listEl.innerHTML = '';

    items.forEach(function (item, i) {
      var li = document.createElement('li');
      li.className = 'item';
      li.dataset.id = item.id;

      // ドラッグ用ハンドル
      var handle = document.createElement('button');
      handle.type = 'button';
      handle.className = 'handle';
      handle.textContent = '≡';
      handle.title = 'ドラッグして並べ替え（↑↓キーでも移動できます）';
      handle.setAttribute('aria-label', (i + 1) + '番目：ドラッグして並べ替え');
      handle.addEventListener('pointerdown', onDragStart);
      handle.addEventListener('keydown', onHandleKey);

      // 順番
      var idx = document.createElement('span');
      idx.className = 'idx';
      idx.textContent = (i + 1 < 10 ? '0' : '') + (i + 1);

      // ファイル名 / 情報
      var meta = document.createElement('span');
      meta.className = 'meta';

      var name = document.createElement('span');
      name.className = 'fname';
      name.textContent = item.file.name;
      name.title = item.file.name;

      var sub = document.createElement('span');
      sub.className = 'sub';
      sub.textContent = MP3.formatTime(item.meta.duration) + '　' +
                        MP3.formatSize(item.file.size) + '　' +
                        Math.round(item.meta.avgBitrate / 1000) + 'kbps　' +
                        (item.meta.sampleRate / 1000) + 'kHz　' +
                        (item.meta.channels === 1 ? 'モノラル' : 'ステレオ');

      meta.appendChild(name);
      meta.appendChild(sub);

      // 再生 / 一時停止
      var play = document.createElement('button');
      play.type = 'button';
      play.className = 'icon-btn play';
      var isPlaying = playingId === item.id && !preview.paused;
      play.textContent = isPlaying ? '❚❚' : '▶';
      if (isPlaying) play.classList.add('playing');
      play.setAttribute('aria-label', item.file.name + ' を再生');
      play.addEventListener('click', function () { togglePlay(item); });

      // 削除
      var del = document.createElement('button');
      del.type = 'button';
      del.className = 'icon-btn del';
      del.textContent = '✕';
      del.setAttribute('aria-label', item.file.name + ' を削除');
      del.addEventListener('click', function () { removeItem(item.id); });

      li.appendChild(handle);
      li.appendChild(idx);
      li.appendChild(meta);
      li.appendChild(play);
      li.appendChild(del);
      listEl.appendChild(li);
    });

    listSec.hidden = items.length === 0;
    countEl.textContent = items.length + '件';

    var dur = 0, size = 0;
    items.forEach(function (it) { dur += it.meta.duration; size += it.file.size; });
    totalEl.textContent = items.length
      ? '合計 ' + MP3.formatTime(dur) + '　/　' + MP3.formatSize(size)
      : '';

    // 1件のときも押せるようにして、理由（2つ以上必要）を伝える
    mergeBtn.disabled = busy || items.length === 0;
  }

  // =========================================================
  // 削除
  // =========================================================

  function removeItem(id) {
    if (busy) return;
    if (playingId === id) stopPlay();

    var i = items.findIndex(function (it) { return it.id === id; });
    if (i < 0) return;
    if (items[i].url) URL.revokeObjectURL(items[i].url);
    items.splice(i, 1);

    hideAlert();
    clearResult();
    render();
  }

  function clearAll() {
    if (busy || !items.length) return;
    stopPlay();
    items.forEach(function (it) { if (it.url) URL.revokeObjectURL(it.url); });
    items = [];
    hideAlert();
    clearResult();
    render();
  }

  // =========================================================
  // プレビュー再生
  // =========================================================

  function togglePlay(item) {
    if (playingId === item.id) {
      if (preview.paused) { preview.play().catch(noop); }
      else { preview.pause(); }
      render();
      return;
    }
    if (!item.url) item.url = URL.createObjectURL(item.file);
    playingId = item.id;
    preview.src = item.url;
    preview.currentTime = 0;
    preview.play().catch(noop);
    render();
  }

  function stopPlay() {
    preview.pause();
    preview.removeAttribute('src');
    preview.load();
    playingId = null;
  }

  function noop() {}

  preview.addEventListener('play',  render);
  preview.addEventListener('pause', render);
  preview.addEventListener('ended', function () { playingId = null; render(); });

  // =========================================================
  // 並べ替え（マウス・タッチ共通のポインタ操作）
  // =========================================================

  var drag = null;

  function onDragStart(e) {
    if (busy || items.length < 2) return;
    if (e.button !== undefined && e.button !== 0) return;

    var li = e.currentTarget.closest('.item');
    if (!li) return;

    e.preventDefault();
    drag = { li: li, id: Number(li.dataset.id), moved: false };
    li.classList.add('dragging');
    document.body.classList.add('dragging-now');   // ドラッグ中の文字選択を防ぐ

    try { e.currentTarget.setPointerCapture(e.pointerId); } catch (err) {}
    document.addEventListener('pointermove', onDragMove);
    document.addEventListener('pointerup', onDragEnd);
    document.addEventListener('pointercancel', onDragEnd);
  }

  function onDragMove(e) {
    if (!drag) return;
    e.preventDefault();
    drag.moved = true;

    var rows = Array.prototype.slice.call(listEl.querySelectorAll('.item'));
    var y = e.clientY;
    var target = null;

    for (var i = 0; i < rows.length; i++) {
      var r = rows[i].getBoundingClientRect();
      if (y < r.top + r.height / 2) { target = rows[i]; break; }
    }

    if (target === drag.li) return;
    if (target) listEl.insertBefore(drag.li, target);
    else if (rows[rows.length - 1] !== drag.li) listEl.appendChild(drag.li);
  }

  function onDragEnd() {
    if (!drag) return;
    document.removeEventListener('pointermove', onDragMove);
    document.removeEventListener('pointerup', onDragEnd);
    document.removeEventListener('pointercancel', onDragEnd);

    drag.li.classList.remove('dragging');
    document.body.classList.remove('dragging-now');
    var moved = drag.moved;
    drag = null;

    if (moved) { syncOrderFromDom(); clearResult(); render(); }
  }

  /** DOMの並び順を items 配列に反映する */
  function syncOrderFromDom() {
    var ids = Array.prototype.slice.call(listEl.querySelectorAll('.item'))
      .map(function (el) { return Number(el.dataset.id); });

    items.sort(function (a, b) { return ids.indexOf(a.id) - ids.indexOf(b.id); });
  }

  /** キーボードでも並べ替えできるようにする */
  function onHandleKey(e) {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    if (busy) return;

    var li = e.currentTarget.closest('.item');
    var id = Number(li.dataset.id);
    var i  = items.findIndex(function (it) { return it.id === id; });
    var j  = e.key === 'ArrowUp' ? i - 1 : i + 1;
    if (j < 0 || j >= items.length) return;

    e.preventDefault();
    items.splice(j, 0, items.splice(i, 1)[0]);
    clearResult();
    render();

    var next = listEl.querySelector('.item[data-id="' + id + '"] .handle');
    if (next) next.focus();
  }

  // =========================================================
  // 結合
  // =========================================================

  function setProgress(ratio, note) {
    progBar.style.width = Math.max(0, Math.min(1, ratio)) * 100 + '%';
    if (note !== undefined) progNote.textContent = note;
  }

  function clearResult() {
    resultSec.hidden = true;
    resultAudio.pause();
    resultAudio.removeAttribute('src');
    resultAudio.load();
    if (resultUrl) { URL.revokeObjectURL(resultUrl); resultUrl = null; }
    saveBtn.removeAttribute('href');
  }

  async function merge() {
    if (busy) return;

    if (items.length < 2) {
      showAlert('2つ以上のMP3ファイルを追加してください。');
      return;
    }

    busy = true;
    hideAlert();
    clearResult();
    stopPlay();
    mergeBtn.disabled = true;
    clearBtn.disabled = true;
    progBox.hidden = false;
    setProgress(0, '');
    render();

    var metas = items.map(function (it) { return it.meta; });
    var fast  = MP3.canFastJoin(metas);

    progText.textContent = 'MP3を結合しています…';
    setProgress(0.02, fast
      ? '形式が同じため、再エンコードなしでそのままつなぎます'
      : '形式が異なるため、そろえてから結合します（少し時間がかかります）');

    try {
      var out;

      if (fast) {
        out = await MP3.fastJoin(items, function (r) { setProgress(0.02 + r * 0.96); });
      } else {
        var target = Encoder.pickTarget(metas);
        setProgress(0.02,
          '形式が異なるため、' + (target.sampleRate / 1000) + 'kHz / ' +
          (target.channels === 1 ? 'モノラル' : 'ステレオ') + ' / ' +
          target.kbps + 'kbps にそろえて結合します');

        out = await Encoder.reencode(items, target, function (r, label) {
          setProgress(0.02 + r * 0.96, label ? '処理中：' + label : '');
        });
      }

      if (!out.blob || out.blob.size === 0) throw new Error('empty');

      setProgress(1, '');
      showResult(out.blob, out.duration, fast);

    } catch (err) {
      console.error(err);
      progBox.hidden = true;
      showAlert(err && err.message && /読み込めません|エンコーダ/.test(err.message)
        ? err.message
        : 'MP3の結合に失敗しました。ファイルを確認してもう一度お試しください。');
    } finally {
      busy = false;
      clearBtn.disabled = false;
      render();
    }
  }

  function showResult(blob, duration, fast) {
    progBox.hidden = true;

    resultUrl = URL.createObjectURL(blob);
    saveBtn.href = resultUrl;
    saveBtn.download = 'merged.mp3';
    resultAudio.src = resultUrl;

    resultMeta.textContent =
      'merged.mp3　/　' + MP3.formatTime(duration) + '　/　' + MP3.formatSize(blob.size) +
      '　/　' + (fast ? '無劣化結合' : '再エンコード');

    resultSec.hidden = false;
    resultSec.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  // =========================================================
  // イベント登録
  // =========================================================

  pickBtn.addEventListener('click', function (e) {
    e.stopPropagation();
    fileInput.click();
  });

  dropzone.addEventListener('click', function () { if (!busy) fileInput.click(); });

  dropzone.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); }
  });

  fileInput.addEventListener('change', function () {
    addFiles(fileInput.files);
    fileInput.value = '';
  });

  ['dragenter', 'dragover'].forEach(function (type) {
    dropzone.addEventListener(type, function (e) {
      e.preventDefault();
      if (!busy) dropzone.classList.add('dragover');
    });
  });

  ['dragleave', 'dragend'].forEach(function (type) {
    dropzone.addEventListener(type, function (e) {
      if (e.target === dropzone) dropzone.classList.remove('dragover');
    });
  });

  dropzone.addEventListener('drop', function (e) {
    e.preventDefault();
    dropzone.classList.remove('dragover');
    if (e.dataTransfer && e.dataTransfer.files) addFiles(e.dataTransfer.files);
  });

  // 画面外へのドロップでブラウザがファイルを開いてしまうのを防ぐ
  window.addEventListener('dragover', function (e) { e.preventDefault(); });
  window.addEventListener('drop',     function (e) { e.preventDefault(); });

  clearBtn.addEventListener('click', clearAll);
  mergeBtn.addEventListener('click', merge);

  window.addEventListener('beforeunload', function (e) {
    if (busy) { e.preventDefault(); e.returnValue = ''; }
  });

  render();
})();
