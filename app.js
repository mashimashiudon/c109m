'use strict';
/* C109HUB モバイル（携帯・タブレット用の Web アプリ。2026-12-15〜）
   ・マスター … 開いた xlsx の商品を、カードで見る・文字で探す・詳しく見る（拡大）
   ・写真で探す … 撮った写真（何枚でも）に写っている商品を、マスターの画像から探す（比べ方はパソコン版の「まとめて探す」と同じ。lib/imgbatch-worker.js）
   ・一覧 … 見つけた商品・手で選んだ商品を、画像つきのエクセルにして、共有（LINE・ドライブなど）か保存
   xlsx は見るだけで、変えない。どこにも送らない（携帯の中だけで読む） */
(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const norm = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
  const normHead = (s) => String(s || '').replace(/\s+/g, '');
  const tick = () => new Promise((r) => setTimeout(r, 0));
  let toastT = 0;
  function toast(t) { const n = $('toast'); n.textContent = t; n.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => n.classList.remove('on'), 2600); }
  function busy(on, t) { $('busy').classList.toggle('on', !!on); $('busyT').textContent = t || ''; }

  /* ---------- 携帯の中に覚えておく（IndexedDB） ---------- */
  const DB = {
    db: null,
    open() { if (this.db) return Promise.resolve(this.db); return new Promise((res, rej) => { const r = indexedDB.open('c109hub-mobile', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => { this.db = r.result; res(this.db); }; r.onerror = () => rej(r.error); }); },
    async get(k) { const db = await this.open(); return new Promise((res, rej) => { const r = db.transaction('kv').objectStore('kv').get(k); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); },
    async set(k, v) { const db = await this.open(); return new Promise((res, rej) => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = () => res(); t.onerror = t.onabort = () => rej(t.error); }); },
    async del(ks) { const db = await this.open(); return new Promise((res) => { const t = db.transaction('kv', 'readwrite'), s = t.objectStore('kv'); for (const k of ks) s.delete(k); t.oncomplete = t.onerror = t.onabort = () => res(); }); },
  };
  const PREF = { shop: '', img: true, src: 'master', miss: true };
  try { Object.assign(PREF, JSON.parse(localStorage.getItem('c109m-pref') || '{}')); } catch (e) { /* */ }
  const savePref = () => { try { localStorage.setItem('c109m-pref', JSON.stringify(PREF)); } catch (e) { /* */ } };

  /* ---------- 状態 ---------- */
  const S = { book: null, name: '', size: 0, sheet: 0, M: null, F: null, text: null, q: [], hits: [], shown: 0, manual: [] };
  const IB = { items: [], run: false, stop: false, pool: null, no: 0 };

  /* ---------- 画面の切り替え・戻る（Android の戻るボタンでも閉じる） ---------- */
  const OV = [];
  function openOv(close) { OV.push(close); history.pushState({ ov: OV.length }, ''); }
  function closeOv() { if (OV.length) history.back(); }
  window.addEventListener('popstate', () => { const f = OV.pop(); if (f) f(); });
  function show(v) {
    for (const s of document.querySelectorAll('.view')) s.classList.toggle('on', s.id === v);
    for (const b of document.querySelectorAll('#nav button')) b.classList.toggle('on', b.dataset.v === v);
    if (v === 'vList') renderList(); else if (v === 'vFind') renderItems();
  }
  $('nav').addEventListener('click', (e) => { const b = e.target.closest('button[data-v]'); if (b) show(b.dataset.v); });

  /* ---------- xlsx を開く ---------- */
  $('startOpen').onclick = () => $('bookIn').click(); $('openBtn').onclick = () => { if (BK.l.length) bookMenu(); else $('bookIn').click(); };
  $('bookIn').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) pickFile(f); };
  /* 速く開くためのしくみ（2026-12-15）
     ・選んだファイルは、はじめに1回で全部受け取る（Google ドライブなどのファイルは、少しずつ何度も読むととても遅いことがある）
     ・読み取った結果を携帯に覚えておき（'parsed:番号'）、次からはエクセルを読み直さない。アプリを開いたら、前回の続きを自動で出す
     ・開いたエクセルは7つまで覚える（2026-12-17。前は3つ）（'books' に一覧、'blob:番号' に中身）。同じファイルを選び直したら、中身の指紋で見分けて、覚えてある物を出す（2026-12-16） */
  const PARSED = 3, KEEP = 7, sec = (ms) => (ms / 1000).toFixed(1) + '秒', MB = (n) => (n / 1048576).toFixed(1);
  async function receive(f) {
    if (f.size > 250 * 1048576 || !f.stream) return f;
    const rd = f.stream().getReader(), part = []; let n = 0, at = 0;
    for (;;) { const { done, value } = await rd.read(); if (done) break; part.push(value); n += value.length; if (performance.now() - at > 150) { at = performance.now(); busy(true, `ファイルを受け取っています… ${MB(n)} / ${MB(f.size)}MB`); } }
    return new Blob(part);
  }
  let PAR = null, parT = 0; // いま開いているブックの、読み取った結果
  const BK = { l: [] }; // 覚えているエクセル（新しい順）{id, name, size, fp, sheet, at}
  const saveBooks = () => DB.set('books', BK.l.map((b) => ({ ...b }))).catch(() => {});
  const forget = (ids) => DB.del(ids.flatMap((id) => ['blob:' + id, 'parsed:' + id, 'feat:' + id]));
  const saveParsed = () => { clearTimeout(parT); const p = PAR; parT = setTimeout(() => { if (BK.l.some((b) => b.id === p.id)) DB.set('parsed:' + p.id, p).catch(() => {}); }, 800); };
  async function keepBook(e, blob) { // 空きが足りないときは、古い物から外してもう一度
    const old = BK.l.slice(KEEP); BK.l = BK.l.slice(0, KEEP); if (old.length) await forget(old.map((b) => b.id));
    for (;;) {
      try { await DB.set('blob:' + e.id, blob); break; } catch (err) {
        const last = BK.l[BK.l.length - 1]; if (last && last.id !== e.id) { BK.l.pop(); await forget([last.id]); continue; }
        BK.l = BK.l.filter((b) => b !== e); await forget([e.id]); toast('携帯の空きが足りず、エクセルを覚えておけませんでした（次も選び直してください）'); break;
      }
    }
    await saveBooks();
  }
  // 選んだファイルが、覚えている物と同じなら、読み直さずにそれを出す
  async function pickFile(f) {
    const same = BK.l.filter((b) => b.size === f.size);
    if (same.length) {
      busy(true, '前に開いたファイルか確かめています…'); let fp = ''; try { fp = await Book.fingerprint(f); } catch (e) { /* 下で読み直す */ }
      const b = fp && same.find((x) => x.fp === fp); busy(false); if (b && await openSaved(b, true)) return;
    }
    await openFile(f, f.name, true);
  }
  async function openSaved(b, picked) {
    const say = `「${b.name}」は前に開いたファイルなので、すぐ出しました`;
    if (S.book && PAR && PAR.id === b.id) { show('vMaster'); if (picked) toast(say); return true; }
    busy(true, 'エクセルを開いています…'); let blob = null, p = null;
    try { blob = await DB.get('blob:' + b.id); p = blob && await DB.get('parsed:' + b.id); } catch (e) { /* */ }
    if (!blob) { busy(false); BK.l = BK.l.filter((x) => x !== b); await forget([b.id]); saveBooks(); return false; }
    const ok = await openFile(blob, b.name, false, b.sheet, p && p.v === PARSED ? p : null, b); if (ok && picked) toast(say); return ok;
  }
  function bookMenu() { // 「開く」を押したとき: 前に開いたエクセルと、ファイルを選ぶ
    const el = document.createElement('div'); el.className = 'sheet';
    const draw = () => { el.innerHTML = `<div class="sh-hd"><button data-b="x">← 戻る</button><b>エクセルを開く</b></div><div class="sh-bd"><div style="padding:14px 14px 6px;color:var(--ink2);font-size:13px">前に開いたエクセル（${KEEP}つまで覚えます）</div>${BK.l.map((b, i) => `<div class="lrow" style="align-items:center"><div class="m" data-b="open" data-i="${i}"><b>${esc(b.name)}</b><div class="sb">${MB(b.size)}MB${b.at ? '　' + new Date(b.at).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''}${PAR && PAR.id === b.id ? '　<b style="color:var(--ac)">いま開いています</b>' : ''}</div></div>${PAR && PAR.id === b.id ? '' : `<button data-b="rm" data-i="${i}">外す</button>`}</div>`).join('')}</div><div class="sh-ft"><button class="pri" data-b="pick">📂 ファイルを選ぶ</button></div>`; };
    draw(); document.body.appendChild(el);
    el.addEventListener('click', async (e) => {
      const n = e.target.closest('[data-b]'); if (!n) return; const a = n.dataset.b, b = BK.l[+n.dataset.i];
      if (a === 'x') closeOv(); else if (a === 'pick') { $('bookIn').click(); closeOv(); }
      else if (a === 'open' && b) { closeOv(); if (!await openSaved(b)) alert('覚えてあったエクセルを読めませんでした。「開く」→「ファイルを選ぶ」で選び直してください。'); }
      else if (a === 'rm' && b) { if (!confirm(`「${b.name}」を、この携帯の一覧から外しますか？（元のファイルは消えません）`)) return; BK.l = BK.l.filter((x) => x !== b); await forget([b.id]); saveBooks(); draw(); }
    });
    openOv(() => el.remove());
  }
  async function openFile(blob, name, remember, sheetName, par, saved) {
    busy(true, 'エクセルを読み込んでいます…'); const t0 = performance.now(); let t1 = t0;
    try {
      if (remember) { blob = await receive(blob); t1 = performance.now(); busy(true, 'エクセルを読み込んでいます…'); }
      let book; if (par) { book = { zip: new Book.Zip(blob), sheets: par.sheets }; book.zip.map = par.map; } else book = await Book.openBook(blob);
      if (!book.sheets.length) throw new Error('シートがありません');
      await flushWork(); freePool(); clearItems();
      Object.assign(S, { book, name, size: blob.size }); PAR = par || { v: PARSED, id: saved ? saved.id : `${name}|${blob.size}|${Date.now()}`, sheets: book.sheets, map: book.zip.map, M: {} };
      const ent = saved || { id: PAR.id, name, size: blob.size, fp: book.zip.fp || '' }; if (!ent.fp) ent.fp = book.zip.fp || await Book.fingerprint(blob); ent.at = Date.now();
      if (remember || saved) BK.l = [ent, ...BK.l.filter((b) => b.id !== ent.id)];
      const vis = book.sheets.map((s, i) => [s, i]).filter(([s]) => s.state === 'visible');
      const pick = (vis.find(([s]) => s.name === sheetName) || vis.find(([s]) => /マスター/.test(s.name)) || vis[0] || [null, 0])[1];
      $('sheetSel').innerHTML = book.sheets.map((s, i) => (s.state === 'visible' ? `<option value="${i}">${esc(s.name)}</option>` : '')).join('');
      $('sheetSel').style.display = vis.length > 1 ? '' : 'none'; $('openBtn').style.display = ''; $('nav').style.display = '';
      $('bkName').textContent = name;
      await loadSheet(pick); show('vMaster');
      const t2 = performance.now(); S.took = { receive: t1 - t0, read: t2 - t1 };
      toast(`${S.M.dataRows.length.toLocaleString()}件を開きました（${remember ? `受け取り ${sec(t1 - t0)}・読み取り ${sec(t2 - t1)}` : sec(t2 - t0)}）`);
      if (remember) { // 覚えるのは、画面を出したあとで
        if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
        S.kept = keepBook(ent, blob);
      } else if (saved) saveBooks();
    } catch (err) {
      busy(false);
      const xl = /\.(xlsx|xlsm)$/i.test(name || '');
      alert(xl ? 'エクセルを開けませんでした:\n' + (err.message || err)
        : `「${name || '選んだファイル'}」はエクセル（.xlsx）ではないようです。\n\nGoogle スプレッドシートになっているときは、パソコンか Google スプレッドシートのアプリで「ファイル」→「ダウンロード」→「Microsoft Excel（.xlsx）」で保存し直してから選んでください。`);
      return false;
    }
    busy(false); return true;
  }
  $('sheetSel').onchange = async (e) => { busy(true, 'シートを読み込んでいます…'); try { await flushWork(); freePool(); clearItems(); await loadSheet(+e.target.value); } catch (err) { alert('読み込めませんでした:\n' + (err.message || err)); } busy(false); show('vMaster'); };
  async function loadSheet(i) {
    S.sheet = i; $('sheetSel').value = String(i);
    const sh = S.book.sheets[i]; let M = PAR.M[i];
    if (!M) { if (!S.book.sst) { const b = await Book.openBook(S.book.zip.blob); S.book.sst = b.sst; S.book.dates = b.dates; } M = await Book.readSheet(S.book, sh); }
    S.M = M; S.F = fields(M); dropBlank(M, S.F);
    if (!PAR.M[i]) { const keep = new Set(M.dataRows); for (const rn of [...M.rows.keys()]) if (rn > M.headerRow && !keep.has(rn)) M.rows.delete(rn); PAR.M[i] = M; saveParsed(); }
    const me = BK.l.find((b) => b.id === PAR.id); if (me && me.sheet !== sh.name) { me.sheet = sh.name; saveBooks(); }
    S.text = null; S.q = []; $('q').value = ''; S.manual = [];
    THUMB.clear();
    shopOptions(); runSearch();
    await restoreWork();
    setTimeout(() => { if (S.M === M) warm(M); }, 400); // 写真検索の準備は、画面を出したあとに裏で
  }
  async function migrate() { // 前の版で覚えた1つ（'book'・'parsed'・'sheet'）を、新しい形へ
    const b = await DB.get('book'); if (!b || !b.blob) return [];
    const e = { id: b.id || `${b.name}|${b.blob.size}`, name: b.name, size: b.blob.size, fp: await Book.fingerprint(b.blob), sheet: await DB.get('sheet') || b.sheet, at: Date.now() };
    await DB.del(['parsed']); await DB.set('blob:' + e.id, b.blob); await DB.set('books', [e]); await DB.del(['book', 'sheet']); return [e];
  }
  (async () => { // 前回のエクセル
    try {
      BK.l = await DB.get('books') || await migrate(); const b = BK.l[0]; if (!b) return;
      const n = $('startLast'); n.style.display = ''; n.textContent = '📄 前に開いたエクセル'; n.onclick = bookMenu; if (!S.book) await openSaved(b);
    } catch (e) { busy(false); }
  })();

  /* ---------- 列の見分け（パソコン版の lib/kaitori.js と同じ見出し） ---------- */
  function fields(M) {
    const h = (c) => normHead(M.headers[c]), col = (re) => { for (let c = 1; c <= M.maxCol; c++) if (re.test(h(c))) return c; return 0; };
    const kind = col(/^(商品種類|頒布物)$/), shohin = col(/^商品名$/);
    const F = {
      circle: col(/^サークル名?$/) || col(/^サークル名?[/／]/) || col(/^(メーカー|企業|企業名|ブランド)$/), pair: col(/^サークル名?[｜|](作家|作家名)$/), author: col(/^(作家|作家名|作家名1)$/),
      kind: kind || shohin, title: col(/^(商品タイトル|タイトル|作品タイトル|題名)$/) || (kind ? shohin : 0) || col(/^頒布物補足/), chara: col(/^キャラ(クター)?名?$/), work: col(/^(作品名|所属|ジャンル)$/),
      day: col(/^day$/i), space: col(/^スペース/), venue: col(/^会場価格/), img2: col(/画像[2２]$/), author2: [], memo: [], shops: new Map(),
    };
    for (let c = 1; c <= M.maxCol; c++) {
      const x = h(c); if (/^作家名?[2-9]$/.test(x)) F.author2.push(c); if (/^(メモ|備考)/.test(x)) F.memo.push(c);
      const m = x.match(/^(売値|買値)(.*)$/); if (m) { const o = F.shops.get(m[2]) || {}, k = m[1] === '売値' ? 'sell' : 'buy'; if (!o[k]) o[k] = c; F.shops.set(m[2], o); }
    }
    if (!F.title && !F.kind && !F.circle) { // 見出しが分からない表: 文字がいちばん長い列を名前に
      let best = 0, bl = 0; const rows = M.dataRows.slice(0, 40);
      for (let c = 1; c <= M.maxCol; c++) { if (!M.headers[c]) continue; let t = 0; for (const rn of rows) t += txt(rn, c, M).length; if (t > bl) { bl = t; best = c; } }
      F.title = best; F.guess = true;
    }
    return F;
  }
  /* 商品の中身が無い行は出さない（パソコン版の rowHasCardData と同じ考え方）。数式のエラー（#NAME? など）や更新日だけの行が、下まで続いているマスターがあるため */
  const ERRV = /^#(NAME\?|N\/A|REF!|VALUE!|DIV\/0!|NUM!|NULL!|SPILL!|CALC!)$/;
  function dropBlank(M, F) {
    const cols = [F.circle, F.pair, F.author, ...F.author2, F.kind, F.title, F.chara, F.work, F.venue, ...F.memo, ...[...F.shops.values()].flatMap((o) => [o.sell, o.buy])].filter(Boolean);
    const ok = (v) => { if (v == null) return false; const s = String(v).trim(); return s !== '' && !ERRV.test(s); };
    // 見出しが分からない表は、どの列でも何か入っていれば出す
    M.dataRows = M.dataRows.filter((rn) => { if (M.images.has(rn)) return true; const r = M.rows.get(rn) || []; return F.guess ? r.some(ok) : cols.some((c) => ok(r[c])); });
  }
  function raw(rn, c, M) { const r = c && (M || S.M).rows.get(rn); return r && r[c] != null ? r[c] : ''; }
  function txt(rn, c, M) { return String(raw(rn, c, M)).replace(/\s*\r?\n\s*/g, ' ').trim(); }
  function show1(rn, c) { // 画面に出す形（値段の列の数は 1,200 の形）
    const v = raw(rn, c); if (typeof v === 'number') { if (/^(売値|買値|会場価格|定価|通販価格|買取|初期値段)/.test(normHead(S.M.headers[c])) && Number.isInteger(v)) return v.toLocaleString('ja-JP'); return String(+v.toPrecision(15)); }
    return String(v);
  }
  function itemOf(rn) {
    const F = S.F; let circle = txt(rn, F.circle), author = txt(rn, F.author);
    if (!F.circle && F.pair) { const p = txt(rn, F.pair).split(/[｜|]/); circle = (p[0] || '').trim(); author = author || (p[1] || '').trim(); }
    let title = txt(rn, F.title);
    const m = /^[^「」]{0,8}「(.+)」\s*[｜|](.*)$/.exec(title); if (m) { title = m[1]; if (!circle) { const r = m[2].split(/[｜|]/).map((x) => x.trim()); circle = r[0] || ''; author = author || r[1] || ''; } }
    author = [author, ...F.author2.map((c) => txt(rn, c))].filter(Boolean).join('・');
    const kind = F.kind && !/^商品名/.test(normHead(S.M.headers[F.kind])) ? txt(rn, F.kind) : F.title ? txt(rn, F.kind) : '';
    return { circle, author, title, kind };
  }
  const shopNow = () => { const s = S.F.shops, k = s.has(PREF.shop) ? PREF.shop : [...s.keys()].find((x) => /秋葉原/.test(x)) ?? [...s.keys()][0] ?? ''; return { name: k, ...(s.get(k) || {}) }; };
  const priceOf = (rn) => { const s = shopNow(); return { sell: s.sell ? show1(rn, s.sell).trim() : '', buy: s.buy ? show1(rn, s.buy).trim() : '' }; };
  function memoOf(rn) {
    const seen = new Map(); for (const c of S.F.memo) { const v = String(raw(rn, c)).trim(); if (v) seen.set(v, [...(seen.get(v) || []), normHead(S.M.headers[c]).replace(/^(メモ|備考)/, '')].filter(Boolean)); }
    return [...seen].map(([v, n]) => (n.length ? `${[...new Set(n)].join('・')}: ${v}` : v)).join('\n');
  }
  function shopOptions() {
    const ks = [...S.F.shops.keys()], now = shopNow().name, html = ks.map((k) => `<option value="${esc(k)}"${k === now ? ' selected' : ''}>売値・買値: ${esc(k || '（店の名前なし）')}</option>`).join('');
    $('shopSel').innerHTML = html; $('shopSel').style.display = ks.length > 1 ? '' : 'none';
  }
  $('shopSel').onchange = (e) => { PREF.shop = e.target.value; savePref(); renderGrid(true); };
  // その行の画像（2つ目の画像の列は、カードに出さない）
  const imgsOf = (rn) => (S.M.images.get(rn) || []);
  const imgOf = (rn) => { const l = imgsOf(rn).filter((x) => !S.F.img2 || x.c !== S.F.img2); return (l[0] || imgsOf(rn)[0] || {}).path || ''; };
  const blobOf = (p) => S.book.zip.blobOf(p, Book.mimeOf(p));

  /* ---------- 小さな画像（見えている物から、3枚ずつ） ---------- */
  const THUMB = { url: new Map(), wait: new Map(), stack: [], active: 0, clear() { for (const u of this.url.values()) URL.revokeObjectURL(u); this.url.clear(); this.wait.clear(); this.stack = []; } };
  async function shrink(blob, max, type = 'image/jpeg') {
    const b = await createImageBitmap(blob), k = Math.min(1, max / Math.max(b.width, b.height));
    const cv = document.createElement('canvas'); cv.width = Math.max(1, Math.round(b.width * k)); cv.height = Math.max(1, Math.round(b.height * k));
    const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); g.drawImage(b, 0, 0, cv.width, cv.height); if (b.close) b.close();
    return new Promise((res) => cv.toBlob(res, type, 0.85));
  }
  function want(img) {
    const p = img.dataset.p; if (!p) return;
    if (THUMB.url.has(p)) { img.src = THUMB.url.get(p); return; }
    let set = THUMB.wait.get(p); if (!set) { set = new Set(); THUMB.wait.set(p, set); } set.add(img); THUMB.stack.push(p); pump();
  }
  function pump() {
    while (THUMB.active < 6 && THUMB.stack.length) {
      const p = THUMB.stack.pop(), set = THUMB.wait.get(p); if (THUMB.url.has(p)) continue;
      if (!set || ![...set].some((i) => i.isConnected)) { THUMB.wait.delete(p); continue; }
      THUMB.active++; THUMB.wait.delete(p); const book = S.book;
      candBlob(p).then((b) => (b.size < 300000 ? b : shrink(b, 360).catch(() => b))).then((b) => { if (S.book !== book) return; const u = URL.createObjectURL(b); THUMB.url.set(p, u); for (const i of set) if (i.isConnected && i.dataset.p === p) i.src = u; })
        .catch(() => {}).finally(() => { THUMB.active--; pump(); });
    }
  }
  const io = new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting) { io.unobserve(e.target); want(e.target); } }, { rootMargin: '400px' });
  const lazy = (root) => { for (const im of root.querySelectorAll('img[data-p]')) if (!im.src) io.observe(im); };

  /* ---------- マスター ---------- */
  function rowText() {
    if (S.text) return S.text; const M = S.M, a = new Map();
    for (const rn of M.dataRows) { const p = []; const r = M.rows.get(rn) || []; for (let c = 1; c <= M.maxCol; c++) if (r[c] != null && r[c] !== '' && !ERRV.test(r[c])) p.push(String(r[c])); const s = norm(p.join(' ')); a.set(rn, s + '\n' + s.replace(/\s/g, '')); }
    return (S.text = a);
  }
  function find(q) { const w = norm(q).split(/\s+/).filter(Boolean); if (!w.length) return S.M.dataRows.slice(); const r = []; for (const [rn, s] of rowText()) if (w.every((x) => s.includes(x))) r.push(rn); return r; }
  function runSearch() { S.hits = find($('q').value); renderGrid(); }
  let qT = 0; $('q').addEventListener('input', () => { clearTimeout(qT); qT = setTimeout(() => { runSearch(); $('vMaster').scrollTop = 0; }, 180); });
  $('q').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });
  const inList = () => new Set([...S.manual, ...IB.items.flatMap((it) => it.cands.filter((c) => c.on).map((c) => c.rn))]);
  function cardHtml(rn, on) {
    const o = itemOf(rn), p = imgOf(rn), pr = priceOf(rn), main = o.title || o.kind || o.circle || '（名前なし）', sub = [o.circle, o.author].filter((x) => x && x !== main).join('／');
    const venue = S.F.venue ? show1(rn, S.F.venue).trim() : '';
    return `<div class="card${on ? ' inlist' : ''}" data-rn="${rn}">${on ? '<span class="mk">一覧</span>' : ''}<div class="ph">${p ? `<img data-p="${esc(p)}" alt="">` : '<span class="no">画像なし</span>'}</div><div class="bd"><div class="tt">${esc(main)}</div>${sub ? `<div class="sb">${esc(sub)}</div>` : ''}${o.kind && o.kind !== main ? `<span class="tag">${esc(o.kind)}</span>` : ''}<div class="pr">${pr.sell ? `<span class="chip">売 ${esc(pr.sell)}</span>` : ''}${pr.buy ? `<span class="chip buy">買 ${esc(pr.buy)}</span>` : ''}${venue ? `<span class="chip" style="background:rgba(60,200,180,.15);color:var(--ac)">会場 ${esc(venue)}</span>` : ''}</div></div></div>`;
  }
  const CHUNK = 60;
  function renderGrid(keep) {
    const g = $('grid'), n = S.hits.length, total = S.M.dataRows.length;
    $('cnt').textContent = n === total ? `${total.toLocaleString()} 件` : `${n.toLocaleString()} / ${total.toLocaleString()} 件`;
    if (!n) { g.innerHTML = `<div class="empty" style="grid-column:1/-1">${total ? '見つかりませんでした。<br>言葉を減らすか、変えてみてください' : 'このシートには商品がありません'}</div>`; S.shown = 0; return; }
    const upto = keep ? Math.max(S.shown, CHUNK) : CHUNK, on = inList();
    g.innerHTML = S.hits.slice(0, upto).map((rn) => cardHtml(rn, on.has(rn))).join(''); S.shown = Math.min(upto, n); lazy(g);
  }
  function moreCards() { if (!S.M || S.shown >= S.hits.length) return; const g = $('grid'), on = inList(), add = S.hits.slice(S.shown, S.shown + CHUNK); g.insertAdjacentHTML('beforeend', add.map((rn) => cardHtml(rn, on.has(rn))).join('')); S.shown += add.length; lazy(g); }
  new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) moreCards(); }, { root: $('vMaster'), rootMargin: '600px' }).observe($('more'));
  $('grid').addEventListener('click', (e) => { const c = e.target.closest('.card[data-rn]'); if (c) openDetail(+c.dataset.rn); });

  /* ---------- 詳しく見る ---------- */
  function openDetail(rn) {
    const o = itemOf(rn), ims = imgsOf(rn), M = S.M; let cur = 0;
    const el = document.createElement('div'); el.className = 'sheet';
    const dl = []; const r = M.rows.get(rn) || [];
    for (let c = 1; c <= M.maxCol; c++) { if (r[c] == null || r[c] === '') continue; dl.push(`<dt>${esc(M.headers[c] || '列' + c)}</dt><dd>${esc(show1(rn, c))}</dd>`); }
    const btn = () => { const on = inList().has(rn), man = S.manual.includes(rn); return on && !man ? '<button disabled>✓ 写真から一覧に入っています</button>' : on ? '<button data-d="rm">✓ 一覧に入っています（外す）</button>' : '<button class="pri" data-d="add">＋ 一覧に入れる</button>'; };
    el.innerHTML = `<div class="sh-hd"><button data-d="x">← 戻る</button><b>${esc(o.title || o.kind || o.circle || rn + '行目')}</b></div><div class="sh-bd">${ims.length ? `<div class="dpic" data-d="zoom"><img alt=""><span class="zh">🔍 タップで拡大</span></div>${ims.length > 1 ? `<div class="dthumbs">${ims.map((x, i) => `<img data-p="${esc(x.path)}" data-i="${i}" class="${i ? '' : 'on'}" alt="">`).join('')}</div>` : ''}` : ''}<dl class="fields">${dl.join('') || '<dd>（文字はありません）</dd>'}<dt>行</dt><dd>${rn}行目</dd></dl></div><div class="sh-ft"></div>`;
    document.body.appendChild(el);
    const foot = () => { el.querySelector('.sh-ft').innerHTML = btn(); };
    let url = '';
    const pic = async () => { const im = el.querySelector('.dpic img'); if (!im) return; const p = ims[cur].path; try { const b = await shrink(await blobOf(p), 1400).catch(() => blobOf(p)); if (url) URL.revokeObjectURL(url); url = URL.createObjectURL(b); im.src = url; } catch (e) { /* */ } for (const t of el.querySelectorAll('.dthumbs img')) t.classList.toggle('on', +t.dataset.i === cur); };
    foot(); pic(); for (const t of el.querySelectorAll('.dthumbs img')) want(t);
    el.addEventListener('click', (e) => {
      const t = e.target.closest('[data-d],[data-i]'); if (!t) return;
      if (t.dataset.i != null) { cur = +t.dataset.i; pic(); return; }
      const a = t.dataset.d;
      if (a === 'x') closeOv();
      else if (a === 'zoom') zoomOpen(ims.map((x) => () => blobOf(x.path)), cur);
      else if (a === 'add') { if (!S.manual.includes(rn)) S.manual.push(rn); foot(); afterList(); toast('一覧に入れました'); }
      else if (a === 'rm') { S.manual = S.manual.filter((x) => x !== rn); foot(); afterList(); toast('一覧から外しました'); }
    });
    openOv(() => { if (url) URL.revokeObjectURL(url); el.remove(); });
  }
  function afterList() { badge(); saveWork(); if ($('vMaster').classList.contains('on')) renderGrid(true); }
  function badge() { const n = listRows().length, b = $('lBadge'); b.textContent = n; b.style.display = n ? 'block' : 'none'; }

  /* ---------- 拡大（2本指で拡大縮小・ドラッグで移動・2回タップ） ---------- */
  const Z = { srcs: [], i: 0, url: '', sc: 1, fit: 1, tx: 0, ty: 0, w: 0, h: 0, pts: new Map(), g: null, tap: 0, tapX: 0, tapY: 0, moved: false, tok: 0 };
  const zEl = $('zoom'), zImg = $('zImg');
  function zApply() { zImg.style.transform = `translate(${Z.tx}px,${Z.ty}px) scale(${Z.sc})`; }
  function zFit() { const W = zEl.clientWidth, H = zEl.clientHeight; Z.fit = Math.min(W / Z.w, H / Z.h) || 1; Z.sc = Z.fit; Z.tx = (W - Z.w * Z.sc) / 2; Z.ty = (H - Z.h * Z.sc) / 2; zApply(); }
  function zAt(ns, cx, cy) { ns = Math.min(Z.fit * 12, Math.max(Z.fit * 0.8, ns)); const k = ns / Z.sc; Z.tx = cx - (cx - Z.tx) * k; Z.ty = cy - (cy - Z.ty) * k; Z.sc = ns; zApply(); }
  async function zLoad() {
    const tok = ++Z.tok; zImg.removeAttribute('src');
    $('zP').style.display = $('zN').style.display = Z.srcs.length > 1 ? '' : 'none';
    try { const b = await Z.srcs[Z.i](); if (tok !== Z.tok) return; if (Z.url) URL.revokeObjectURL(Z.url); Z.url = URL.createObjectURL(b); zImg.onload = () => { if (tok !== Z.tok) return; Z.w = zImg.naturalWidth; Z.h = zImg.naturalHeight; zFit(); }; zImg.src = Z.url; } catch (e) { toast('画像を読めませんでした'); }
  }
  function zoomOpen(srcs, i) { Z.srcs = srcs; Z.i = i || 0; zEl.classList.add('on'); zLoad(); openOv(() => { zEl.classList.remove('on'); Z.tok++; if (Z.url) { URL.revokeObjectURL(Z.url); Z.url = ''; } }); }
  $('zX').onclick = (e) => { e.stopPropagation(); closeOv(); };
  $('zP').onclick = (e) => { e.stopPropagation(); Z.i = (Z.i - 1 + Z.srcs.length) % Z.srcs.length; zLoad(); };
  $('zN').onclick = (e) => { e.stopPropagation(); Z.i = (Z.i + 1) % Z.srcs.length; zLoad(); };
  const two = () => { const [a, b] = [...Z.pts.values()]; return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; };
  function zStart() { if (Z.pts.size === 2) { const t = two(); Z.g = { pinch: true, d: t.d, x: t.x, y: t.y, sc: Z.sc, tx: Z.tx, ty: Z.ty }; } else if (Z.pts.size === 1) { const p = [...Z.pts.values()][0]; Z.g = { pinch: false, x: p.x, y: p.y, tx: Z.tx, ty: Z.ty }; } else Z.g = null; }
  zEl.addEventListener('pointerdown', (e) => { if (e.target.closest('button')) return; zEl.setPointerCapture(e.pointerId); Z.pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); if (Z.pts.size === 1) Z.moved = false; zStart(); });
  zEl.addEventListener('pointermove', (e) => {
    if (!Z.pts.has(e.pointerId) || !Z.g) return; Z.pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); const g = Z.g;
    if (g.pinch && Z.pts.size === 2) { const t = two(), ns = Math.min(Z.fit * 12, Math.max(Z.fit * 0.8, g.sc * t.d / g.d)), k = ns / g.sc; Z.sc = ns; Z.tx = t.x - (g.x - g.tx) * k; Z.ty = t.y - (g.y - g.ty) * k; Z.moved = true; zApply(); }
    else if (!g.pinch) { const dx = e.clientX - g.x, dy = e.clientY - g.y; if (Math.abs(dx) + Math.abs(dy) > 6) Z.moved = true; Z.tx = g.tx + dx; Z.ty = g.ty + dy; zApply(); }
  });
  const zEnd = (e) => {
    if (!Z.pts.has(e.pointerId)) return; Z.pts.delete(e.pointerId);
    if (!Z.pts.size && !Z.moved) { const now = Date.now(); if (now - Z.tap < 320 && Math.abs(e.clientX - Z.tapX) < 30 && Math.abs(e.clientY - Z.tapY) < 30) { Z.tap = 0; if (Z.sc > Z.fit * 1.05) zFit(); else zAt(Z.fit * 3, e.clientX, e.clientY); } else { Z.tap = now; Z.tapX = e.clientX; Z.tapY = e.clientY; } }
    zStart();
  };
  zEl.addEventListener('pointerup', zEnd); zEl.addEventListener('pointercancel', zEnd);
  zEl.addEventListener('wheel', (e) => { e.preventDefault(); zAt(Z.sc * (e.deltaY < 0 ? 1.18 : 1 / 1.18), e.clientX, e.clientY); }, { passive: false });
  window.addEventListener('resize', () => { if (zEl.classList.contains('on') && Z.w) zFit(); });

  /* ---------- 写真で探す（探し方はパソコン版 lib/imgbatch.js と同じ考え方。計算は、携帯でも速いように find-worker.js で） ---------- */
  const OK = 0.78, NEAR = 0.55, TIE = 0.03; // 点数は輪郭の一致。同じ商品 0.88〜0.99、別の商品 0.66 以下
  function makePool() {
    const n = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 1)), ws = Array.from({ length: n }, () => {
      const w = new Worker('find-worker.js'), wait = new Map(); let no = 0;
      w.onmessage = (e) => { const p = wait.get(e.data.id); wait.delete(e.data.id); if (p) e.data.error ? p[1](new Error(e.data.error)) : p[0](e.data); };
      w.onerror = (e) => { for (const p of wait.values()) p[1](new Error(e.message || '比べる係を動かせませんでした')); wait.clear(); };
      return { ask: (m) => new Promise((res, rej) => { const id = ++no, tm = setTimeout(() => { if (wait.delete(id)) rej(Object.assign(new Error('比べる係から返事がありません'), { stuck: true })); }, 90000), ok = (f) => (v) => { clearTimeout(tm); f(v); }; wait.set(id, [ok(res), ok(rej)]); w.postMessage({ ...m, id }); }), end: () => { w.terminate(); for (const p of wait.values()) p[1](new Error('中止')); wait.clear(); } };
    });
    return { ws, M: null, by: null, feat: new Map(), ph: null, all: (m) => Promise.all(ws.map((w) => w.ask(m))), end: () => ws.forEach((w) => w.end()) };
  }
  function freePool() { if (IB.pool) IB.pool.end(); IB.pool = null; IB.stop = true; }
  function cands(M) { const by = new Map(); for (const rn of M.dataRows) for (const im of M.images.get(rn) || []) { let e = by.get(im.path); if (!e) { e = { path: im.path, uses: [] }; by.set(im.path, e); } if (!e.uses.some((u) => u.rn === rn)) e.uses.push({ rn, c: im.c }); } return [...by.values()]; }
  /* マスターの画像の「比べる形」（1枚 約27KB）は、画像の中身ごとに携帯へ覚えておく（'feat:エクセルの番号'）。マスターを新しくしても、ほかのエクセルに同じ画像があれば写すので、増えた画像の分だけ作ればよい */
  let FEAT = null;
  const imgKey = (p) => { const z = S.book.zip.map.get(p); return z ? `${z.crc}-${z.usize}` : ''; };
  const candBlob = (p) => { const f = IB.pool && IB.pool.feat.get(p); return f && f.small ? Promise.resolve(f.small) : blobOf(p); };
  function ready(M) {
    if (IB.pool && IB.pool.M === M) return IB.pool.rdy;
    if (IB.pool) IB.pool.end(); const P = IB.pool = makePool(), cs = cands(M), live = () => IB.pool === P; P.M = M; P.by = new Map(cs.map((c) => [c.path, c]));
    P.rdy = (async () => {
      const t0 = performance.now(); const id = PAR.id, fget = async (k) => { let v = null; try { v = await DB.get(k); } catch (e) { /* */ } return v && v.v === 1 ? v.m : null; };
      let F0 = FEAT && FEAT.id === id ? FEAT.m : null, got = false;
      if (!F0) { F0 = await fget('feat:' + id) || new Map(); for (const k of ['feat', ...BK.l.filter((b) => b.id !== id).slice(0, 3).map((b) => 'feat:' + b.id)]) { const need = cs.filter((c) => !F0.has(imgKey(c.path))); if (!need.length) break; const m = await fget(k); if (m) for (const c of need) { const q = imgKey(c.path), v = m.get(q); if (v) { F0.set(q, v); got = true; } } } }
      if (!live()) throw new Error('中止'); FEAT = { id, m: F0 };
      const todo = [], have = P.ws.map(() => []); let k = 0;
      for (const c of cs) { const f = F0.get(imgKey(c.path)); if (f) { P.feat.set(c.path, f); have[k++ % have.length].push({ key: c.path, f: { ...f, small: null } }); } else todo.push(c); }
      await Promise.all(P.ws.map((w, i) => w.ask({ t: 'have', list: have[i] })));
      let i = 0, done = 0; const K = 3;
      await Promise.all(P.ws.map(async (w) => {
        while (i < todo.length && live()) {
          const part = todo.slice(i, i += K), list = [];
          for (const c of part) try { list.push({ key: c.path, blob: await blobOf(c.path) }); } catch (e) { /* 読めない画像は飛ばす */ }
          const r = await w.ask({ t: 'prep', list }); done += part.length; if (!live()) return;
          for (const { key, f } of r.out) if (f) { P.feat.set(key, f); F0.set(imgKey(key), f); }
          status(`写真検索の準備をしています… ${done} / ${todo.length}（新しい画像の分だけ）`, done / todo.length);
        }
      }));
      if (!live()) throw new Error('中止');
      if (todo.length || got) { // 使わなくなった分は、多すぎるときだけ捨てる
        if (F0.size > 4000) { const now = new Set(cs.map((c) => imgKey(c.path))); for (const q of [...F0.keys()]) if (!now.has(q)) F0.delete(q); }
        if (S.kept) await S.kept; if (BK.l.some((b) => b.id === id)) DB.set('feat:' + id, { v: 1, m: F0 }).then(() => DB.del(['feat'])).catch(() => {}); // 'feat' は前の版の分
      }
      P.took = performance.now() - t0; camShow(); if (!IB.run) status(IB.items.length ? '' : '準備ができました。写真を撮るか選んでください');
      return P;
    })();
    P.rdy.catch(() => { if (IB.pool === P) { P.end(); IB.pool = null; } });
    return P.rdy;
  }
  function warm(M) { if (cands(M).length) ready(M).catch(() => {}); }
  const over = (a, b) => { const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y); return w > 0 && h > 0 ? w * h / Math.min(a.w * a.h, b.w * b.h) : 0; };
  const fair = (r) => r.score - 0.25 * (1 - Math.max(r.box.w, r.box.h));
  async function pxOf(src) { const b = await createImageBitmap(src), k = Math.min(1, 640 / Math.max(b.width, b.height)), cv = document.createElement('canvas'); cv.width = Math.max(1, Math.round(b.width * k)); cv.height = Math.max(1, Math.round(b.height * k)); const g = cv.getContext('2d', { willReadFrequently: true }); g.imageSmoothingQuality = 'high'; g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); g.drawImage(b, 0, 0, cv.width, cv.height); b.close(); return g.getImageData(0, 0, cv.width, cv.height); }
  async function lookUp(P, t, it) { // 粗く → 上位16だけ細かく → その上位を、輪郭まで確かめる
    if (P.ph !== it) { if (!it.px) await it.made; const data = it.px || await pxOf(it.blob); it.px = null; await P.all({ t: 'photo', data }); P.ph = it; }
    const a = await P.all({ t }), top = a.flatMap((x, w) => x.top.map((y) => ({ ...y, w }))).sort((x, y) => y.v - x.v).slice(0, 16);
    const l = (await Promise.all(P.ws.map((w, i) => w.ask({ t: 'fine', keys: top.filter((x) => x.w === i).map((x) => x.key) })))).flatMap((x) => x.res).sort((x, y) => fair(y) - fair(x)).slice(0, 10);
    const check = (part) => Promise.all(part.map(async (r, i) => { r.shape = (await P.ws[i % P.ws.length].ask({ t: 'check', cand: await candBlob(r.key), box: r.box, rev: t === 'rev' })).shape; }));
    const n = t === 'rev' ? 10 : 6; await check(l.slice(0, n)); if (!l.some((r) => r.shape >= OK)) await check(l.slice(n)); // はっきり見つかれば、残りは確かめない
    const k = l.filter((r) => r.shape != null && P.by.get(r.key)); for (const r of k) r.score = r.shape; return k.sort((x, y) => y.score - x.score);
  }
  function accept(P, it, list, rev) {
    const cs = [], seen = new Set(), mk = (u, r, main) => ({ rn: u.rn, path: r.key, score: r.score, main, on: false });
    const put = (a) => a.filter((x) => !seen.has(x.rn) && seen.add(x.rn) && cs.push(x));
    const uses = (r, main) => P.by.get(r.key).uses.map((u) => mk(u, r, main));
    const good = list.filter((r) => r.score >= OK), take = [];
    for (const r of good) { const g = take.find((t) => !rev || over(t[0].box, r.box) > 0.3); if (!g) take.push([r]); else if (g[0].score - r.score <= TIE) g.push(r); }
    if (rev) for (const g of take) { const ar = (r) => r.box.w * r.box.h, m = g.reduce((p, r) => (ar(r) > ar(p) * 1.5 ? r : p)); if (m !== g[0]) { g.splice(g.indexOf(m), 1); g.unshift(m); } } // 同じくらい似ているなら、写真の中で大きく写っている絵を先に（お品書き全体と、その一部の切り抜きが、両方マスターにあるとき）
    const used = new Set(); for (const g of take) { let first = true; for (const r of g) { used.add(r.key); for (const x of put(uses(r, true))) { x.on = first; x.tie = !first; first = false; } } }
    for (const r of list.filter((x) => !used.has(x.key)).slice(0, 3)) put(uses(r, false));
    it.cands = cs; it.multi = take.length; it.state = take.length ? 'ok' : 'none'; it.open = !take.length && !!list[0] && list[0].score >= NEAR;
    const on = new Set([...S.manual, ...IB.items.filter((x) => x !== it).flatMap((x) => x.cands.filter((c) => c.on).map((c) => c.rn))]);
    for (const c of cs) if (c.on && on.has(c.rn)) { c.on = false; c.dup = true; } // ほかの写真で、もう見つかっている商品
  }
  function status(t, p) { $('fSt').textContent = t; $('fProg').style.visibility = p == null ? 'hidden' : 'visible'; $('fProg').firstChild.style.width = Math.round((p || 0) * 100) + '%'; }
  async function addPhotos(files) {
    const im = [...files].filter((f) => /^image\//.test(f.type) || /\.(jpe?g|png|heic|webp)$/i.test(f.name)); if (!im.length) return;
    show('vFind'); if (!IB.run) status('写真を読み込んでいます…');
    for (const f of im) { // 1枚読めたら、残りを待たずに探し始める
      try { const b = await createImageBitmap(f); addShot(b, b.width, b.height, null, f.name || '写真'); b.close(); }
      catch (e) { const it = { no: ++IB.no, name: f.name || '写真', blob: f, url: URL.createObjectURL(f), state: 'wait', cands: [], open: false }; IB.items.unshift(it); renderItems(); if (!IB.run) go(); saveWork(); } // 縮められない画像は、そのまま
    }
  }
  function drawTo(src, c, max) { // c: 使う範囲
    const k = Math.min(1, max / Math.max(c.w, c.h)), cv = document.createElement('canvas'); cv.width = Math.max(1, Math.round(c.w * k)); cv.height = Math.max(1, Math.round(c.h * k)); const g = cv.getContext('2d', max < 1000 ? { willReadFrequently: true } : undefined);
    g.imageSmoothingQuality = 'high'; g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); g.drawImage(src, c.x, c.y, c.w, c.h, 0, 0, cv.width, cv.height); return cv;
  }
  /* 1枚を一覧に足して、すぐ探し始める。保存用の写真（1600px の JPEG）は、探している裏で作る（前は、作り終わるまで待っていた） */
  function addShot(src, w, h, crop, name) {
    const big = drawTo(src, crop || { x: 0, y: 0, w, h }, 1600), sm = drawTo(big, { x: 0, y: 0, w: big.width, h: big.height }, 640);
    const it = { no: ++IB.no, name, blob: null, url: '', state: 'wait', cands: [], open: false, t0: performance.now(), px: sm.getContext('2d').getImageData(0, 0, sm.width, sm.height) };
    it.made = new Promise((res) => big.toBlob((b) => { it.blob = b; it.url = URL.createObjectURL(b); res(); const im = document.querySelector(`.item[data-no="${it.no}"] .ih img`); if (im) im.src = it.url; if (IB.items.includes(it)) saveWork(); }, 'image/jpeg', 0.85));
    IB.items.unshift(it); renderItems(); if (!IB.run) go(); return it;
  }

  /* ---------- アプリの中のカメラ（2026-12-15）: カメラアプリの起動と、大きな写真の受け渡しが要らないので速い。続けて何枚でも撮れる ---------- */
  const CAM = { st: null, on: false, last: null, n: 0, want: 0 };
  async function camStart() {
    const my = ++CAM.want; $('camEr').style.display = 'none';
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('なし');
      const st = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } } });
      if (!CAM.on || my !== CAM.want) { st.getTracks().forEach((x) => x.stop()); return; }
      CAM.st = st; $('camV').srcObject = st; await $('camV').play().catch(() => {}); $('camShot').disabled = false;
    } catch (e) { if (my !== CAM.want) return; $('camErT').textContent = e && e.name === 'NotAllowedError' ? 'カメラの使用が許可されていません。携帯の設定で、このページのカメラを許可するか、下のボタンで撮ってください' : 'この画面ではカメラを使えませんでした。下のボタンで撮ってください'; $('camEr').style.display = 'flex'; }
  }
  function camStop() { CAM.want++; if (CAM.st) CAM.st.getTracks().forEach((x) => x.stop()); CAM.st = null; $('camV').srcObject = null; $('camShot').disabled = true; }
  function camOpen() {
    if (CAM.on || !S.M) return; if (!cands(S.M).length) { toast('このシートには画像がないので、写真では探せません'); return; } CAM.on = true; CAM.last = null; CAM.n = 0; camShow(); $('cam').classList.add('on'); camStart();
    openOv(() => { CAM.on = false; camStop(); $('cam').classList.remove('on'); $('camRes').innerHTML = ''; renderItems(); });
  }
  function camShot() {
    const v = $('camV'); if (!CAM.st || !v.videoWidth) return; const W = v.videoWidth, H = v.videoHeight, k = Math.max(v.clientWidth / W, v.clientHeight / H), w = Math.min(W, v.clientWidth / k), h = Math.min(H, v.clientHeight / k); // 画面に見えている範囲だけ
    const fl = $('camFl'); fl.classList.remove('on'); void fl.offsetWidth; fl.classList.add('on');
    CAM.n++; CAM.last = addShot(v, W, H, { x: (W - w) / 2, y: (H - h) / 2, w, h }, `撮影${IB.no + 1}`); camShow();
  }
  function camShow() { // 最後に撮った写真の結果を、カメラの下に出す
    if (!CAM.on) return; const it = CAM.last, n = $('camRes'); $('camN').textContent = CAM.n ? `${CAM.n}枚 撮影` : '';
    if (!it) { n.innerHTML = '<div class="w">撮ると、ここに商品が出ます。続けて何枚でも撮れます</div>'; return; }
    if (it.state === 'wait' || it.state === 'run') { n.innerHTML = `<div class="w">${IB.pool && IB.pool.took ? '探しています…' : '写真検索の準備をしています。終わったら探します…'}</div>`; return; }
    const main = it.cands.filter((c) => c.main); n.innerHTML = main.length ? main.map(candHtml).join('') : '<div class="ng">見つかりませんでした。近づけて、もう一度撮ってみてください</div>' + it.cands.slice(0, 3).map(candHtml).join(''); lazy(n);
  }
  $('camOpen').onclick = camOpen; $('camShot').onclick = camShot; $('camX').onclick = $('camDone').onclick = () => closeOv(); $('camV').onplaying = () => { $('camShot').disabled = false; };
  $('camRes').addEventListener('click', (e) => { const b = e.target.closest('[data-a]'), cn = b && b.closest('.cand'), it = CAM.last; if (!cn || !it) return; const rn = +cn.dataset.rn; if (b.dataset.a === 'on') { const c = it.cands.find((x) => x.rn === rn); if (!c) return; c.on = !c.on; if (c.on) c.dup = false; camShow(); badge(); saveWork(); } else openDetail(rn); });
  document.addEventListener('visibilitychange', () => { if (!CAM.on) return; if (document.hidden) camStop(); else camStart(); }); // ほかのアプリに切り替えたら、カメラを止める
  $('camIn').onchange = (e) => { const f = [...e.target.files]; e.target.value = ''; if (CAM.on) closeOv(); addPhotos(f); };
  $('picIn').onchange = (e) => { const f = [...e.target.files]; e.target.value = ''; addPhotos(f); };
  async function go() {
    const M = S.M; if (!M) return; IB.run = true; IB.stop = false; renderSum(); let cnt = 0, sum = 0; const halt = new Promise((_, j) => { IB.halt = () => j(new Error('中止しました')); }); halt.catch(() => {});
    try {
      if (!cands(M).length) throw new Error('このシートには画像がありません。下の「文字で探す」で選んでください');
      let P, again = 0; const start = async () => { try { P = await Promise.race([ready(M), halt]); } catch (e) { if (!e.stuck || again++ > 2) throw e; freePool(); IB.stop = false; P = await ready(M); } };
      await start();
      for (let it; !IB.stop && IB.pool === P && (it = [...IB.items].reverse().find((x) => x.state === 'wait'));) { // 撮った順に
        const left = IB.items.filter((x) => x.state === 'wait').length;
        status(`写真を探しています…（あと ${left}枚）`, 1 - left / IB.items.length); it.state = 'run'; itemRow(it); const t0 = performance.now();
        try {
          const a = await lookUp(P, 'fwd', it); accept(P, it, a, false);
          if (it.state === 'none') { const b = await lookUp(P, 'rev', it); if (b.length && (b[0].score >= OK || !a.length || b[0].score > a[0].score)) accept(P, it, b, true); } // 背景が広い写真・何点も写った写真
        } catch (e) { if (IB.stop || IB.pool !== P) { it.state = 'wait'; break; } if (e.stuck && again++ < 3) { it.state = 'wait'; freePool(); IB.stop = false; await start(); continue; } it.state = 'bad'; console.warn(e); }
        cnt++; sum += performance.now() - t0;
        if (it.state === 'none' && !it.mt) it.mt = { q: '' };
        if (it.t0) { IB.wait = performance.now() - it.t0; it.t0 = 0; } if (it === CAM.last) camShow();
        itemRow(it); renderSum(); badge(); saveWork(); await tick();
      }
    } catch (e) { IB.run = false; status(e.message || String(e)); renderSum(); return; }
    IB.run = false; const w = IB.items.filter((x) => x.state === 'wait').length;
    status(w ? `中止しました（まだ探していない写真 ${w}枚）` : IB.items.length ? `探し終わりました（1枚 ${sec(cnt ? sum / cnt : 0)}）。違う商品は ✓ を外してください` : ''); renderSum();
  }
  const ST = { wait: 'まだ探していません', run: '探しています…', none: '見つかりませんでした', bad: 'この写真は読めませんでした', ok: '' };
  function candHtml(c) {
    const o = itemOf(c.rn), pr = priceOf(c.rn), main = o.title || o.kind || o.circle || '（名前なし）', sub = [o.circle, o.author].filter((x) => x && x !== main).join('／');
    return `<div class="cand${c.on ? ' on' : ''}" data-rn="${c.rn}">${c.path ? `<img data-p="${esc(c.path)}" alt="" data-a="detail">` : '<span class="nimg" data-a="detail">画像なし</span>'}<div class="m" data-a="detail"><b>${esc(main)}</b>${sub ? `<div class="sb">${esc(sub)}</div>` : ''}<div class="sb">${esc(o.kind && o.kind !== main ? o.kind + '　' : '')}${pr.sell ? '売 ' + esc(pr.sell) + '　' : ''}${pr.buy ? '買 ' + esc(pr.buy) : ''}</div>${c.score != null ? `<div class="sc${c.score < OK ? ' low' : ''}">似ている度 ${Math.max(0, Math.round(c.score * 100))}%</div>` : '<div class="sc">文字で探して選んだ商品</div>'}${c.dup ? '<div class="warn">ほかの写真で見つかった商品と同じ</div>' : c.tie ? '<div class="warn">こちらも同じくらい似ています</div>' : ''}</div><button class="tg" data-a="on">${c.on ? '✓ 一覧' : '＋ 一覧'}</button></div>`;
  }
  function mtHtml(it) {
    const q = it.mt.q, w = norm(q).trim(); let list = '';
    if (w) { const r = find(q), on = new Set(it.cands.map((c) => c.rn)); list = r.length ? `<div class="hint">${r.length}件${r.length > 30 ? '（30件まで表示。言葉を足すと絞れます）' : ''}。合う商品の「＋ 一覧」を押してください</div>` + r.slice(0, 30).map((rn) => candHtml({ rn, path: imgOf(rn), score: null, on: on.has(rn) && it.cands.find((c) => c.rn === rn).on, mt: true }).replace('data-a="on"', 'data-a="mtpick"')).join('') : '<div class="hint">見つかりませんでした。言葉を減らすか、変えてみてください</div>'; }
    else list = '<div class="hint">商品名・サークル名・作家名など。空白で区切ると、全部を含む商品に絞れます</div>';
    return `<div class="mt"><input type="search" data-mtq value="${esc(q)}" placeholder="マスターを文字で探す" autocomplete="off" enterkeyhint="search"><div class="mtl">${list}</div></div>`;
  }
  function itemInner(it) {
    const main = it.cands.filter((c) => c.main), rest = it.cands.filter((c) => !c.main), list = it.open ? it.cands : main;
    const msg = !main.length ? (it.state === 'none' && it.open ? 'ぴったりの商品は見つかりませんでした。似ている商品があれば「＋ 一覧」を押してください' : ST[it.state]) : it.multi > 1 ? `この写真から ${it.multi}点 見つかりました` : '見つかりました';
    const cls = it.state === 'ok' ? 'ok' : it.state === 'none' || it.state === 'bad' ? 'none' : '';
    return `<div class="ih"><img${it.url ? ` src="${it.url}"` : ''} alt="" data-a="zoom"><div class="m"><div class="s ${cls}">${esc(msg)}</div><div class="acts">${rest.length ? `<button data-a="more">${it.open ? 'ほかの候補を隠す' : main.length ? 'ほかの候補' : '近かった商品'}</button>` : ''}${it.state !== 'wait' && it.state !== 'run' ? `<button data-a="mt">${it.mt ? '文字の検索を閉じる' : '文字で探す'}</button>` : ''}<button data-a="del">× 外す</button></div></div></div>${it.mt ? mtHtml(it) : ''}${list.map(candHtml).join('')}`;
  }
  function itemRow(it) { const n = document.querySelector(`.item[data-no="${it.no}"]`); if (!n) return; n.innerHTML = itemInner(it); lazy(n); }
  function renderSum() {
    const n = (s) => IB.items.filter((x) => x.state === s).length, w = n('wait');
    $('fSum').innerHTML = IB.items.length ? `写真 ${IB.items.length}枚：見つかった <b>${n('ok')}枚</b>・見つからない ${n('none') + n('bad')}枚${w && !IB.run ? `　<button data-a="go" style="padding:5px 10px;font-size:12px">続きを探す（${w}枚）</button>` : ''}${IB.run ? '　<button data-a="stop" style="padding:5px 10px;font-size:12px">中止</button>' : ''}${!IB.run ? '　<button data-a="clear" style="padding:5px 10px;font-size:12px">写真を全部外す</button>' : ''}` : '<div class="empty" style="padding:24px 10px">写真を撮るか選ぶと、写っている商品をマスターの画像から探します。<br>お品書きの一部分に写っていても見つかります。</div>';
  }
  function renderItems() {
    if (!S.M) return; renderSum();
    $('items').innerHTML = IB.items.map((it) => `<div class="item" data-no="${it.no}">${itemInner(it)}</div>`).join(''); lazy($('items'));
  }
  $('vFind').addEventListener('click', (e) => {
    const b = e.target.closest('[data-a]'); if (!b) return; const a = b.dataset.a, box = b.closest('.item'), it = box && IB.items.find((x) => x.no === +box.dataset.no), cn = b.closest('.cand'), rn = cn ? +cn.dataset.rn : 0;
    if (a === 'go') { if (!IB.run) go(); return; } if (a === 'stop') { IB.stop = true; status('中止しています…'); if (IB.halt) IB.halt(); return; }
    if (a === 'clear') { if (confirm('撮った写真と、見つけた商品を全部外しますか？（手で一覧に入れた商品は残ります）')) { clearItems(); renderItems(); badge(); saveWork(); status(''); } return; }
    if (!it) return;
    if (a === 'zoom') { zoomOpen([() => Promise.resolve(it.blob)], 0); return; }
    if (a === 'detail') { if (rn) openDetail(rn); return; }
    if (a === 'more') { it.open = !it.open; itemRow(it); return; }
    if (a === 'mt') { it.mt = it.mt ? null : { q: '' }; itemRow(it); const n = box.querySelector('[data-mtq]'); if (n) n.focus(); return; }
    if (a === 'del') { URL.revokeObjectURL(it.url); IB.items.splice(IB.items.indexOf(it), 1); box.remove(); renderSum(); badge(); saveWork(); return; }
    if (a === 'on') { const c = it.cands.find((x) => x.rn === rn); if (!c) return; c.on = !c.on; if (c.on) c.dup = false; itemRow(it); badge(); saveWork(); return; }
    if (a === 'mtpick') { // 文字で探して選んだ商品を一覧に（画像で見つけた商品は違っていた、とみなす。何点も写った写真では残す）
      let c = it.cands.find((x) => x.rn === rn);
      if (c && c.on) { c.on = false; itemRow(it); badge(); saveWork(); return; }
      if (!(it.multi > 1)) for (const o of it.cands) o.on = false;
      if (!c) { c = { rn, path: imgOf(rn), score: null, main: true, on: true, hand: true }; it.cands.unshift(c); } else { c.on = true; c.main = true; c.dup = false; }
      it.state = 'ok'; it.multi = it.multi || 1; it.open = false; it.mt = null; itemRow(it); renderSum(); badge(); saveWork(); toast('一覧に入れました');
    }
  });
  $('vFind').addEventListener('input', (e) => { if (e.target.dataset.mtq == null) return; const box = e.target.closest('.item'), it = IB.items.find((x) => x.no === +box.dataset.no); it.mt.q = e.target.value; clearTimeout(it.mt.t); it.mt.t = setTimeout(() => { const n = box.querySelector('.mtl'); if (!n || !it.mt) return; const tmp = document.createElement('div'); tmp.innerHTML = mtHtml(it); n.innerHTML = tmp.querySelector('.mtl').innerHTML; lazy(n); }, 200); });
  $('vFind').addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.dataset.mtq != null) e.target.blur(); });
  function clearItems() { for (const it of IB.items) URL.revokeObjectURL(it.url); IB.items = []; IB.stop = true; CAM.last = null; }

  /* ---------- 一覧・エクセル ---------- */
  const isMiss = (it) => (it.state === 'none' || it.state === 'bad') && !it.cands.some((c) => c.on);
  function listRows() {
    if (!S.M) return [];
    const r = S.manual.filter((rn) => S.M.rows.has(rn) || S.M.images.has(rn)).map((rn) => ({ rn, src: 'manual' }));
    for (const it of [...IB.items].reverse()) for (const c of it.cands) if (c.on) r.push({ rn: c.rn, src: 'photo', it });
    if (PREF.miss) for (const it of [...IB.items].reverse()) if (isMiss(it)) r.push({ rn: 0, src: 'miss', it });
    return r;
  }
  const COLS = () => { const F = S.F, c = []; if (F.day) c.push(['day', 'Day', 9]); if (F.space) c.push(['space', 'スペース', 20]); c.push(['circle', 'サークル', 24], ['author', '作家名', 20], ['title', '商品名', 46], ['kind', '商品種類', 18], ['sell', '売値', 11, true], ['buy', '買値', 11, true]); if (F.venue) c.push(['venue', '会場価格', 11, true]); c.push(['memo', 'メモ', 40]); return c; };
  function valsOf(o) {
    if (!o.rn) return { memo: `${o.it.state === 'bad' ? '読めない写真' : '見つかりませんでした'}（${o.it.name}）` };
    return { ...itemOf(o.rn), ...priceOf(o.rn), memo: memoOf(o.rn), day: S.F.day ? txt(o.rn, S.F.day) : '', space: S.F.space ? txt(o.rn, S.F.space) : '', venue: S.F.venue ? show1(o.rn, S.F.venue) : '' };
  }
  function renderList() {
    if (!S.M) return; const rows = listRows(), ks = [...S.F.shops.keys()], now = shopNow().name;
    $('lOpts').innerHTML = `${ks.length > 1 ? `<label>売値・買値の店<select data-o="shop">${ks.map((k) => `<option value="${esc(k)}"${k === now ? ' selected' : ''}>${esc(k || '（店の名前なし）')}</option>`).join('')}</select></label>` : ''}
      <label><input type="checkbox" data-o="img"${PREF.img ? ' checked' : ''}> エクセルに画像も入れる</label>
      ${PREF.img ? `<label style="padding-left:28px">入れる画像<select data-o="src"><option value="master">マスターの画像</option><option value="mine"${PREF.src === 'mine' ? ' selected' : ''}>撮った写真</option></select></label>` : ''}
      <label><input type="checkbox" data-o="miss"${PREF.miss ? ' checked' : ''}> 見つからなかった写真も、いちばん下に出す</label>`;
    if (!rows.length) { $('lRows').innerHTML = '<div class="empty">一覧は空です。<br>「写真で探す」で見つけた商品や、<br>「マスター」で「＋ 一覧に入れる」を押した商品が、ここに並びます。</div>'; return; }
    $('lRows').innerHTML = rows.map((o, i) => { const v = valsOf(o), p = o.rn ? imgOf(o.rn) : '', main = v.title || v.kind || v.circle || '（名前なし）';
      return `<div class="lrow${o.rn ? '' : ' red'}" data-i="${i}">${o.rn ? (p ? `<img data-p="${esc(p)}" alt="" data-a="detail">` : '<span class="nimg">画像なし</span>') : `<img src="${o.it.url}" alt="" data-a="zoom">`}<div class="m"${o.rn ? ' data-a="detail"' : ''}><b>${esc(o.rn ? main : v.memo)}</b>${o.rn ? `<div class="sb">${esc([v.circle, v.author].filter((x) => x && x !== main).join('／'))}</div><div class="sb">${esc(v.kind && v.kind !== main ? v.kind + '　' : '')}${v.sell ? '売 ' + esc(v.sell) + '　' : ''}${v.buy ? '買 ' + esc(v.buy) : ''}</div>` : ''}<div class="src">${o.src === 'manual' ? 'マスターから選んだ商品' : o.src === 'photo' ? '写真で見つけた商品' : '見つからなかった写真'}</div></div>${o.src === 'miss' ? '' : '<button data-a="rm">×</button>'}</div>`; }).join('')
      + `<div class="lfoot"><button class="pri" data-a="xlsx">📄 エクセルを作る（${rows.length}件）</button></div>`;
    lazy($('lRows'));
  }
  $('lOpts').addEventListener('change', (e) => { const k = e.target.dataset.o; if (!k) return; if (k === 'shop') PREF.shop = e.target.value; else if (k === 'src') PREF.src = e.target.value; else PREF[k] = e.target.checked; savePref(); shopOptions(); renderList(); badge(); });
  $('lRows').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-a]'); if (!b) return; const a = b.dataset.a, row = b.closest('.lrow'), o = row && listRows()[+row.dataset.i];
    if (a === 'xlsx') { makeXlsx(); return; }
    if (!o) return;
    if (a === 'detail') openDetail(o.rn);
    else if (a === 'zoom') zoomOpen([() => Promise.resolve(o.it.blob)], 0);
    else if (a === 'rm') { if (o.src === 'manual') S.manual = S.manual.filter((x) => x !== o.rn); else { const c = o.it.cands.find((x) => x.rn === o.rn && x.on); if (c) c.on = false; } renderList(); badge(); saveWork(); }
  });
  let OUT = null;
  async function makeXlsx() {
    const rows = listRows(); if (!rows.length) { toast('一覧が空です'); return; }
    busy(true, 'エクセルを作っています…');
    try {
      const out = [];
      for (const o of rows) {
        let img = null;
        if (o.it && o.it.made) await o.it.made; if (PREF.img) { const mine = o.it ? o.it.blob : null, p = o.rn ? imgOf(o.rn) : ''; if (!o.rn || (PREF.src === 'mine' && mine)) img = mine; else if (p) { try { img = await blobOf(p); } catch (e) { img = mine; } } else img = mine; }
        out.push({ v: valsOf(o), img, red: !o.rn });
      }
      const blob = await XlsxOut.buildXlsx(COLS(), out, PREF.img, (i, n) => busy(true, `エクセルを作っています… ${i + 1} / ${n}件`));
      const d = new Date(), p2 = (n) => String(n).padStart(2, '0'), name = `商品一覧_${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}_${p2(d.getHours())}${p2(d.getMinutes())}.xlsx`;
      OUT = new File([blob], name, { type: XlsxOut.XLSX_MIME }); busy(false); savedSheet(rows.length);
    } catch (e) { busy(false); alert('エクセルを作れませんでした:\n' + (e.message || e)); }
  }
  function savedSheet(n) { // 作ったエクセルを、共有か保存（共有は、押したその時でないと動かないので、ボタンをもう1回押してもらう）
    const el = document.createElement('div'); el.className = 'sheet';
    const canShare = !!(navigator.canShare && navigator.canShare({ files: [OUT] }));
    el.innerHTML = `<div class="sh-hd"><button data-s="x">← 戻る</button><b>エクセルができました</b></div><div class="sh-bd" style="padding:24px 18px;line-height:1.8"><div style="font-size:40px;text-align:center">📄</div><p style="text-align:center;word-break:break-all"><b>${esc(OUT.name)}</b><br>${n}件・${OUT.size < 1048576 ? Math.max(1, Math.round(OUT.size / 1024)) + ' KB' : (OUT.size / 1048576).toFixed(1) + ' MB'}</p>${canShare ? '<button class="big pri" data-s="share" style="width:100%;padding:15px;margin:8px 0">共有する（LINE・Google ドライブ・メール・ファイルに保存 など）</button>' : ''}<button data-s="dl" style="width:100%;padding:15px;margin:8px 0${canShare ? '' : ';background:var(--ac);color:#0B1F1C;font-weight:700'}">ダウンロードして保存</button><p style="font-size:12px;color:var(--ink2)">iPhone は「共有」→「"ファイル"に保存」で、携帯の中に保存できます。</p></div>`;
    document.body.appendChild(el); let url = '';
    el.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-s]'); if (!b) return; const a = b.dataset.s;
      if (a === 'x') closeOv();
      else if (a === 'share') { try { await navigator.share({ files: [OUT], title: OUT.name }); } catch (err) { if (err && err.name !== 'AbortError') toast('共有できませんでした: ' + (err.message || err)); } }
      else if (a === 'dl') { if (!url) url = URL.createObjectURL(OUT); const l = document.createElement('a'); l.href = url; l.download = OUT.name; document.body.appendChild(l); l.click(); l.remove(); }
    });
    openOv(() => { el.remove(); if (url) setTimeout(() => URL.revokeObjectURL(url), 60000); });
  }

  /* ---------- 続きを覚えておく（携帯がページを閉じても、写真と一覧が残る） ---------- */
  const workKey = () => `work:${S.name}|${S.size}|${S.book.sheets[S.sheet].name}`;
  let wT = 0, wF = null, SAVED = new Set();
  const flushWork = async () => { if (wF) await wF(); };
  document.addEventListener('visibilitychange', () => { if (document.hidden) flushWork(); });
  // SAVED: 携帯に覚えた写真の番号
  function saveWork() {
    if (!S.M) return; clearTimeout(wT); const key = workKey(), items = IB.items.filter((x) => x.blob), manual = [...S.manual], no = IB.no; // いまの中身を控える（書く前にシートやファイルを替えても、消えないように）
    wF = async () => {
      wF = null; clearTimeout(wT);
      try {
        for (const it of items) if (it.saved !== key) { await DB.set(`photo:${key}:${it.no}`, it.blob); it.saved = key; }
        await DB.set(key, { manual, no, items: items.map((it) => ({ no: it.no, name: it.name, state: it.state === 'run' ? 'wait' : it.state, multi: it.multi, open: it.open, cands: it.cands.map(({ rn, path, score, main, on, tie, dup, hand }) => ({ rn, path, score, main, on, tie, dup, hand })) })) });
        const now = new Set(items.map((it) => it.no)), old = [...SAVED].filter((n) => !now.has(n)); if (SAVED.key === key) { if (old.length) await DB.del(old.map((n) => `photo:${key}:${n}`)); SAVED = Object.assign(now, { key }); }
      } catch (e) { /* 空きが無いときは、覚えない */ }
    }; wT = setTimeout(wF, 500);
  }
  async function restoreWork() {
    let w = null; try { w = await DB.get(workKey()); } catch (e) { /* */ }
    clearItems(); IB.stop = false;
    if (w) { S.manual = w.manual || []; IB.no = w.no || 0; const key = workKey(); IB.items = []; for (const x of w.items || []) { let b = x.blob; const saved = b ? '' : key; if (!b) try { b = await DB.get(`photo:${key}:${x.no}`); } catch (e) { /* */ } if (b) IB.items.push({ ...x, blob: b, saved, url: URL.createObjectURL(b) }); } }
    SAVED = Object.assign(new Set(IB.items.map((x) => x.no)), { key: workKey() });
    badge(); renderGrid();
    const wait = IB.items.filter((x) => x.state === 'wait').length;
    status(IB.items.length ? `前回の続きです（写真 ${IB.items.length}枚${wait ? `。まだ探していない写真 ${wait}枚` : ''}）` : '');
  }

  /* ---------- オフラインでも開けるように ---------- */
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) navigator.serviceWorker.register('sw.js').catch(() => {});
  window.c109m = { S, IB, BK, openFile, pickFile, listRows, addPhotos, get out() { return OUT; } }; // 確かめ用
})();
