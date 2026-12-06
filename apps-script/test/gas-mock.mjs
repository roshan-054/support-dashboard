// In-memory stand-ins for the Google Apps Script services the backend uses, so Code.gs can be tested in Node.
import { createHmac, createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const toBuf = (x) => (typeof x === 'string' ? Buffer.from(x, 'utf8') : Buffer.from(x.map((b) => b & 255)));
const toBytes = (buf) => [...buf].map((b) => (b > 127 ? b - 256 : b));

class Range {
  constructor(sh, r, c, nr, nc) { Object.assign(this, { sh, r, c, nr, nc }); }
  getValues() { return Array.from({ length: this.nr }, (_, i) => Array.from({ length: this.nc }, (_, j) => this.sh.data[this.r - 1 + i]?.[this.c - 1 + j] ?? '')); }
  getDisplayValues() { return this.getValues().map((r) => r.map((v) => (v instanceof Date ? v.toISOString() : String(v)))); }
  setValues(v) { v.forEach((row, i) => row.forEach((x, j) => { const rr = this.r - 1 + i; (this.sh.data[rr] ??= [])[this.c - 1 + j] = x; })); return this; }
  setFontWeight() { return this; }
  clearContent() { for (let i = 0; i < this.nr; i++) for (let j = 0; j < this.nc; j++) if (this.sh.data[this.r - 1 + i]) this.sh.data[this.r - 1 + i][this.c - 1 + j] = ''; return this; }
}
export class Sheet {
  constructor(name, data = []) { this.name = name; this.data = data.map((r) => [...r]); }
  getName() { return this.name; }
  setName(n) { this.name = n; return this; }
  getLastRow() { for (let i = this.data.length; i > 0; i--) if ((this.data[i - 1] ?? []).some((v) => v !== '' && v != null)) return i; return 0; }
  getLastColumn() { return this.data.reduce((m, r) => { let w = 0; (r ?? []).forEach((v, j) => { if (v !== '' && v != null) w = j + 1; }); return Math.max(m, w); }, 0); }
  getRange(r, c, nr = 1, nc = 1) { if (r < 1 || c < 1 || nr < 1 || nc < 1) throw new Error(`bad range ${r},${c},${nr},${nc}`); return new Range(this, r, c, nr, nc); }
  getDataRange() { return this.getRange(1, 1, Math.max(1, this.getLastRow()), Math.max(1, this.getLastColumn())); }
  setFrozenRows() { return this; }
  clearContents() { this.data = []; return this; }
  hideSheet() { this.hidden = true; return this; }
  deleteRow(r) { this.data.splice(r - 1, 1); }
}
export class Book {
  constructor(id, sheets) { this.id = id; this.sheets = sheets; }
  getId() { return this.id; }
  getUrl() { return `https://docs.google.com/spreadsheets/d/${this.id}/edit`; }
  getSheets() { return this.sheets; }
  getSheetByName(n) { return this.sheets.find((s) => s.name === n) ?? null; }
  insertSheet(n) { const s = new Sheet(n); this.sheets.push(s); return s; }
}

export function load() {
  const books = new Map();
  const props = new Map();
  const cache = new Map();
  const triggers = [];
  let fetches = 0;
  const ctx = {
    console,
    Logger: { log: () => {} },
    Session: { getScriptTimeZone: () => 'Asia/Kolkata' },
    SpreadsheetApp: {
      openById: (id) => { const b = books.get(id); if (!b) throw new Error('not found'); return b; },
      create: (name) => { const id = 'DATA' + 'x'.repeat(30); const b = new Book(id, [new Sheet('Sheet1')]); books.set(id, b); return b; },
    },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: (k) => props.get(k) ?? null, setProperty: (k, v) => props.set(k, String(v)),
      setProperties: (o) => Object.entries(o).forEach(([k, v]) => props.set(k, String(v))), deleteProperty: (k) => props.delete(k),
    }) },
    CacheService: { getScriptCache: () => ({ remove: (k) => cache.delete(k), removeAll: (ks) => ks.forEach((k) => cache.delete(k)),
      get: (k) => cache.get(k) ?? null, put: (k, v) => { if (String(v).length > 100000) throw new Error('too big'); cache.set(k, v); },
      getAll: (ks) => Object.fromEntries(ks.filter((k) => cache.has(k)).map((k) => [k, cache.get(k)])),
      putAll: (o) => Object.entries(o).forEach(([k, v]) => { if (String(v).length > 100000) throw new Error('too big'); cache.set(k, v); }),
    }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (t) => ({ text: t, setMimeType() { return this; } }) },
    ScriptApp: {
      getProjectTriggers: () => triggers, deleteTrigger: (x) => triggers.splice(triggers.indexOf(x), 1), getScriptId: () => 'script', getOAuthToken: () => 't',
      newTrigger: (fn) => ({ timeBased: () => { const mk = (every) => ({ create: () => triggers.push({ getHandlerFunction: () => fn, every }) }); return { everyHours: (h) => mk(h * 60), everyMinutes: (m) => mk(m) }; } }),
    },
    UrlFetchApp: { fetch: (url) => {
      fetches++;
      if (!url.startsWith('https://raw.githubusercontent.com/roshan-054/support-dashboard/main/apps-script/app.js')) throw new Error('no network in tests');
      return { getResponseCode: () => 200, getContentText: () => readFileSync(new URL('../app.js', import.meta.url), 'utf8') };
    } },
    Utilities: {
      getUuid: () => randomUUID(),
      computeHmacSha256Signature: (v, k) => toBytes(createHmac('sha256', toBuf(k)).update(toBuf(v)).digest()),
      computeDigest: (_a, v) => toBytes(createHash('sha256').update(toBuf(v)).digest()),
      DigestAlgorithm: { SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' },
      newBlob: (x) => ({ getBytes: () => (typeof x === 'string' ? toBytes(Buffer.from(x)) : x), getDataAsString: () => toBuf(x).toString('utf8') }),
      base64EncodeWebSafe: (x) => toBuf(x).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
      base64DecodeWebSafe: (s) => toBytes(Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64')),
      formatDate: (d) => d.toISOString(),
    },
  };
  vm.createContext(ctx);
  vm.runInContext(readFileSync(new URL('../Code.gs', import.meta.url), 'utf8'), ctx);
  const post = (body) => JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify(body) } }).text);
  return { ctx, books, props, cache, triggers, post, fetches: () => fetches };
}
