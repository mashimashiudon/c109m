'use strict';
/* 携帯版の写真検索の、裏で動く部分（2026-12-15。パソコン版の lib/imgbatch-worker.js を、携帯でも速いように作り直したもの）
   考え方は同じ（写真の絵柄が、マスターの画像の全体・一部分にあるか。rev はその逆）で、最後の確かめ（輪郭の形。ImgMatch.shape）も同じ物を使う。
   速くした所:
     ・写真は、画面側で1回だけ長い辺 640px に縮めてから受け取り、半分ずつ縮めた物を作っておく（前は大きさを変えるたびに元の写真から縮め直していた）
     ・全部の位置を調べるのは 32px だけ。64px・96px は、その近くだけを調べる
     ・マスターの画像は 96px の色だけを覚える（1枚 約27KB）。画面側が携帯に保存しておき、次からは作り直さない */
importScripts('imgmatch.js');
const M = self.ImgMatch, CANDS = new Map(), TOP = 16, MID = 32, RM = 0.04;
let PH = null, LAST = new Map();

// 並び a（w×h）の四角 r を tw×th に縮める（マスの平均）
function shrink(a, w, h, r, tw, th) {
  const o = new Float32Array(tw * th), sx = r.w / tw, sy = r.h / th, X0 = new Int32Array(tw), X1 = new Int32Array(tw), FA = new Float32Array(tw), FB = new Float32Array(tw);
  for (let i = 0; i < tw; i++) { const p = r.x + i * sx, q = Math.min(w, p + sx); X0[i] = Math.min(w - 1, Math.floor(p)); X1[i] = Math.max(X0[i], Math.min(w - 1, Math.ceil(q) - 1)); FA[i] = X0[i] + 1 - p; FB[i] = q - X1[i]; if (X0[i] === X1[i]) FA[i] = 1; }
  for (let j = 0; j < th; j++) {
    const p = r.y + j * sy, q = Math.min(h, p + sy), y0 = Math.min(h - 1, Math.floor(p)), y1 = Math.max(y0, Math.min(h - 1, Math.ceil(q) - 1));
    for (let i = 0; i < tw; i++) {
      let s = 0, n = 0; const x0 = X0[i], x1 = X1[i], fa = FA[i], fb = FB[i];
      for (let y = y0; y <= y1; y++) { const wy = y0 === y1 ? 1 : y === y0 ? y0 + 1 - p : y === y1 ? q - y1 : 1, b = y * w; let t = a[b + x0] * fa, m = fa; for (let x = x0 + 1; x < x1; x++) { t += a[b + x]; m++; } if (x1 > x0) { t += a[b + x1] * fb; m += fb; } s += t * wy; n += m * wy; }
      o[j * tw + i] = s / n;
    }
  }
  return o;
}
const fit = (W, H, max) => { const k = max / Math.max(W, H); return { w: Math.max(4, Math.round(W * k)), h: Math.max(4, Math.round(H * k)) }; };
const lumOf = (r, g, b) => { const y = new Float32Array(r.length); for (let i = 0; i < y.length; i++) y[i] = 0.299 * r[i] + 0.587 * g[i] + 0.114 * b[i]; return y; };
const whole = (l) => ({ x: 0, y: 0, w: l.w, h: l.h });
const gray = (l, W, H, max) => { const s = fit(W, H, max), y = shrink(l.y, l.w, l.h, whole(l), s.w, s.h); return { w: s.w, h: s.h, y, ii: M.integral(y, s.w, s.h) }; };
const withII = (l) => { for (const c of ['r', 'g', 'b']) l['i' + c] = M.integral(l[c], l.w, l.h); return l; };

