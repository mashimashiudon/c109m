'use strict';
/* C109HUB モバイル: 商品の一覧を、画像つきのエクセル（.xlsx）にする。
   パソコン版の「まとめて探す」→「エクセルに書き出す」（lib/imgbatch.js の buildXlsx）と同じ形
   （シート名「商品一覧」・A列に画像・見出しを固定・絞り込み・見つからなかった行は薄い赤） */
(function (root) {
  const NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const CRCT = (() => { const t = new Int32Array(256); for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[i] = c; } return t; })();
  function crc32(u8) { let c = -1; for (let i = 0; i < u8.length; i++) c = CRCT[(c ^ u8[i]) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; }
  async function deflateRaw(u8) { return new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer()); }
  async function zipFromEntries(list) {
    const enc = new TextEncoder(), parts = [], cd = []; let off = 0;
    for (const e of list) {
      const nameB = enc.encode(e.name), raw = e.data, crc = crc32(raw);
      let method = 0, body = raw; if (!e.store) { body = await deflateRaw(raw); method = 8; }
      const lh = new Uint8Array(30 + nameB.length), d = new DataView(lh.buffer);
      d.setUint32(0, 0x04034b50, true); d.setUint16(4, 20, true); d.setUint16(6, 0x0800, true); d.setUint16(8, method, true); d.setUint16(12, 0x21, true);
      d.setUint32(14, crc, true); d.setUint32(18, body.length, true); d.setUint32(22, raw.length, true); d.setUint16(26, nameB.length, true); lh.set(nameB, 30);
      const ch = new Uint8Array(46 + nameB.length), c = new DataView(ch.buffer);
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, method, true); c.setUint16(14, 0x21, true);
      c.setUint32(16, crc, true); c.setUint32(20, body.length, true); c.setUint32(24, raw.length, true); c.setUint16(28, nameB.length, true); c.setUint32(42, off, true); ch.set(nameB, 46);
      cd.push(ch); parts.push(lh, body); off += lh.length + body.length;
    }
    const cdSize = cd.reduce((s, b) => s + b.length, 0), eo = new Uint8Array(22), d = new DataView(eo.buffer);
    d.setUint32(0, 0x06054b50, true); d.setUint16(8, cd.length, true); d.setUint16(10, cd.length, true); d.setUint32(12, cdSize, true); d.setUint32(16, off, true);
    return new Blob([...parts, ...cd, eo], { type: XLSX_MIME });
  }
  const colName = (n) => { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = (n - m - 1) / 26; } return s; };
  // 画像 → 26×30mm の枠に、比のまま（長い辺 600px の JPEG）
  async function fitImage(blob) {
    const b = await createImageBitmap(blob), k = Math.min(1, 600 / Math.max(b.width, b.height)), m = Math.min(26 / b.width, 30 / b.height);
    const cv = document.createElement('canvas'); cv.width = Math.max(1, Math.round(b.width * k)); cv.height = Math.max(1, Math.round(b.height * k));
    const x = cv.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, cv.width, cv.height); x.drawImage(b, 0, 0, cv.width, cv.height);
    const w = b.width * m, h = b.height * m; if (b.close) b.close();
    const jpg = await new Promise((res) => cv.toBlob(res, 'image/jpeg', 0.88));
    return { jpg, box: { x: (26 - w) / 2, y: (30 - h) / 2, w, h } };
  }
  /* cols: [[キー, 見出し, 幅, 値段か]]  rows: [{v:{キー:文字}, img: Blob|null, red: 見つからなかった行か}]  withImg: A列に画像を入れる */
  async function buildXlsx(cols, rows, withImg, prog) {
    const off = withImg ? 1 : 0, nc = cols.length + off, media = [], anchors = [];
    const X = (s) => String(s == null ? '' : s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '').replace(/\r\n?/g, '\n').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const enc = new TextEncoder(), H = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n', RT = 'http://schemas.openxmlformats.org/package/2006/relationships', CT = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
    const L = Array.from({ length: nc }, (_, i) => colName(i + 1)), E = L[nc - 1], last = rows.length + 1;
    const cell = (c, r, s, v) => (v ? `<c r="${L[c]}${r}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${X(v)}</t></is></c>` : `<c r="${L[c]}${r}" s="${s}"/>`);
    const out = (o, g, c, r) => { const v = String(o.v[g[0]] == null ? '' : o.v[g[0]]).trim(), n = g[3] && /^[¥￥\\]?[\d,]+(\.\d+)?円?$/.test(v) ? v.replace(/[^\d.]/g, '') : ''; return n ? `<c r="${L[c]}${r}" s="${o.red ? 5 : 3}"><v>${n}</v></c>` : cell(c, r, o.red ? 4 : 2, v); }; // 値段は数で（足し算できる）
    if (withImg) for (let i = 0; i < rows.length; i++) {
      if (prog) prog(i, rows.length); const o = rows[i]; if (!o.img) continue;
      let r; try { r = await fitImage(o.img); } catch (e) { continue; }
      const n = media.length + 1; media.push({ name: `xl/media/image${n}.jpeg`, data: new Uint8Array(await r.jpg.arrayBuffer()), store: true });
      const mm = 36000, sz = `cx="${Math.round(r.box.w * mm)}" cy="${Math.round(r.box.h * mm)}"`;
      anchors.push(`<xdr:oneCellAnchor><xdr:from><xdr:col>0</xdr:col><xdr:colOff>${Math.round((r.box.x + 1) * mm)}</xdr:colOff><xdr:row>${i + 1}</xdr:row><xdr:rowOff>${Math.round((r.box.y + 1) * mm)}</xdr:rowOff></xdr:from><xdr:ext ${sz}/><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${n + 1}" name="画像 ${n}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId${n}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext ${sz}/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor>`);
    }
    const units = (s) => [...s].reduce((n, ch) => n + (ch.charCodeAt(0) > 255 ? 2 : 1), 0);
    const lines = (o) => Math.max(1, ...cols.map((g) => String(o.v[g[0]] || '').split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(units(l) * 1.1 / g[2])), 0)));
    const sheet = `${H}<worksheet xmlns="${NS_MAIN}" xmlns:r="${NS_R}"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><dimension ref="A1:${E}${last}"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="18"/><cols>${[...(withImg ? [['', '画像', 15]] : []), ...cols].map((f, i) => `<col min="${i + 1}" max="${i + 1}" width="${f[2]}" customWidth="1"/>`).join('')}</cols><sheetData><row r="1" ht="22" customHeight="1">${withImg ? cell(0, 1, 1, '画像') : ''}${cols.map((f, i) => cell(i + off, 1, 1, f[1])).join('')}</row>${rows.map((o, i) => `<row r="${i + 2}" ht="${Math.max(withImg ? 91 : 0, Math.min(400, 4 + 19 * lines(o)))}" customHeight="1">${withImg ? cell(0, i + 2, o.red ? 4 : 2, '') : ''}${cols.map((g, c) => out(o, g, c + off, i + 2)).join('')}</row>`).join('')}</sheetData><autoFilter ref="A1:${E}${last}"/><pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.2" footer="0.2"/><pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/>${anchors.length ? '<drawing r:id="rId1"/>' : ''}</worksheet>`;
    const bd = ['left', 'right', 'top', 'bottom'].map((k) => `<${k} style="thin"><color rgb="FFBFC6CE"/></${k}>`).join('');
    const files = {
      '[Content_Types].xml': `${H}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="jpeg" ContentType="image/jpeg"/>${anchors.length ? '<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>' : ''}<Override PartName="/xl/workbook.xml" ContentType="${CT}sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${CT}worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${CT}styles+xml"/></Types>`,
      '_rels/.rels': `${H}<Relationships xmlns="${RT}"><Relationship Id="rId1" Type="${NS_R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
      'xl/workbook.xml': `${H}<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_R}"><sheets><sheet name="商品一覧" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">商品一覧!$A$1:$${E}$${last}</definedName><definedName name="_xlnm.Print_Titles" localSheetId="0">商品一覧!$1:$1</definedName></definedNames></workbook>`,
      'xl/_rels/workbook.xml.rels': `${H}<Relationships xmlns="${RT}"><Relationship Id="rId1" Type="${NS_R}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${NS_R}/styles" Target="styles.xml"/></Relationships>`,
      'xl/styles.xml': `${H}<styleSheet xmlns="${NS_MAIN}"><fonts count="2"><font><sz val="11"/><name val="游ゴシック"/><family val="3"/><charset val="128"/></font><font><b/><sz val="11"/><name val="游ゴシック"/><family val="3"/><charset val="128"/></font></fonts><fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFD9E2F3"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFCE8E6"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border>${bd}<diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="6"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf><xf numFmtId="49" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf><xf numFmtId="3" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf><xf numFmtId="49" fontId="0" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf><xf numFmtId="3" fontId="0" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
      'xl/worksheets/sheet1.xml': sheet,
    };
    if (anchors.length) {
      files['xl/worksheets/_rels/sheet1.xml.rels'] = `${H}<Relationships xmlns="${RT}"><Relationship Id="rId1" Type="${NS_R}/drawing" Target="../drawings/drawing1.xml"/></Relationships>`;
      files['xl/drawings/drawing1.xml'] = `${H}<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${NS_R}">${anchors.join('')}</xdr:wsDr>`;
      files['xl/drawings/_rels/drawing1.xml.rels'] = `${H}<Relationships xmlns="${RT}">${media.map((m, i) => `<Relationship Id="rId${i + 1}" Type="${NS_R}/image" Target="../media/image${i + 1}.jpeg"/>`).join('')}</Relationships>`;
    }
    return zipFromEntries([...Object.entries(files).map(([name, s]) => ({ name, data: enc.encode(s) })), ...media]);
  }
  root.XlsxOut = { buildXlsx, XLSX_MIME };
})(self);
