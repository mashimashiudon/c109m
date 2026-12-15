'use strict';
/* 画像をまとめて探す（lib/imgbatch.js）の、裏で動く部分（2026-12-13）。比べ方は lib/imgmatch.js と同じ。
   表の画像を何人かで分けて持ち、写真が1枚来るたびに、自分の持ち分から似ている画像を返す。
     fwd … 写真の絵柄が、表の画像の中（全体・一部分）にあるか（「画像で探す」と同じ）
     rev … 表の画像の絵柄が、写真の中にあるか（背景が広い写真・1枚に何点も写っている写真） */
importScripts('imgmatch.js');
const M = self.ImgMatch, CANDS = [], TOP = 16, MID = 24, RM = 0.04; // MID: 予備選び（32px）のあと 64px で比べる数（係ごと）。TOP: 細かく比べる数（係ぜんぶ合わせて）。RM: rev のとき、表の画像の端を外す割合
let KEEP = null;
let LAST = new Map(); // いまの写真の、粗く比べた結果

// 4000枚近いブックもあるので、比べるのに要る分だけを小さく持つ（細かい版は 0〜255 の整数なので、そのまま1バイトにできる）
// 小さい窓ほど、違う絵でも偶然に合いやすい。選ぶときは、窓が小さい分だけ点数を引く（この分を引かないと、同じ絵が予備選びで落ちることがあった）
const fair = (hit, H, W) => hit.v - 0.25 * (1 - Math.max(hit.h / H, hit.w / W));
const best = (h, I) => h.reduce((m, x) => Math.max(m, fair(x, I.h, I.w)), -1);
const withII = (w, h, y) => ({ w, h, y, get ii() { return M.integral(y, w, h); } });
// 白黒の並び y（w×h）の四角 r を、tw×th に縮める（マスの平均）
function shrink(y, w, h, r, tw, th) {
  const o = new Float32Array(tw * th);
  for (let j = 0; j < th; j++) { const y0 = r.y + j * r.h / th, y1 = y0 + r.h / th; for (let i = 0; i < tw; i++) {
    const x0 = r.x + i * r.w / tw, x1 = x0 + r.w / tw; let s = 0, n = 0;
    for (let b = Math.floor(y0); b < Math.min(h, y1); b++) { const q = Math.min(b + 1, y1) - Math.max(b, y0); if (q > 0) for (let a = Math.floor(x0); a < Math.min(w, x1); a++) { const p = Math.min(a + 1, x1) - Math.max(a, x0); if (p > 0) { s += y[b * w + a] * p * q; n += p * q; } } }
    o[j * tw + i] = n ? s / n : 255;
  } }
  return o;
}
const tiny = (c) => { const k = 32 / Math.max(c.w, c.h), w = Math.max(4, Math.round(c.w * k)), h = Math.max(4, Math.round(c.h * k)); return { coarse: withII(w, h, shrink(c.y, c.w, c.h, { x: 0, y: 0, w: c.w, h: c.h }, w, h)) }; };
// 予備選び（32px）で rev の型にする、表の画像。大きさごとに覚えておく
function tinyQuery(c) {
  const r = { x: c.w * RM, y: c.h * RM, w: c.w * (1 - 2 * RM), h: c.h * (1 - 2 * RM) }, m = new Map();
  return { aspect: r.w / r.h, tpl(w, h) { const k = w * 1000 + h; let t = m.get(k); if (!t) { if (m.size > 60) m.clear(); t = { zy: M.zeroMean(shrink(c.y, c.w, c.h, r, w, h)) }; m.set(k, t); } return t; } };
}
function slim(p) {
  const { w, h, y } = p.coarse, f = p.fine;
  return { coarse: withII(w, h, y), fine: { w: f.w, h: f.h, r: Uint8Array.from(f.r), g: Uint8Array.from(f.g), b: Uint8Array.from(f.b) } };
}
function canvasOfFine(f) {
  const d = new ImageData(f.w, f.h); for (let i = 0, j = 0; i < f.r.length; i++, j += 4) { d.data[j] = f.r[i]; d.data[j + 1] = f.g[i]; d.data[j + 2] = f.b[i]; d.data[j + 3] = 255; }
  const c = new OffscreenCanvas(f.w, f.h); c.getContext('2d').putImageData(d, 0, 0); return c;
}
async function handle(m) {
  if (m.t === 'prep') {
    const bad = [];
    for (const { key, blob } of m.list) { try { const b = await createImageBitmap(blob); const p = slim(M.prepCandidate(b)); CANDS.push({ key, prep: p, tiny: tiny(p.coarse), tq: null }); b.close(); } catch (e) { bad.push(key); } }
    return { bad };
  }
  if (m.t === 'fine') { // 粗い点数が全体で上の物だけを、持っている係が細かく比べる
    const res = []; for (const key of m.keys) { const x = LAST.get(key); if (!x) continue; const f = M.fine(x.Q, x.C, x.h); if (f.v > -1) res.push({ key, score: f.v, box: { x: f.x, y: f.y, w: f.w, h: f.h } }); }
    return { res };
  }
  if (m.t === 'pair') { // 2枚だけを比べる（駿河屋の商品の画像と、読み込んだ画像）
    const a = await createImageBitmap(m.blob), b = await createImageBitmap(m.cand);
    try {
      const rect = (d, x) => ({ x: d.w * x.x, y: d.h * x.y, w: d.w * x.w, h: d.h * x.h }), one = (q, c, k) => { const Q = M.prepQuery(q, k), P = M.prepCandidate(c), h = M.coarse(Q, P); if (!h.length) return 0; const f = M.fine(Q, P, h); if (!(f.v > 0)) return 0; const A = M.dims(q), B = M.dims(c); return M.shape(q, { x: A.w * k, y: A.h * k, w: A.w * (1 - 2 * k), h: A.h * (1 - 2 * k) }, c, rect(B, f)); };
      return { shape: Math.max(one(a, b, M.MARGIN), one(b, a, RM)) };
    } finally { a.close(); b.close(); }
  }
  if (m.t === 'check') { // 元の大きさの画像で、輪郭の形を確かめる
    const a = await createImageBitmap(m.blob), b = await createImageBitmap(m.cand);
    try { const inner = (d, k) => ({ x: d.w * k, y: d.h * k, w: d.w * (1 - 2 * k), h: d.h * (1 - 2 * k) }), at = (d, x) => ({ x: d.w * x.x, y: d.h * x.y, w: d.w * x.w, h: d.h * x.h }), A = M.dims(a), B = M.dims(b); return { shape: m.rev ? M.shape(b, inner(B, RM), a, at(A, m.box)) : M.shape(a, inner(A, M.MARGIN), b, at(B, m.box)) }; } finally { a.close(); b.close(); }
  }
  LAST = new Map(); const b = await createImageBitmap(m.blob);
  try { // 粗く比べる（自分の持ち分ぜんぶ）→ 上位の点数だけを返す
    const all = [], rev = m.t === 'rev', Q0 = rev ? null : M.prepQuery(b), P = rev ? M.prepCandidate(b) : null, PT = rev ? tiny(P.coarse) : null;
    const pre = CANDS.map((c) => { const C = rev ? PT : c.tiny, h = M.coarse(rev ? (c.tq = c.tq || tinyQuery(c.prep.coarse)) : Q0, C, 99, 5); return { c, v: best(h, C.coarse) }; }).sort((x, y) => y.v - x.v).slice(0, MID);
    for (const { c } of pre) { const Q = rev ? M.prepQuery(canvasOfFine(c.prep.fine), RM) : Q0, C = rev ? P : c.prep, h = M.coarse(Q, C, 99).sort((x, y) => fair(y, C.coarse.h, C.coarse.w) - fair(x, C.coarse.h, C.coarse.w)).slice(0, 3); if (h.length) all.push({ key: c.key, Q, C, h, v: best(h, C.coarse) }); }
    all.sort((x, y) => y.v - x.v); all.length = Math.min(all.length, TOP); for (const x of all) LAST.set(x.key, x);
    return { top: all.map((x) => ({ key: x.key, v: x.v })) };
  } finally { if (m.t === 'rev') b.close(); else { if (KEEP) KEEP.close(); KEEP = b; } } // fwd は、細かく比べるときに写真をもう一度使う
}
self.onmessage = async (e) => { try { self.postMessage({ id: e.data.id, ...(await handle(e.data)) }); } catch (x) { self.postMessage({ id: e.data.id, error: String(x.message || x) }); } };