/* 比べる絵 1枚。lv: 大きい順の色の並び、i32・i64: 白黒、i96: 色つき。tpl は「型」（端を外した絵柄を w×h に縮めたもの） */
function pic(W, H, lv, m) {
  const p = { W, H, lv, aspect: W / H, cache: new Map(), get i32() { return (this._a = this._a || gray(lv[lv.length - 1].w >= 32 || lv[lv.length - 1].h >= 32 ? lv[lv.length - 1] : lv[0], W, H, 32)); }, get i64() { return (this._b = this._b || gray(lv.find((l, i) => !lv[i + 1] || Math.max(lv[i + 1].w, lv[i + 1].h) < 64), W, H, 64)); },
    get i96() { if (!this._c) { const s = fit(W, H, 96), l = lv.find((x, i) => !lv[i + 1] || Math.max(lv[i + 1].w, lv[i + 1].h) < 96), o = { w: s.w, h: s.h }; for (const c of ['r', 'g', 'b']) o[c] = l.w === s.w && l.h === s.h ? l[c] : shrink(l[c], l.w, l.h, whole(l), s.w, s.h); this._c = withII(o); } return this._c; } };
  p.tpl = (w, h, color) => {
    const k = (color ? 1e6 : 0) + w * 1000 + h; let t = p.cache.get(k); if (t) return t;
    const f = 1 - 2 * m; let l = lv[0]; for (const x of lv) if (x.w * f >= w && x.h * f >= h) l = x;
    const r = { x: l.w * m, y: l.h * m, w: l.w * f, h: l.h * f }, z = (a) => M.zeroMean(shrink(a, l.w, l.h, r, w, h));
    t = color ? { w, h, r: z(l.r), g: z(l.g), b: z(l.b) } : { zy: z(l.y) };
    if (p.cache.size > 400) p.cache.clear(); p.cache.set(k, t); return t;
  };
  return p;
}
function photo(d) { // 640px の写真 → 半分ずつ縮めた並び
  const n = d.width * d.height, r = new Float32Array(n), g = new Float32Array(n), b = new Float32Array(n); for (let i = 0, j = 0; i < n; i++, j += 4) { r[i] = d.data[j]; g[i] = d.data[j + 1]; b[i] = d.data[j + 2]; }
  const lv = [{ w: d.width, h: d.height, r, g, b, y: lumOf(r, g, b) }];
  for (let l = lv[0]; Math.max(l.w, l.h) >= 80; lv.push(l)) { const w = Math.max(4, l.w >> 1), h = Math.max(4, l.h >> 1), q = whole(l), o = { w, h }; for (const c of ['r', 'g', 'b', 'y']) o[c] = shrink(l[c], l.w, l.h, q, w, h); l = o; }
  const p = pic(d.width, d.height, lv, M.MARGIN); p.cv = new OffscreenCanvas(d.width, d.height); p.cv.getContext('2d', { willReadFrequently: true }).putImageData(d, 0, 0); return p;
}
function cand(f) { const l = { w: f.w, h: f.h, r: f.r, g: f.g, b: f.b, y: lumOf(f.r, f.g, f.b) }; return pic(f.W, f.H, [l], RM); }

// 小さい窓ほど偶然に合いやすいので、その分だけ点数を引く（パソコン版と同じ）
const fair = (h, I) => h.v - 0.25 * (1 - Math.max(h.h / I.h, h.w / I.w));
const box = (t, W, x, y, w, h) => t[(y + h) * W + x + w] - t[y * W + x + w] - t[(y + h) * W + x] + t[y * W + x];
function ncc(a, ii, IW, z, w, h, x, y) {
  const s = box(ii.s, ii.W, x, y, w, h), v = box(ii.q, ii.W, x, y, w, h) - s * s / (w * h); if (v <= 1e-6 || z.norm <= 1e-6) return 0;
  let d = 0; for (let j = 0, t = 0; j < h; j++) { const o = (y + j) * IW + x; for (let i = 0; i < w; i++, t++) d += a[o + i] * z[t]; }
  return d / (Math.sqrt(v) * z.norm);
}
// 前の段で見つけた所（割合）の近くだけを調べる
function near(T, I, at, scales, R, color) {
  let b = { v: -2 };
  for (const sc of scales) {
    let h = Math.round(at.h * I.h * sc), w = Math.round(h * T.asp); if (w > I.w || h > I.h) { const k = Math.min(I.w / w, I.h / h); if (k < 0.9) continue; w = Math.min(I.w, Math.round(w * k)); h = Math.min(I.h, Math.round(h * k)); } if (w < 4 || h < 4) continue;
    const t = T.tpl(w, h, color), cx = Math.round((at.x + at.w / 2) * I.w - w / 2), cy = Math.round((at.y + at.h / 2) * I.h - h / 2);
    for (let y = Math.max(0, Math.min(I.h - h, cy - R)); y <= Math.min(I.h - h, Math.max(0, cy + R)); y++) for (let x = Math.max(0, Math.min(I.w - w, cx - R)); x <= Math.min(I.w - w, Math.max(0, cx + R)); x++) {
      const v = color ? (ncc(I.r, I.ir, I.w, t.r, w, h, x, y) + ncc(I.g, I.ig, I.w, t.g, w, h, x, y) + ncc(I.b, I.ib, I.w, t.b, w, h, x, y)) / 3 : ncc(I.y, I.ii, I.w, t.zy, w, h, x, y);
      if (v > b.v) b = { v, x, y, w, h };
    }
  }
  return b;
}
const rel = (b, I) => ({ x: b.x / I.w, y: b.y / I.h, w: b.w / I.w, h: b.h / I.h });
const asT = (p) => ({ aspect: p.aspect, asp: p.aspect, tpl: p.tpl });

