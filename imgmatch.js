'use strict';
/* 画像で探す（2026-12-10）: 落とした画像（実物の写真など）に近い画像を、ブックの画像（お品書きなど）から探す。
   写真の絵柄が、お品書きの「一部分」として入っていても見つけられるように、
   候補の画像の中を、いろいろな大きさ・位置で写真とずらして比べ、絵柄の重なり（正規化相互相関 NCC。-1〜1）を点数にする。
   ・写真の端（背景・袋・机）は外す: 写真の中央 80% だけを使う
   ・速さ: まず全部の候補を小さく（長い辺 64px・白黒）で比べ、点数の高い数枚だけを大きめ（192px・色つき）で比べ直す
   ブラウザ（アプリの画面）で動く。画像は ImageBitmap / canvas / img で渡す */
(function (root) {
  const COARSE = 64, FINE = 192, MARGIN = 0.10, STEP = 1.15;

  function canvasOf(w, h) {
    if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
    const c = document.createElement('canvas'); c.width = w; c.height = h; return c;
  }
  // 画像（の一部 sx,sy,sw,sh）を w×h に縮めて、色ごとの数値の並びにする
  function pixels(src, w, h, crop) {
    const c = canvasOf(w, h), g = c.getContext('2d', { willReadFrequently: true });
    g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
    g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); // 透明な部分は白として比べる
    if (crop) g.drawImage(src, crop.x, crop.y, crop.w, crop.h, 0, 0, w, h); else g.drawImage(src, 0, 0, w, h);
    const d = g.getImageData(0, 0, w, h).data, n = w * h;
    const r = new Float32Array(n), gg = new Float32Array(n), b = new Float32Array(n), y = new Float32Array(n);
    for (let i = 0, j = 0; i < n; i++, j += 4) { r[i] = d[j]; gg[i] = d[j + 1]; b[i] = d[j + 2]; y[i] = 0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2]; }
    return { w, h, r, g: gg, b, y };
  }
  const sizeOf = (sw, sh, max) => { const k = max / Math.max(sw, sh); return { w: Math.max(1, Math.round(sw * k)), h: Math.max(1, Math.round(sh * k)) }; };
  const dims = (src) => ({ w: src.naturalWidth || src.videoWidth || src.width, h: src.naturalHeight || src.videoHeight || src.height });

  // 候補の画像を、比べる形にしておく（ブックの画像1枚ごとに1回。結果は使い回す）
  function prepCandidate(src) {
    const d = dims(src);
    const c = sizeOf(d.w, d.h, COARSE), f = sizeOf(d.w, d.h, FINE);
    const coarse = pixels(src, c.w, c.h), fine = pixels(src, f.w, f.h);
    coarse.ii = integral(coarse.y, coarse.w, coarse.h);
    return { w: d.w, h: d.h, coarse, fine };
  }
  // 落とした画像: 中央の 80% を使う。大きさごとの「型」は、必要になったときに作る
  function prepQuery(src, margin = MARGIN) {
    const d = dims(src), crop = { x: d.w * margin, y: d.h * margin, w: d.w * (1 - 2 * margin), h: d.h * (1 - 2 * margin) };
    const cache = new Map();
    return {
      aspect: crop.w / crop.h,
      tpl(w, h) { const k = w + 'x' + h; let t = cache.get(k); if (!t) { t = pixels(src, w, h, crop); t.zy = zeroMean(t.y); t.zr = zeroMean(t.r); t.zg = zeroMean(t.g); t.zb = zeroMean(t.b); cache.set(k, t); } return t; },
    };
  }
  function zeroMean(a) {
    let s = 0; for (let i = 0; i < a.length; i++) s += a[i];
    const m = s / a.length, z = new Float32Array(a.length); let q = 0;
    for (let i = 0; i < a.length; i++) { z[i] = a[i] - m; q += z[i] * z[i]; }
    z.norm = Math.sqrt(q); return z;
  }
  // 合計を速く出すための表（積分画像）: 値と、値の2乗
  function integral(a, w, h) {
    const W = w + 1, s = new Float64Array(W * (h + 1)), q = new Float64Array(W * (h + 1));
    for (let y = 0; y < h; y++) { let rs = 0, rq = 0; for (let x = 0; x < w; x++) { const v = a[y * w + x]; rs += v; rq += v * v; s[(y + 1) * W + x + 1] = s[y * W + x + 1] + rs; q[(y + 1) * W + x + 1] = q[y * W + x + 1] + rq; } }
    return { s, q, W };
  }
  const boxSum = (t, W, x, y, w, h) => t[(y + h) * W + x + w] - t[y * W + x + w] - t[(y + h) * W + x] + t[y * W + x];

  // 白黒で、型 z（w×h）を、画像 I のすべての位置で比べ、いちばん合う位置
  function bestNcc(I, z, w, h) {
    const { s, q, W } = I.ii, n = w * h, a = I.y, IW = I.w;
    let best = -2, bx = 0, by = 0;
    for (let y = 0; y + h <= I.h; y++) for (let x = 0; x + w <= IW; x++) {
      const sum = boxSum(s, W, x, y, w, h), var_ = boxSum(q, W, x, y, w, h) - sum * sum / n;
      if (var_ <= 1e-6) continue;
      let dot = 0;
      for (let ty = 0; ty < h; ty++) { const ro = (y + ty) * IW + x, to = ty * w; for (let tx = 0; tx < w; tx++) dot += a[ro + tx] * z[to + tx]; }
      const v = dot / (Math.sqrt(var_) * z.norm);
      if (v > best) { best = v; bx = x; by = y; }
    }
    return { v: best, x: bx, y: by };
  }
  // 色つき（赤・緑・青の NCC の平均）で、1つの位置を比べる
  function nccAt(I, t, x, y) {
    const w = t.w, h = t.h, n = w * h; let out = 0;
    for (const [ch, z] of [[I.r, t.zr], [I.g, t.zg], [I.b, t.zb]]) {
      let sum = 0, sq = 0, dot = 0;
      for (let ty = 0; ty < h; ty++) { const ro = (y + ty) * I.w + x, to = ty * w; for (let tx = 0; tx < w; tx++) { const v = ch[ro + tx]; sum += v; sq += v * v; dot += v * z[to + tx]; } }
      const var_ = sq - sum * sum / n;
      out += var_ > 1e-6 && z.norm > 1e-6 ? dot / (Math.sqrt(var_) * z.norm) : 0;
    }
    return out / 3;
  }
  // 大きさの候補（型の高さ）: 候補の画像の 15% 〜 入るいっぱいまで、1.15 倍ずつ
  function heights(H, Wd, aspect, minPx) {
    const maxH = Math.min(H, Math.floor(Wd / aspect)), out = [];
    for (let h = Math.max(minPx, Math.round(H * 0.15)); h < maxH; h = Math.max(h + 1, Math.round(h * STEP))) out.push(h);
    if (maxH >= minPx) out.push(maxH);
    return out;
  }
  // 粗く比べる（全部の候補）: 合う位置・大きさの上位
  function coarse(Q, C, keep = 3, minPx = 10) {
    const I = C.coarse, hits = [];
    for (const h of heights(I.h, I.w, Q.aspect, minPx)) {
      const w = Math.max(4, Math.round(h * Q.aspect)); if (w > I.w) continue;
      const t = Q.tpl(w, h), r = bestNcc(I, t.zy, w, h);
      hits.push({ v: r.v, x: r.x, y: r.y, w, h });
    }
    hits.sort((a, b) => b.v - a.v);
    return hits.slice(0, keep);
  }
  // 細かく比べる（上位の候補だけ）: 粗い結果のまわりを、大きめ・色つきで
  function fine(Q, C, hits) {
    const I = C.fine, k = I.w / C.coarse.w; let best = { v: -2 };
    for (const hit of hits) {
      for (const sc of [0.9, 0.95, 1, 1.05, 1.1]) {
        const h = Math.round(hit.h * k * sc), w = Math.round(h * Q.aspect); if (w < 6 || h < 6 || w > I.w || h > I.h) continue;
        const t = Q.tpl(w, h), cx = Math.round(hit.x * k + (hit.w * k - w) / 2), cy = Math.round(hit.y * k + (hit.h * k - h) / 2), R = Math.ceil(k * 1.5);
        let lb = { v: -2 };
        for (let y = Math.max(0, cy - R); y <= Math.min(I.h - h, cy + R); y += 2) for (let x = Math.max(0, cx - R); x <= Math.min(I.w - w, cx + R); x += 2) { const v = nccAt(I, t, x, y); if (v > lb.v) lb = { v, x, y }; }
        if (lb.v < -1) continue;
        for (let y = Math.max(0, lb.y - 1); y <= Math.min(I.h - h, lb.y + 1); y++) for (let x = Math.max(0, lb.x - 1); x <= Math.min(I.w - w, lb.x + 1); x++) { const v = nccAt(I, t, x, y); if (v > lb.v) lb = { v, x, y }; }
        if (lb.v > best.v) best = { v: lb.v, x: lb.x / I.w, y: lb.y / I.h, w: w / I.w, h: h / I.h };
      }
    }
    return best;
  }
  /* 輪郭の形を比べる（2026-12-13。「まとめて探す」の最後の確かめ）: 2つの画像の四角 ra・rb を同じ大きさにし、
     8×8 のマスごとの「線の向きの割合」（HOG）がどれだけ同じか（1 に近いほど同じ絵）。色合いや配置が似ているだけの別の絵は低くなる */
  function hog(src, r, w, h) {
    const y = pixels(src, w, h, r).y, B = 8, cw = w / 8, ch = h / 8, H = new Float32Array(64 * B), g = (a, b) => y[Math.max(0, Math.min(h - 1, b)) * w + Math.max(0, Math.min(w - 1, a))];
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const dx = g(i + 1, j) - g(i - 1, j), dy = g(i, j + 1) - g(i, j - 1), m = Math.sqrt(dx * dx + dy * dy); if (m < 4) continue;
      let a = Math.atan2(dy, dx) / Math.PI; if (a < 0) a += 1; a = a * B % B; const a0 = Math.floor(a), fa = a - a0, x = (i + 0.5) / cw - 0.5, z = (j + 0.5) / ch - 0.5, x0 = Math.floor(x), z0 = Math.floor(z), fx = x - x0, fz = z - z0, v = Math.sqrt(m);
      for (const [X, p] of [[x0, 1 - fx], [x0 + 1, fx]]) if (X >= 0 && X < 8) for (const [Z, q] of [[z0, 1 - fz], [z0 + 1, fz]]) if (Z >= 0 && Z < 8) { const o = (Z * 8 + X) * B; H[o + a0 % B] += v * p * q * (1 - fa); H[o + (a0 + 1) % B] += v * p * q * fa; }
    }
    return zeroMean(H);
  }
  function shape(a, ra, b, rb) {
    const k = 96 / Math.max(ra.w, ra.h), w = Math.max(24, Math.round(ra.w * k)), h = Math.max(24, Math.round(ra.h * k)), A = hog(a, ra, w, h), B = hog(b, rb, w, h); let d = 0;
    for (let i = 0; i < A.length; i++) d += A[i] * B[i]; return A.norm && B.norm ? d / (A.norm * B.norm) : 0;
  }

  /* まとめて探す: cands = [{key, prep}]（prep は prepCandidate の結果）。返り値は点数の高い順 [{key, score, coarse, box:{x,y,w,h}（候補の画像の中の割合）}]
     opt.top: 細かく比べる数（ふつう 8）。opt.onProgress(i, n)。opt.yield: 途中で画面を止めないための待ち */
  async function search(querySrc, cands, opt = {}) {
    const Q = prepQuery(querySrc), res = [];
    for (let i = 0; i < cands.length; i++) {
      const c = cands[i], hits = coarse(Q, c.prep);
      res.push({ key: c.key, prep: c.prep, hits, coarse: hits.length ? hits[0].v : -1 });
      if (opt.onProgress) opt.onProgress(i + 1, cands.length);
      if (opt.yield && i % 4 === 3) await opt.yield();
    }
    res.sort((a, b) => b.coarse - a.coarse);
    const top = res.slice(0, opt.top || 8);
    for (const r of top) { const f = fine(Q, r.prep, r.hits); r.score = f.v; r.box = f.v > -2 ? { x: f.x, y: f.y, w: f.w, h: f.h } : null; if (opt.yield) await opt.yield(); }
    for (const r of res.slice(top.length)) r.score = r.coarse - 1; // 細かく比べなかった分は下に
    res.sort((a, b) => b.score - a.score);
    return res.map(({ key, score, coarse: cs, box }) => ({ key, score, coarse: cs, box }));
  }
  // THRESHOLD: 「近い」とみなす点数の目安。GAP: いちばん似ている画像からこれ以上低いものは「ほかの候補」に回す
  // （実物での確かめ: 写真 → 同じお品書き 0.77・切り抜き 0.69、違う絵は 0.54 以下）
  const api = { prepCandidate, prepQuery, search, coarse, fine, integral, zeroMean, shape, dims, MARGIN, THRESHOLD: 0.6, GAP: 0.12 };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.ImgMatch = api;
})(typeof window !== 'undefined' ? window : globalThis);
