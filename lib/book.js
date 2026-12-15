'use strict';
/* C109HUB モバイル: xlsx を読む（見るだけ）。
   パソコン版（index.html）の読み方を、携帯で要る分だけに縮めたもの。
   ・ZIP はランダムアクセス（大きな xlsx でも全部をメモリに載せない）
   ・シートは、セルの文字・数と、行ごとの画像だけを読む（色・罫線・結合は読まない） */
(function (root) {
  class Zip {
    constructor(blob) { this.blob = blob; this.map = new Map(); }
    async init() {
      const size = this.blob.size, tl = Math.min(size, 65557 + 22 + 20);
      const tail = new DataView(await this.blob.slice(size - tl).arrayBuffer());
      let e = -1; for (let i = tl - 22; i >= 0; i--) { if (tail.getUint32(i, true) === 0x06054b50) { e = i; break; } }
      if (e < 0) throw new Error('xlsx（zip）として読み込めません');
      let total = tail.getUint16(e + 10, true), cdSize = tail.getUint32(e + 12, true), cdOff = tail.getUint32(e + 16, true);
      if (cdOff === 0xFFFFFFFF || total === 0xFFFF) {
        const loc = e - 20;
        if (loc >= 0 && tail.getUint32(loc, true) === 0x07064b50) {
          const z64 = Number(tail.getBigUint64(loc + 8, true));
          const d = new DataView(await this.blob.slice(z64, z64 + 56).arrayBuffer());
          total = Number(d.getBigUint64(32, true)); cdSize = Number(d.getBigUint64(40, true)); cdOff = Number(d.getBigUint64(48, true));
        }
      }
      const cd = new DataView(await this.blob.slice(cdOff, cdOff + cdSize).arrayBuffer());
      const u8 = new Uint8Array(cd.buffer), dec = new TextDecoder(); let p = 0;
      while (p + 46 <= cd.byteLength && cd.getUint32(p, true) === 0x02014b50) {
        const method = cd.getUint16(p + 10, true), csize = cd.getUint32(p + 20, true), usize = cd.getUint32(p + 24, true);
        const nl = cd.getUint16(p + 28, true), el = cd.getUint16(p + 30, true), cl = cd.getUint16(p + 32, true), off = cd.getUint32(p + 42, true);
        this.map.set(dec.decode(u8.subarray(p + 46, p + 46 + nl)), { method, csize, usize, off, crc: cd.getUint32(p + 16, true) });
        p += 46 + nl + el + cl;
      }
    }
    has(n) { return this.map.has(n); }
    async blobOf(n, type) {
      const en = this.map.get(n); if (!en) throw new Error('見つかりません: ' + n);
      const h = new DataView(await this.blob.slice(en.off, en.off + 30).arrayBuffer());
      const start = en.off + 30 + h.getUint16(26, true) + h.getUint16(28, true);
      const raw = this.blob.slice(start, start + en.csize);
      if (en.method === 0) return type ? raw.slice(0, raw.size, type) : raw;
      if (en.method !== 8) throw new Error('未対応の圧縮方式: ' + en.method);
      const buf = await new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
      return new Blob([buf], type ? { type } : {});
    }
    async text(n) { return new TextDecoder().decode(await (await this.blobOf(n)).arrayBuffer()); }
  }

  const dirname = (p) => p.slice(0, p.lastIndexOf('/') + 1);
  function resolvePath(base, t) {
    if (t.startsWith('/')) return t.slice(1);
    const out = []; for (const s of (base + t).split('/')) { if (s === '..') out.pop(); else if (s && s !== '.') out.push(s); }
    return out.join('/');
  }
  const parseXml = (s) => new DOMParser().parseFromString(s, 'application/xml');
  const els = (n, name) => Array.from(n.getElementsByTagNameNS('*', name));
  const el1 = (n, name) => n.getElementsByTagNameNS('*', name)[0] || null;
  const RNS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  function parseRels(xml) { const m = new Map(); for (const r of els(parseXml(xml), 'Relationship')) m.set(r.getAttribute('Id'), { target: r.getAttribute('Target'), type: r.getAttribute('Type') }); return m; }
  function attrs(s) { const o = {}; for (const m of s.matchAll(/([\w:.-]+)="([^"]*)"/g)) o[m[1]] = m[2]; return o; }
  function unesc(s) {
    return s.indexOf('&') < 0 ? s : s.replace(/&(#x[0-9a-fA-F]+|#\d+|lt|gt|amp|quot|apos);/g, (_, e) => {
      if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
      return { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[e];
    });
  }
  const colIdx = (s) => { let n = 0; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); if (c < 65 || c > 90) break; n = n * 26 + c - 64; } return n; };
  const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp' };
  const mimeOf = (p) => MIME[p.slice(p.lastIndexOf('.') + 1).toLowerCase()] || 'image/png';

  // 日付の書式か（組み込みの 14〜22 と、y・d・h を含む書式）
  function dateFmts(xml) {
    const d = parseXml(xml), custom = new Map();
    for (const n of els(d, 'numFmt')) custom.set(+n.getAttribute('numFmtId'), n.getAttribute('formatCode') || '');
    const xfs = el1(d, 'cellXfs'); if (!xfs) return [];
    return [...xfs.children].map((x) => {
      const id = +x.getAttribute('numFmtId') || 0; if (id >= 14 && id <= 22) return true;
      const c = (custom.get(id) || '').replace(/"[^"]*"|\[[^\]]*\]|\\./g, '');
      return /[yd]/i.test(c);
    });
  }

  async function openBook(blob) {
    const zip = new Zip(blob); await zip.init();
    const wbXml = parseXml(await zip.text('xl/workbook.xml'));
    const rels = parseRels(await zip.text('xl/_rels/workbook.xml.rels'));
    const sheets = els(wbXml, 'sheet').map((s) => {
      const rid = s.getAttribute('r:id') || s.getAttributeNS(RNS, 'id'), r = rels.get(rid);
      return { name: s.getAttribute('name'), state: s.getAttribute('state') || 'visible', path: r ? resolvePath('xl/', r.target) : '' };
    }).filter((s) => s.path && zip.has(s.path));
    let sst = [];
    if (zip.has('xl/sharedStrings.xml')) {
      const d = parseXml(await zip.text('xl/sharedStrings.xml'));
      sst = els(d, 'si').map((si) => els(si, 't').filter((t) => t.parentNode.localName !== 'rPh').map((t) => t.textContent).join(''));
    }
    const dates = zip.has('xl/styles.xml') ? dateFmts(await zip.text('xl/styles.xml')) : [];
    return { zip, sheets, sst, dates };
  }

  const pad2 = (n) => String(n).padStart(2, '0');
  const serialDate = (v) => { const d = new Date(Math.round((v - 25569) * 864e5)); return d.getUTCFullYear() + '/' + pad2(d.getUTCMonth() + 1) + '/' + pad2(d.getUTCDate()); };

  async function readSheet(book, sheet) {
    const { zip, sst, dates } = book, xml = await zip.text(sheet.path);
    const M = { rows: new Map(), images: new Map(), maxCol: 0, maxRow: 0, headers: [], headerRow: 1, dataRows: [] };
    let top = 0;
    const af = xml.match(/<autoFilter\b[^>]*\bref="\$?([A-Z]+)\$?(\d+)/); if (af) top = +af[2];
    if (!top) { const pn = xml.match(/<pane\b([^>]*)\/?>/); if (pn) { const a = attrs(pn[1]); top = Math.floor(+a.ySplit || 0); } }
    const s0 = xml.indexOf('<sheetData'), s1 = xml.indexOf('</sheetData>');
    if (s0 >= 0 && s1 > s0) {
      const body = xml.slice(xml.indexOf('>', s0) + 1, s1);
      for (const rm of body.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
        const rn = +attrs(rm[1]).r, cells = []; let has = false;
        if (rm[2]) for (const cm of rm[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
          if (!cm[2]) continue;
          const a = attrs(cm[1]), c = colIdx(a.r), t = a.t, inner = cm[2]; let v = null;
          if (t === 'inlineStr') { let sx = ''; for (const tm of inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) sx += unesc(tm[1]); v = sx; }
          else {
            const i0 = inner.indexOf('<v>'); if (i0 < 0) continue;
            const raw = inner.slice(i0 + 3, inner.indexOf('</v>', i0)); if (raw === '') continue;
            if (t === 's') v = sst[+raw] || '';
            else if (t === 'str' || t === 'e') v = unesc(raw);
            else if (t === 'b') v = raw === '1' ? 'TRUE' : 'FALSE';
            else { const n = +raw; v = dates[+a.s || 0] && n > 0 && n < 2958466 ? serialDate(n) : n; }
          }
          if (v === null || v === '') continue;
          cells[c] = v; has = true; if (c > M.maxCol) M.maxCol = c;
        }
        if (has) { M.rows.set(rn, cells); if (rn > M.maxRow) M.maxRow = rn; }
      }
    }
    // 画像（drawing）。行ごとに、左の列から
    const dm = xml.match(/<drawing\b[^>]*\br:id="([^"]+)"/);
    if (dm) {
      const relPath = dirname(sheet.path) + '_rels/' + sheet.path.slice(sheet.path.lastIndexOf('/') + 1) + '.rels';
      if (zip.has(relPath)) {
        const d = parseRels(await zip.text(relPath)).get(dm[1]);
        if (d) {
          const dpath = resolvePath(dirname(sheet.path), d.target), drelPath = dirname(dpath) + '_rels/' + dpath.slice(dpath.lastIndexOf('/') + 1) + '.rels';
          if (zip.has(dpath) && zip.has(drelPath)) {
            const drel = parseRels(await zip.text(drelPath)), dd = parseXml(await zip.text(dpath));
            for (const a of [...els(dd, 'oneCellAnchor'), ...els(dd, 'twoCellAnchor')]) {
              const from = el1(a, 'from'), blip = el1(a, 'blip'); if (!from || !blip) continue;
              const rel = drel.get(blip.getAttribute('r:embed') || blip.getAttributeNS(RNS, 'embed')); if (!rel) continue;
              const g = (n) => +((el1(from, n) || {}).textContent || 0), col = g('col') + 1, row = g('row') + 1;
              const ext = el1(a, 'ext'); if (ext && +ext.getAttribute('cx') <= 4 * 9525 && +ext.getAttribute('cy') <= 4 * 9525) continue; // ごみの小さな画像
              if (!M.images.has(row)) M.images.set(row, []);
              M.images.get(row).push({ c: col, path: resolvePath(dirname(dpath), rel.target) });
              if (row > M.maxRow) M.maxRow = row; if (col > M.maxCol) M.maxCol = col;
            }
            for (const l of M.images.values()) l.sort((x, y) => x.c - y.c);
          }
        }
      }
    }
    if (!top) for (let r = 1; r <= M.maxRow; r++) if (M.rows.has(r)) { top = r; break; }
    M.headerRow = Math.max(1, top);
    const hr = M.rows.get(M.headerRow) || [];
    for (let c = 1; c <= M.maxCol; c++) M.headers[c] = hr[c] != null ? String(hr[c]).replace(/\s*\n\s*/g, ' ').trim() : '';
    for (let r = M.headerRow + 1; r <= M.maxRow; r++) if (M.rows.has(r) || M.images.has(r)) M.dataRows.push(r);
    return M;
  }

  root.Book = { Zip, openBook, readSheet, mimeOf, parseXml, els, el1 };
})(self);
