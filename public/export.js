/* Turning result tables into things a spreadsheet understands: text to paste, CSV files, and Excel workbooks.
   No libraries: an .xlsx file is a zip of a few small XML files, and both are written out by hand here.
   A table is { name, title, header: [..], rows: [[..]], text: [indexes of columns that must stay text] }. */
window.Sheets = (function () {
  'use strict';

  // ---------- text that a spreadsheet would otherwise "helpfully" change ----------
  // Typing or pasting 1/2 into Google Sheets or Excel gives a date, 007 gives 7, =SUM(...) runs as a formula.
  // In columns that must stay text (names, answers) such values are written as ="1/2", which every spreadsheet
  // shows as the plain text 1/2 — and which also stops a team name like =HYPERLINK(...) from doing anything.
  function looksReinterpretable(s) {
    if (s === '') return false;
    if (/^[=+\-@']/.test(s)) return true;
    if (/^(true|false)$/i.test(s)) return true;
    if (/^[\d\s.,/:%$€£()eE+-]+$/.test(s) && /\d/.test(s)) return true;      // numbers, fractions, dates, times
    return false;
  }
  const asFormulaText = (s) => '="' + s.replace(/"/g, '""') + '"';

  function cellText(table, col, value, guard) {
    if (value == null) return '';
    if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
    const s = String(value).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');     // stray control characters
    const isText = (table.text || []).includes(col);
    return guard && isText && looksReinterpretable(s) ? asFormulaText(s) : s;
  }

  /** Tab-separated text for the clipboard: paste into cell A1 of a sheet. */
  function toTsv(table, guard) {
    const clean = (s) => s.replace(/[\t\r\n]+/g, ' ');
    const lines = [table.header.map((h) => clean(String(h)))];
    table.rows.forEach((row) => lines.push(row.map((v, c) => clean(cellText(table, c, v, guard)))));
    return lines.map((l) => l.join('\t')).join('\n');
  }

  /** RFC 4180 CSV, with a byte-order mark so Excel reads accents correctly. */
  function toCsv(table, guard) {
    const quote = (s) => (/[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s);
    const lines = [table.header.map((h) => quote(String(h)))];
    table.rows.forEach((row) => lines.push(row.map((v, c) => quote(cellText(table, c, v, guard)))));
    return '﻿' + lines.map((l) => l.join(',')).join('\r\n') + '\r\n';
  }

  // ---------- .xlsx ----------
  const xmlEscape = (s) => String(s)
    .replace(/[^\x09\x0A\x0D\x20-퟿-�\u{10000}-\u{10FFFF}]/gu, '')      // characters XML does not allow
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  function colName(i) {
    let s = '';
    for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
    return s;
  }

  function sheetXml(table) {
    const widths = table.header.map((h) => String(h).length);
    const cell = (v, r, c, style) => {
      const ref = colName(c) + (r + 1);
      const s = style ? ' s="' + style + '"' : '';
      if (v == null || v === '') return '';
      const isText = (table.text || []).includes(c);
      if (typeof v === 'number' && Number.isFinite(v) && !isText && !style) {
        widths[c] = Math.max(widths[c], String(v).length);
        return '<c r="' + ref + '"' + s + '><v>' + v + '</v></c>';
      }
      const str = String(v);
      widths[c] = Math.max(widths[c], Math.min(60, str.length));
      return '<c r="' + ref + '"' + s + ' t="inlineStr"><is><t xml:space="preserve">' + xmlEscape(str) + '</t></is></c>';
    };
    let rows = '<row r="1">' + table.header.map((h, c) => cell(String(h), 0, c, 1)).join('') + '</row>';
    table.rows.forEach((row, r) => {
      rows += '<row r="' + (r + 2) + '">' + row.map((v, c) => cell(v, r + 1, c, 0)).join('') + '</row>';
    });
    const cols = widths.map((w, i) => '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + Math.max(8, Math.min(60, w + 2)) + '" customWidth="1"/>').join('');
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
      '<cols>' + cols + '</cols><sheetData>' + rows + '</sheetData></worksheet>';
  }

  function sheetNames(tables) {
    const used = new Set();
    return tables.map((t, i) => {
      let base = String(t.title || t.name || 'Sheet' + (i + 1)).replace(/[\[\]:*?/\\]/g, ' ').replace(/^'+|'+$/g, '').trim().slice(0, 31) || 'Sheet' + (i + 1);
      let name = base;
      for (let k = 2; used.has(name.toLowerCase()); k++) name = base.slice(0, 31 - String(k).length - 1) + ' ' + k;
      used.add(name.toLowerCase());
      return name;
    });
  }

  let crcTable = null;
  function crc32(bytes) {
    if (!crcTable) {
      crcTable = new Uint32Array(256);
      for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
        crcTable[n] = c >>> 0;
      }
    }
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  /** A zip archive with the files stored uncompressed. files: [{ name, text }] → Uint8Array */
  function zip(files) {
    const enc = new TextEncoder();
    const parts = [];
    const central = [];
    let offset = 0;
    const u16 = (n) => [n & 255, (n >>> 8) & 255];
    const u32 = (n) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
    files.forEach((f) => {
      const name = enc.encode(f.name);
      const data = enc.encode(f.text);
      const crc = crc32(data);
      // version 2.0, UTF-8 names, no compression, fixed date 2026-01-01 00:00
      const common = [].concat(u16(20), u16(0x0800), u16(0), u16(0), u16(((2026 - 1980) << 9) | (1 << 5) | 1), u32(crc), u32(data.length), u32(data.length), u16(name.length), u16(0));
      const local = new Uint8Array([0x50, 0x4B, 0x03, 0x04].concat(common));
      parts.push(local, name, data);
      central.push({ head: new Uint8Array([0x50, 0x4B, 0x01, 0x02].concat(u16(20), common, u16(0), u16(0), u16(0), u32(0), u32(offset))), name });
      offset += local.length + name.length + data.length;
    });
    const dirStart = offset;
    let dirSize = 0;
    central.forEach((c) => { parts.push(c.head, c.name); dirSize += c.head.length + c.name.length; });
    parts.push(new Uint8Array([0x50, 0x4B, 0x05, 0x06].concat(u16(0), u16(0), u16(files.length), u16(files.length), u32(dirSize), u32(dirStart), u16(0))));
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    parts.forEach((p) => { out.set(p, at); at += p.length; });
    return out;
  }

  /** An Excel workbook with one sheet per table → Uint8Array. Opens in Excel, Google Sheets, Numbers, LibreOffice. */
  function toXlsx(tables) {
    const names = sheetNames(tables);
    const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
    const files = [
      { name: '[Content_Types].xml', text: head + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
        tables.map((t, i) => '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>').join('') +
        '</Types>' },
      { name: '_rels/.rels', text: head + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
      { name: 'xl/workbook.xml', text: head + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
        '<sheets>' + names.map((n, i) => '<sheet name="' + xmlEscape(n) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>').join('') + '</sheets></workbook>' },
      { name: 'xl/_rels/workbook.xml.rels', text: head + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        tables.map((t, i) => '<Relationship Id="rId' + (i + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>').join('') +
        '<Relationship Id="rId' + (tables.length + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>' },
      { name: 'xl/styles.xml', text: head + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
        '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
        '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
        '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
        '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
        '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>' +
        '</styleSheet>' },
    ];
    tables.forEach((t, i) => files.push({ name: 'xl/worksheets/sheet' + (i + 1) + '.xml', text: sheetXml(t) }));
    return zip(files);
  }

  // ---------- handing things to the person ----------
  function download(filename, data, type) {
    const blob = data instanceof Blob ? data : new Blob([data], { type: type || 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (err) {
      // Older browsers, or the page is not allowed to use the clipboard: fall back to a hidden text box.
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      ta.remove();
      return ok;
    }
  }

  const fileStem = (s) => String(s || 'contest').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'contest';

  return { toTsv, toCsv, toXlsx, zip, crc32, download, copy, fileStem, looksReinterpretable };
})();