async function handle(m) {
  if (m.t === 'prep') { // 画像 → 96px の色（と、大きい画像なら 640px の写し）
    const out = [];
    for (const { key, blob } of m.list) {
      try {
        const b = await createImageBitmap(blob), W = b.width, H = b.height, s = fit(W, H, 96); let src = b, small = null;
        if (blob.size > 300000 || Math.max(W, H) > 1000) { const z = Math.min(1, 640 / Math.max(W, H)), cv = new OffscreenCanvas(Math.max(1, Math.round(W * z)), Math.max(1, Math.round(H * z))), g = cv.getContext('2d'); g.imageSmoothingQuality = 'high'; g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); g.drawImage(b, 0, 0, cv.width, cv.height); small = await cv.convertToBlob({ type: 'image/jpeg', quality: 0.82 }); src = cv; }
        const cv = new OffscreenCanvas(s.w, s.h), g = cv.getContext('2d', { willReadFrequently: true }); g.imageSmoothingQuality = 'high'; g.fillStyle = '#fff'; g.fillRect(0, 0, s.w, s.h); g.drawImage(src, 0, 0, s.w, s.h); b.close();
        const d = g.getImageData(0, 0, s.w, s.h).data, n = s.w * s.h, f = { W, H, w: s.w, h: s.h, r: new Uint8Array(n), g: new Uint8Array(n), b: new Uint8Array(n), small }; for (let i = 0, j = 0; i < n; i++, j += 4) { f.r[i] = d[j]; f.g[i] = d[j + 1]; f.b[i] = d[j + 2]; }
        CANDS.set(key, cand(f)); out.push({ key, f });
      } catch (e) { out.push({ key, f: null }); }
    }
    return { out };
  }
  if (m.t === 'have') { for (const { key, f } of m.list) CANDS.set(key, cand(f)); return {}; } // 前に作った物
  if (m.t === 'photo') { PH = photo(m.data); return {}; }
  if (m.t === 'fwd' || m.t === 'rev') {
    const rev = m.t === 'rev', all = []; LAST = new Map();
    for (const [key, c] of CANDS) { const T = asT(rev ? c : photoT()), I = (rev ? PH : c).i32, h = M.coarse(T, { coarse: I }, 99, 5); if (!h.length) continue; for (const x of h) x.f = fair(x, I); h.sort((a, b) => b.f - a.f); all.push({ key, T, I, C: rev ? PH : c, h: h.slice(0, 3), v: h[0].f }); }
    all.sort((a, b) => b.v - a.v); all.length = Math.min(all.length, MID);
    for (const x of all) { const J = x.C.i64; x.h = x.h.map((h) => near(x.T, J, rel(h, x.I), [0.93, 1, 1.07], 2, false)).filter((h) => h.v > -2).sort((a, b) => fair(b, J) - fair(a, J)).slice(0, 2); x.v = x.h.length ? fair(x.h[0], J) : -2; x.h = x.h.map((h) => rel(h, J)); }
    all.sort((a, b) => b.v - a.v); all.length = Math.min(all.length, TOP); for (const x of all) LAST.set(x.key, x);
    return { top: all.filter((x) => x.v > -2).map((x) => ({ key: x.key, v: x.v })) };
  }
  if (m.t === 'fine') {
    const res = []; for (const key of m.keys) { const x = LAST.get(key); if (!x) continue; const I = x.C.i96; let b = { v: -2 };
      for (const h of x.h) { const y = near(x.T, I, h, [0.95, 1, 1.05], 2, true); if (y.v > b.v) b = y; }
      if (b.v <= -1) continue; const y = near(x.T, I, rel(b, I), [0.975, 1.025], 1, true); if (y.v > b.v) b = y;
      res.push({ key, score: b.v, box: rel(b, I) }); }
    return { res };
  }
  if (m.t === 'check') { // 輪郭の形を確かめる（パソコン版と同じ）
    const b = await createImageBitmap(m.cand), a = PH.cv, inner = (d, k) => ({ x: d.w * k, y: d.h * k, w: d.w * (1 - 2 * k), h: d.h * (1 - 2 * k) }), at = (d, x) => ({ x: d.w * x.x, y: d.h * x.y, w: d.w * x.w, h: d.h * x.h }), A = { w: a.width, h: a.height }, B = { w: b.width, h: b.height };
    try { return { shape: m.rev ? M.shape(b, inner(B, RM), a, at(A, m.box)) : M.shape(a, inner(A, M.MARGIN), b, at(B, m.box)) }; } finally { b.close(); }
  }
  throw new Error('分からない仕事: ' + m.t);
}
const photoT = () => PH;
self.onmessage = async (e) => { try { self.postMessage({ id: e.data.id, ...(await handle(e.data)) }); } catch (x) { self.postMessage({ id: e.data.id, error: String(x.message || x) }); } };
