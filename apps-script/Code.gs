// SUPPORT_DASHBOARD_BACKEND: Apps Script web app for the support dashboard.
// Built from apps-script/src by "npm run build:gas". Do not edit here: change the .ts files and rebuild.
// No keys or sheet links are stored in this file; they live in Script properties and the dashboard's data sheet.
"use strict";
var App = (() => {
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

  // apps-script/src/main.ts
  var main_exports = {};
  __export(main_exports, {
    SUPPORT_DASHBOARD_BACKEND: () => SUPPORT_DASHBOARD_BACKEND,
    authorize: () => authorize2,
    autoUpdate: () => autoUpdate,
    doGet: () => doGet,
    doPost: () => doPost,
    handle: () => handle,
    refreshDataTrigger: () => refreshDataTrigger,
    setup: () => setup,
    updateBackend: () => updateBackend2
  });

  // apps-script/src/gas.ts
  var UserError = class extends Error {
  };
  var AuthError = class extends Error {
  };
  var fail = (msg) => {
    throw new UserError(msg);
  };
  var s = (b, k) => {
    var _a;
    return String((_a = b[k]) != null ? _a : "").trim();
  };
  var on = (b, k) => b[k] === "on" || b[k] === true;
  var props = () => PropertiesService.getScriptProperties();
  function dataBook() {
    const id = props().getProperty("DATA_SPREADSHEET_ID");
    if (!id) throw new Error("The dashboard is not set up yet. In the Apps Script editor, run setup once.");
    return SpreadsheetApp.openById(id);
  }
  function tab(name, headers) {
    const ss = dataBook();
    let sh = ss.getSheetByName(name);
    if (!sh) {
      sh = ss.insertSheet(name);
      sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight("bold");
      sh.setFrozenRows(1);
    }
    return sh;
  }
  function readTab(sh) {
    const last = sh.getLastRow();
    const width = sh.getLastColumn();
    if (last < 1 || width < 1) return [];
    const v = sh.getRange(1, 1, last, width).getValues();
    const h = v[0].map((x) => String(x));
    const out2 = v.slice(1).map((r, i) => {
      const o = { _row: i + 2 };
      h.forEach((k, c) => {
        o[k] = r[c];
      });
      return o;
    });
    return Object.assign(out2, { headers: h });
  }
  function writeRow(sh, row, obj) {
    const h = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
    const r = row != null ? row : sh.getLastRow() + 1;
    const cur = row ? sh.getRange(r, 1, 1, h.length).getValues()[0] : new Array(h.length).fill("");
    h.forEach((k, c) => {
      if (k in obj) cur[c] = obj[k];
    });
    sh.getRange(r, 1, 1, h.length).setValues([cur]);
    return r;
  }
  var SETTINGS = ["key", "value", "updated_at", "updated_by"];
  function getSetting(key, fallback) {
    const row = readTab(tab("Settings", SETTINGS)).find((r) => r.key === key);
    if (!row) return fallback;
    try {
      return { ...fallback, ...JSON.parse(String(row.value)) };
    } catch {
      return fallback;
    }
  }
  function setSetting(key, value, by = "") {
    const sh = tab("Settings", SETTINGS);
    const row = readTab(sh).find((r) => r.key === key);
    writeRow(sh, row ? row._row : null, { key, value: JSON.stringify(value), updated_at: (/* @__PURE__ */ new Date()).toISOString(), updated_by: by });
  }
  function sheetId(url) {
    const m = url.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/);
    if (m) return m[1];
    return /^[a-zA-Z0-9_-]{20,}$/.test(url.trim()) ? url.trim() : "";
  }
  function openTab(url, tabName, what) {
    const id = sheetId(url);
    if (!id) fail(`The ${what} link is not set. Paste it in Settings.`);
    let ss;
    try {
      ss = SpreadsheetApp.openById(id);
    } catch {
      return fail(`Can't open the ${what}. Share it with the Google account that runs the dashboard script.`);
    }
    const sh = ss.getSheetByName(tabName);
    return sh != null ? sh : fail(`Tab "${tabName}" not found in the ${what}. Check the tab name in Settings.`);
  }
  function headerMap(sheet, key) {
    const width = Math.max(1, sheet.getLastColumn());
    const top = sheet.getRange(1, 1, Math.max(1, Math.min(10, sheet.getLastRow())), width).getValues();
    for (let r = 0; r < top.length; r++) {
      const cols = {};
      top[r].forEach((h, c) => {
        const k = String(h).trim();
        if (k && !(k in cols)) cols[k] = c;
      });
      if (key in cols) return { row: r + 1, cols, headers: top[r].map((h) => String(h).trim()) };
    }
    return fail(`Header "${key}" not found in ${sheet.getName()}.`);
  }
  function readRows(sheet, key, columns) {
    const hm = headerMap(sheet, key);
    const last = sheet.getLastRow();
    const rows = [];
    const use = (columns != null ? columns : Object.keys(hm.cols)).filter((h) => h in hm.cols);
    if (last > hm.row && use.length) {
      const idx = use.map((h) => hm.cols[h]);
      const lo = Math.min(...idx), hi = Math.max(...idx);
      const values = sheet.getRange(hm.row + 1, lo + 1, last - hm.row, hi - lo + 1).getValues();
      values.forEach((v, i) => {
        const o = { _row: hm.row + 1 + i };
        for (const h of use) {
          let x = v[hm.cols[h] - lo];
          if (x instanceof Date) x = x.toISOString();
          o[h] = x;
        }
        rows.push(o);
      });
    }
    return { rows, hm, lastRow: last };
  }
  function locked(fn) {
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(2e4)) fail("The dashboard is busy saving something else. Try again in a few seconds.");
    try {
      return fn();
    } finally {
      lock.releaseLock();
    }
  }
  function cached(key, seconds, fn) {
    var _a;
    const c = CacheService.getScriptCache();
    const gen = (_a = c.get("gen")) != null ? _a : "0";
    const k = `${gen}:${key}`.slice(0, 240);
    const hit = c.get(k);
    if (hit) return JSON.parse(hit);
    const v = fn();
    const text = JSON.stringify(v);
    if (text.length < 95e3) c.put(k, text, seconds);
    return v;
  }
  function cachedBig(key, seconds, fn) {
    var _a, _b;
    const c = CacheService.getScriptCache();
    const gen = (_a = c.get("gen")) != null ? _a : "0";
    const base = `${gen}:big:${key}`;
    const n = Number((_b = c.get(base)) != null ? _b : 0);
    if (n) {
      const keys = Array.from({ length: n }, (_, i) => `${base}:${i}`);
      const got = c.getAll(keys);
      if (keys.every((k) => k in got)) {
        try {
          return JSON.parse(keys.map((k) => got[k]).join(""));
        } catch {
        }
      }
    }
    const v = fn();
    try {
      const text = JSON.stringify(v);
      const size = 9e4;
      if (text.length < 8e6) {
        const parts = {};
        let i = 0;
        for (; i * size < text.length; i++) parts[`${base}:${i}`] = text.slice(i * size, (i + 1) * size);
        c.putAll(parts, seconds);
        c.put(base, String(i), seconds);
      }
    } catch {
    }
    return v;
  }
  function bumpCache() {
    const c = CacheService.getScriptCache();
    c.put("gen", String(Date.now()), 21600);
  }

  // apps-script/src/auth.ts
  var PERMISSIONS = [
    ["overview", "See the overview and numbers"],
    ["calls_view", "See the call queue"],
    ["calls_edit", "Log calls"],
    ["warehouse_view", "See the warehouse queue"],
    ["warehouse_edit", "Update warehouse status"],
    ["orders", "Search orders (customer details)"],
    ["export", "Download reports"],
    ["sheets", "See connected sheets and data issues"],
    ["sheets_entry", "Add rows to connected sheets"],
    ["settings", "Settings: sheet links, users and permissions"]
  ];
  var ROLES = {
    admin: { label: "Admin", perms: PERMISSIONS.map((p) => p[0]) },
    manager: { label: "Manager", perms: ["overview", "calls_view", "calls_edit", "warehouse_view", "warehouse_edit", "orders", "export", "sheets", "sheets_entry"] },
    caller: { label: "Support / calling", perms: ["calls_view", "calls_edit", "orders", "sheets", "sheets_entry"] },
    warehouse: { label: "Warehouse", perms: ["warehouse_view", "warehouse_edit", "orders"] },
    viewer: { label: "View only", perms: ["overview", "sheets"] }
  };
  var COLS = ["id", "username", "display_name", "password_hash", "role", "permissions", "active", "session_version", "last_login_at", "created_at"];
  var usersTab = () => tab("Users", COLS);
  function toUser(r) {
    var _a;
    return {
      id: Number(r.id),
      username: String(r.username),
      display_name: String(r.display_name),
      password_hash: String(r.password_hash),
      role: String(r.role),
      permissions: String((_a = r.permissions) != null ? _a : "").split(",").filter(Boolean),
      active: r.active === true || String(r.active).toUpperCase() === "TRUE",
      session_version: Number(r.session_version) || 1,
      last_login_at: r.last_login_at ? String(r.last_login_at) : null,
      _row: Number(r._row)
    };
  }
  var publicUser = ({ password_hash: _p, _row: _r, ...u }) => u;
  var allUsers = () => readTab(usersTab()).filter((r) => r.username).map((r) => publicUser(toUser(r)));
  var stored = () => readTab(usersTab()).filter((r) => r.username).map(toUser);
  var can = (u, perm) => !!u && (u.role === "admin" || u.permissions.includes(perm));
  function need(u, perm) {
    if (!can(u, perm)) fail("You don't have access to this. Ask your admin.");
  }
  var me = (u) => ({ user: u, perms: PERMISSIONS.map((p) => p[0]).filter((p) => can(u, p)) });
  var hex = (bytes) => bytes.map((b) => ("0" + (b & 255).toString(16)).slice(-2)).join("");
  function secret() {
    let k = props().getProperty("SESSION_SECRET");
    if (!k) {
      k = Utilities.getUuid() + Utilities.getUuid();
      props().setProperty("SESSION_SECRET", k);
    }
    return k;
  }
  var ITER = 1e3;
  function hashWith(pw, salt, iter) {
    let h = Utilities.computeHmacSha256Signature(salt + pw, salt);
    for (let i = 1; i < iter; i++) h = Utilities.computeHmacSha256Signature(Utilities.newBlob(h).getBytes(), Utilities.newBlob(salt).getBytes());
    return hex(h);
  }
  function hashPassword(pw) {
    const salt = Utilities.getUuid().replace(/-/g, "");
    return ["hmac", ITER, salt, hashWith(pw, salt, ITER)].join(":");
  }
  function checkPassword(pw, storedHash) {
    const [kind, iter, salt, h] = storedHash.split(":");
    return kind === "hmac" && !!h && safeEqual(hashWith(pw, salt, Number(iter)), h);
  }
  function safeEqual(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    let d = 0;
    for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return d === 0;
  }
  var sign = (data) => hex(Utilities.computeHmacSha256Signature(data, secret()));
  function makeToken(u) {
    const payload = Utilities.base64EncodeWebSafe(JSON.stringify({ id: u.id, v: u.session_version, exp: Date.now() + 30 * 864e5 }));
    return `${payload}.${sign(payload)}`;
  }
  function userFrom(token) {
    if (!token) throw new AuthError("Please sign in.");
    const i = token.lastIndexOf(".");
    const payload = token.slice(0, i);
    if (i < 1 || !safeEqual(token.slice(i + 1), sign(payload))) throw new AuthError("Your login has expired. Please sign in again.");
    let d;
    try {
      d = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(payload)).getDataAsString());
    } catch {
      throw new AuthError("Please sign in again.");
    }
    if (d.exp < Date.now()) throw new AuthError("Your login has expired. Please sign in again.");
    const u = allUsers().find((x) => x.id === d.id);
    if (!u) throw new AuthError("Your account was not found. Please sign in again.");
    if (!u.active) throw new AuthError("Your account is switched off. Ask your admin.");
    if (u.session_version !== d.v) throw new AuthError("You were signed out (password changed or signed out everywhere). Please sign in again.");
    return u;
  }
  var status = () => ({ firstRun: stored().length === 0 });
  function login(b) {
    var _a;
    const email = s(b, "email").toLowerCase();
    if (!stored().length) return setupAdmin(b);
    const u = stored().find((x) => x.username === email);
    if (!u || !u.active || !checkPassword(String((_a = b.password) != null ? _a : ""), u.password_hash)) fail("Wrong email or password, or the account is switched off.");
    writeRow(usersTab(), u._row, { last_login_at: (/* @__PURE__ */ new Date()).toISOString() });
    const pub = publicUser(u);
    return { token: makeToken(pub), ...me(pub) };
  }
  var EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  var nameFrom = (email) => email.split("@")[0].replace(/[._-]+/g, " ").replace(/\d+/g, "").trim().replace(/\b\w/g, (c) => c.toUpperCase()) || email;
  function setupAdmin(b) {
    var _a;
    if (stored().length) fail("The admin account already exists. Sign in instead.");
    const email = s(b, "email").toLowerCase();
    const pw = String((_a = b.password) != null ? _a : "");
    if (!EMAIL.test(email) || pw.length < 8) fail("Enter your email and a password of at least 8 characters.");
    const u = { id: 1, username: email, display_name: s(b, "name") || nameFrom(email), role: "admin", permissions: ROLES.admin.perms, active: true, session_version: 1, last_login_at: (/* @__PURE__ */ new Date()).toISOString() };
    writeRow(usersTab(), null, { ...u, permissions: u.permissions.join(","), password_hash: hashPassword(pw), created_at: (/* @__PURE__ */ new Date()).toISOString() });
    return { token: makeToken(u), ...me(u) };
  }
  function permsFrom(b, role) {
    var _a, _b;
    if (role === "admin") return ROLES.admin.perms;
    const picked = PERMISSIONS.map((p) => p[0]).filter((p) => on(b, `perm_${p}`) && p !== "settings");
    return picked.length ? picked : (_b = (_a = ROLES[role]) == null ? void 0 : _a.perms) != null ? _b : [];
  }
  function addUser(u, b) {
    var _a;
    need(u, "settings");
    const name = s(b, "name");
    const username = s(b, "email").toLowerCase();
    const pw = String((_a = b.password) != null ? _a : "");
    const role = ROLES[s(b, "role")] ? s(b, "role") : "viewer";
    if (!name || !EMAIL.test(username)) fail("Give a name and an email address.");
    if (pw.length < 8) fail("The password needs at least 8 characters.");
    const list = stored();
    if (list.some((x) => x.username === username)) fail(`${username} already has an account.`);
    const id = list.reduce((m, x) => Math.max(m, x.id), 0) + 1;
    writeRow(usersTab(), null, { id, username, display_name: name, password_hash: hashPassword(pw), role, permissions: ROLES[role].perms.join(","), active: true, session_version: 1, created_at: (/* @__PURE__ */ new Date()).toISOString() });
    return { message: `Added ${name}. Share the email and password with them.` };
  }
  function updateUser(u, b) {
    var _a, _b;
    need(u, "settings");
    const id = Number(s(b, "id"));
    const role = ROLES[s(b, "role")] ? s(b, "role") : "viewer";
    const active = on(b, "active");
    if (id === u.id && (role !== "admin" || !active)) fail("You can't remove your own admin access. Ask another admin.");
    const cur = (_a = stored().find((x) => x.id === id)) != null ? _a : fail("User not found.");
    const patch = {
      display_name: s(b, "name") || cur.display_name,
      role,
      permissions: (role !== cur.role ? ROLES[role].perms : permsFrom(b, role)).join(","),
      active
    };
    const pw = String((_b = b.password) != null ? _b : "");
    if (pw) {
      if (pw.length < 8) fail("The new password needs at least 8 characters.");
      patch.password_hash = hashPassword(pw);
    }
    if (pw || !active || on(b, "logout")) patch.session_version = cur.session_version + 1;
    writeRow(usersTab(), cur._row, patch);
    return { message: "User updated." };
  }

  // shared/normalize.ts
  var MONTHS = {
    jan: 1,
    feb: 2,
    mar: 3,
    apr: 4,
    may: 5,
    jun: 6,
    jul: 7,
    aug: 8,
    sep: 9,
    oct: 10,
    nov: 11,
    dec: 12
  };
  function str(v) {
    if (v === null || v === void 0) return "";
    return String(v).replace(/\s+/g, " ").trim();
  }
  function normOrderNo(v) {
    const s2 = str(v);
    const digits = s2.replace(/\D/g, "");
    if (!digits || digits.length > 7) return null;
    return (/od/i.test(s2) ? "#OD-" : "#") + digits;
  }
  function parseDate(v) {
    const s2 = str(v);
    if (!s2) return null;
    if (/^\d{4}-\d{2}-\d{2}T/.test(s2)) {
      const d = new Date(s2);
      if (isNaN(d.getTime())) return null;
      return new Date(d.getTime() + 330 * 6e4).toISOString().slice(0, 10);
    }
    let m = s2.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return valid(+m[1], +m[2], +m[3]);
    m = s2.match(/^(\d{1,2})[-\s/]([A-Za-z]{3})[A-Za-z]*[-\s/](\d{2,4})$/);
    if (m) {
      const mon = MONTHS[m[2].toLowerCase()];
      let y = +m[3];
      if (y < 100) y += 2e3;
      if (y > 2050 && y < 2100) y = 2e3 + (y % 100 === 62 ? 26 : y % 100);
      return mon ? valid(y, mon, +m[1]) : null;
    }
    m = s2.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/);
    if (m) {
      let y = +m[3];
      if (y < 100) y += 2e3;
      return valid(y, +m[2], +m[1]);
    }
    return null;
  }
  function valid(y, mo, d) {
    if (y < 2020 || y > 2050 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  }
  function parseTimestamp(v) {
    const s2 = str(v);
    if (!s2) return null;
    const m = s2.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)\s*([+-]\d{2}:?\d{2}|Z)?$/);
    if (m) {
      const tz = m[3] ? m[3] === "Z" ? "Z" : m[3].replace(/^([+-]\d{2})(\d{2})$/, "$1:$2") : "+05:30";
      const d = /* @__PURE__ */ new Date(`${m[1]}T${m[2].length === 5 ? m[2] + ":00" : m[2]}${tz}`);
      return isNaN(d.getTime()) ? null : d.toISOString();
    }
    if (/^\d{4}-\d{2}-\d{2}T/.test(s2)) {
      const d = new Date(s2);
      return isNaN(d.getTime()) ? null : d.toISOString();
    }
    const day = parseDate(s2);
    return day ? (/* @__PURE__ */ new Date(`${day}T00:00:00+05:30`)).toISOString() : null;
  }
  function num(v) {
    const s2 = str(v).replace(/[₹,\s]/g, "");
    if (!s2) return null;
    const n = Number(s2);
    return isFinite(n) ? n : null;
  }
  function paymentType(method, financialStatus) {
    const m = str(method).toLowerCase();
    if (/cash on delivery|\bcod\b|cash_on_delivery/.test(m)) return "COD";
    if (m) return "Prepaid";
    return str(financialStatus).toLowerCase() === "pending" ? "COD" : "Prepaid";
  }
  var titleCase = (s2) => s2.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
  function normPhone(v) {
    const d = str(v).replace(/\D/g, "");
    if (!d) return null;
    if (d.length === 12 && d.startsWith("91")) return d.slice(2);
    if (d.length === 11 && d.startsWith("0")) return d.slice(1);
    return d;
  }
  function customerName(v) {
    const s2 = str(v);
    if (!s2) return null;
    return s2.split(" ").map((w) => w === w.toUpperCase() || w === w.toLowerCase() ? titleCase(w) : w).join(" ");
  }
  var CUSTOMER_RESPONSES = [
    "Confirmed the order",
    "Wants to cancel",
    "Did not pick up",
    "Switched off / not reachable",
    "Asked to call back later",
    "Wrong number",
    "Address change",
    "Wants to pay online",
    "Other"
  ];
  function personName(v) {
    var _a;
    const s2 = str(v);
    if (!s2) return null;
    const t = titleCase(s2);
    const aliases = { Shivanshh: "Shivansh", "Vineet Tiwari": "Vineet" };
    return (_a = aliases[t]) != null ? _a : t;
  }
  var n2 = (s2) => s2 || null;
  function mapOrders(rows) {
    const orders = /* @__PURE__ */ new Map();
    const items = [];
    for (const r of rows) {
      const no = normOrderNo(r["Name"]);
      if (!no) continue;
      const created = parseTimestamp(r["Created at"]);
      if (!orders.has(no) && created && str(r["Financial Status"])) {
        const phone = normPhone(str(r["Shipping Phone"]) || str(r["Phone"]) || str(r["Billing Phone"]));
        orders.set(no, {
          order_no: no,
          shopify_id: n2(str(r["Id"])),
          created_at: created,
          customer_name: customerName(str(r["Shipping Name"]) || str(r["Billing Name"])),
          phone,
          email: n2(str(r["Email"])),
          city: n2(str(r["Shipping City"]) || str(r["Billing City"])),
          state: n2(str(r["Shipping Province Name"]) || str(r["Shipping Province"]) || str(r["Billing Province Name"])),
          pincode: n2(str(r["Shipping Zip"]).replace(/^'/, "")),
          payment_type: paymentType(r["Payment Method"], r["Financial Status"]),
          payment_method: n2(str(r["Payment Method"])),
          financial_status: n2(str(r["Financial Status"])),
          fulfillment_status: n2(str(r["Fulfillment Status"])),
          subtotal: num(r["Subtotal"]),
          discount: num(r["Discount Amount"]),
          shipping: num(r["Shipping"]),
          total: num(r["Total"]),
          discount_code: n2(str(r["Discount Code"])),
          tags: n2(str(r["Tags"])),
          source: n2(str(r["Source"])),
          cancelled_at: parseTimestamp(r["Cancelled at"])
        });
      }
      if (str(r["Lineitem name"]) || str(r["Lineitem sku"])) {
        items.push({
          order_no: no,
          sku: n2(str(r["Lineitem sku"])),
          name: n2(str(r["Lineitem name"])),
          quantity: num(r["Lineitem quantity"]),
          price: num(r["Lineitem price"]),
          vendor: n2(str(r["Vendor"]))
        });
      }
    }
    const keep = new Set(orders.keys());
    return { orders: [...orders.values()], items: items.filter((i) => keep.has(i.order_no)) };
  }
  var CALL_ACTIONS = ["Processed", "CANCEL", "Under Review", "Re -Order", "Refund Issue", "No action required"];
  function normAction(v) {
    const s2 = str(v);
    if (!s2) return null;
    const hit = CALL_ACTIONS.find((a) => a.toLowerCase() === s2.toLowerCase());
    return hit != null ? hit : s2;
  }
  function mapCalls(rows) {
    const out2 = [];
    for (const r of rows) {
      const no = normOrderNo(r["Order Id"]);
      if (!no || !r._row) continue;
      const att = str(r["Call Attempts"]).match(/\d/);
      out2.push({
        sheet_row: r._row,
        order_no: no,
        call_date: parseDate(r["Calling_Date"]),
        customer_name: customerName(r["Customer Name"]),
        phone: normPhone(r["Mobile No."]),
        email: n2(str(r["Email Id"])),
        platform: n2(str(r["Platform"])),
        reason: n2(str(r["Reason to call"])),
        attempt: att ? +att[0] : null,
        customer_response: n2(str(r["Customer Response"])),
        agent: personName(r["Call Done by"]),
        action: normAction(r["Action on Order"]),
        remarks: n2(str(r["REMARKS"])),
        ticket_id: n2(str(r["Ticked ID"])),
        status: n2(str(r["Status"]))
      });
    }
    return out2;
  }
  var COURIERS = ["Delhivery", "Shiprocket", "Ekart", "Amazon Shipping", "Prozo", "Velocity"];
  var HOLD_REASONS = ["Address issue", "Pincode not serviceable", "Courier change", "High quantity", "Customer request", "Stock issue", "Other"];
  function normCourier(v) {
    var _a;
    const s2 = str(v);
    if (!s2) return null;
    return (_a = COURIERS.find((c) => c.toLowerCase() === s2.toLowerCase())) != null ? _a : s2;
  }
  function holdReason(remark) {
    const r = remark.toLowerCase();
    if (!r) return null;
    if (/pin ?code|servic/.test(r)) return "Pincode not serviceable";
    if (/addres/.test(r)) return "Address issue";
    if (/se process|se karna|courier/.test(r)) return "Courier change";
    if (/qty|quantity/.test(r)) return "High quantity";
    return "Other";
  }
  function mapWarehouse(rows) {
    var _a, _b;
    const out2 = /* @__PURE__ */ new Map();
    for (const r of rows) {
      const no = normOrderNo(r["ORDER ID"]);
      if (!no || !r._row) continue;
      const ps = str(r["Order Process Status"]).toUpperCase();
      const cs = str(r["CS_Order Action_Status"]).toLowerCase();
      const remark = str(r["Remark"]);
      const onHold = ps === "ISSUE";
      const status2 = cs.startsWith("cancel") ? "Cancelled" : onHold ? "On Hold" : !ps && !str(r["Packed By"]) ? "Pending" : "Packed";
      out2.set(no, {
        order_no: no,
        status: status2,
        pack_date: (_a = parseDate(r["F"])) != null ? _a : status2 === "Packed" ? parseDate(r["Processed Date"]) : null,
        processed_by: personName(r["Processed_By"]),
        packed_by: personName(r["Packed By"]),
        courier: normCourier(r["Logistic Partner"]),
        issue_reason: onHold ? (_b = holdReason(remark)) != null ? _b : "Other" : null,
        remark: remark || null,
        shipping_charge: num(r["Shipping Charges"]),
        processed_date: parseDate(r["Processed Date"]),
        sheet_row: r._row
      });
    }
    return [...out2.values()];
  }
  function sheetDate(isoDay) {
    const [y, m, d] = isoDay.split("-").map(Number);
    const mon = Object.keys(MONTHS)[m - 1];
    return `${String(d).padStart(2, "0")}-${mon[0].toUpperCase()}${mon.slice(1)}-${String(y).slice(2)}`;
  }
  function todayIST() {
    return new Date(Date.now() + 330 * 6e4).toISOString().slice(0, 10);
  }

  // apps-script/src/model.ts
  var DEFAULT_SHEETS = {
    orders: { url: "", tab: "" },
    calls: { url: "", tab: "Order_confirmation_call" },
    warehouse: { url: "", tab: "Website" }
  };
  var sheetsSetting = () => getSetting("sheets", DEFAULT_SHEETS);
  var ORDER_COLS = [
    "Name",
    "Email",
    "Financial Status",
    "Fulfillment Status",
    "Subtotal",
    "Shipping",
    "Total",
    "Discount Code",
    "Discount Amount",
    "Created at",
    "Lineitem quantity",
    "Lineitem name",
    "Lineitem price",
    "Lineitem sku",
    "Billing Name",
    "Billing City",
    "Billing Province Name",
    "Billing Phone",
    "Shipping Name",
    "Shipping City",
    "Shipping Zip",
    "Shipping Province",
    "Shipping Province Name",
    "Shipping Phone",
    "Cancelled at",
    "Payment Method",
    "Vendor",
    "Id",
    "Tags",
    "Source",
    "Phone"
  ];
  var CALL_COLS = [
    "S.NO",
    "Calling_Date",
    "Order Id",
    "Customer Name",
    "Mobile No.",
    "Email Id",
    "Platform",
    "Reason to call",
    "Call Attempts",
    "Customer Response",
    "Call Done by",
    "Action on Order",
    "REMARKS",
    "Ticked ID",
    "Status"
  ];
  var WH_COLS = [
    "F",
    "ORDER ID",
    "CS_Order Action_Status",
    "QTY",
    "Processed_By",
    "Order Process Status",
    "Packed By",
    "Logistic Partner",
    "Remark",
    "Shipping Charges",
    "Processed Date"
  ];
  var istDate = (iso) => new Date(new Date(iso).getTime() + 330 * 6e4).toISOString().slice(0, 10);
  function buildStatus(orders, calls, warehouse) {
    const byOrder = /* @__PURE__ */ new Map();
    for (const c of calls) {
      const l = byOrder.get(c.order_no);
      if (l) l.push(c);
      else byOrder.set(c.order_no, [c]);
    }
    const wh = new Map(warehouse.map((w) => [w.order_no, w]));
    return orders.map((o) => {
      var _a, _b, _c, _d, _e, _f, _g, _h, _i, _j, _k, _l, _m, _n;
      const list = (_a = byOrder.get(o.order_no)) != null ? _a : [];
      const cod = list.filter((c) => !c.reason || /cod/i.test(c.reason)).sort((a, b) => {
        var _a2, _b2;
        return ((_a2 = b.call_date) != null ? _a2 : "").localeCompare((_b2 = a.call_date) != null ? _b2 : "") || b.sheet_row - a.sheet_row;
      });
      const lc = cod[0];
      const w = wh.get(o.order_no);
      const act = (_b = lc == null ? void 0 : lc.action) != null ? _b : "";
      const callStage = o.payment_type !== "COD" ? "Not needed (prepaid)" : /^processed/i.test(act) ? "Confirmed" : /^cancel/i.test(act) ? "Cancelled" : /^under review/i.test(act) ? "Under Review" : act ? "Other: " + act : (w == null ? void 0 : w.status) === "Packed" ? "Confirmed" : "Not called yet";
      const stage = o.cancelled_at || /^cancel/i.test(act) || (w == null ? void 0 : w.status) === "Cancelled" ? "Cancelled" : (w == null ? void 0 : w.status) === "Packed" ? "Packed" : (w == null ? void 0 : w.status) === "On Hold" ? "On Hold" : o.payment_type === "COD" && !/^processed/i.test(act) ? /^under review/i.test(act) ? "Under Review" : "Not called yet" : "Ready to pack";
      return {
        ...o,
        order_date: istDate(o.created_at),
        last_call_date: (_c = lc == null ? void 0 : lc.call_date) != null ? _c : null,
        last_call_agent: (_d = lc == null ? void 0 : lc.agent) != null ? _d : null,
        last_call_action: (_e = lc == null ? void 0 : lc.action) != null ? _e : null,
        last_call_attempt: (_f = lc == null ? void 0 : lc.attempt) != null ? _f : null,
        last_call_response: (_g = lc == null ? void 0 : lc.customer_response) != null ? _g : null,
        call_count: list.length,
        warehouse_status: (_h = w == null ? void 0 : w.status) != null ? _h : null,
        pack_date: (_i = w == null ? void 0 : w.pack_date) != null ? _i : null,
        processed_by: (_j = w == null ? void 0 : w.processed_by) != null ? _j : null,
        packed_by: (_k = w == null ? void 0 : w.packed_by) != null ? _k : null,
        courier: (_l = w == null ? void 0 : w.courier) != null ? _l : null,
        issue_reason: (_m = w == null ? void 0 : w.issue_reason) != null ? _m : null,
        warehouse_remark: (_n = w == null ? void 0 : w.remark) != null ? _n : null,
        call_stage: callStage,
        stage
      };
    });
  }
  var SNAP_TAB = "_snapshot";
  var ORDERS_TAB = "Orders (live copy)";
  var CHUNK = 45e3;
  var dataAt = () => {
    var _a;
    return (_a = props().getProperty("SNAPSHOT_AT")) != null ? _a : "";
  };
  function loadModel() {
    return cachedBig("model", 600, () => {
      var _a;
      return (_a = readSnapshot()) != null ? _a : refreshSnapshot();
    });
  }
  function pack(list) {
    const k = list.length ? Object.keys(list[0]) : [];
    return { k, v: list.map((o) => k.map((x) => {
      var _a;
      return (_a = o[x]) != null ? _a : null;
    })) };
  }
  function unpack(p) {
    return p.v.map((r) => {
      const o = {};
      p.k.forEach((x, i) => {
        o[x] = r[i];
      });
      return o;
    });
  }
  function packModel(m) {
    return { status: pack(m.status), items: pack(m.items), calls: pack(m.calls), warehouse: pack(m.warehouse) };
  }
  function unpackModel(p) {
    const status2 = unpack(p.status);
    return { status: status2, orders: status2, items: unpack(p.items), calls: unpack(p.calls), warehouse: unpack(p.warehouse) };
  }
  function readSnapshot() {
    var _a;
    const at = dataAt();
    const n = Number((_a = props().getProperty("SNAPSHOT_N")) != null ? _a : 0);
    if (!at || !n) return null;
    const sh = dataBook().getSheetByName(SNAP_TAB);
    if (!sh || sh.getLastRow() < n) return null;
    try {
      const text = sh.getRange(1, 1, n, 1).getValues().map((r) => String(r[0]).slice(1)).join("");
      return unpackModel(JSON.parse(text));
    } catch {
      return null;
    }
  }
  function writeSnapshot(m) {
    var _a;
    const book = dataBook();
    const sh = (_a = book.getSheetByName(SNAP_TAB)) != null ? _a : book.insertSheet(SNAP_TAB);
    const text = JSON.stringify(packModel(m));
    const rows = [];
    for (let i = 0; i < text.length; i += CHUNK) rows.push(["x" + text.slice(i, i + CHUNK)]);
    const old = sh.getLastRow();
    if (old > rows.length) sh.getRange(rows.length + 1, 1, old - rows.length, 1).clearContent();
    if (rows.length) sh.getRange(1, 1, rows.length, 1).setValues(rows);
    try {
      sh.hideSheet();
    } catch {
    }
    props().setProperties({ SNAPSHOT_AT: (/* @__PURE__ */ new Date()).toISOString(), SNAPSHOT_N: String(rows.length) });
  }
  var ORDER_TAB_COLS = [
    ["Order", "order_no"],
    ["Date", "order_date"],
    ["Customer", "customer_name"],
    ["Phone", "phone"],
    ["City", "city"],
    ["State", "state"],
    ["Pincode", "pincode"],
    ["Payment", "payment_type"],
    ["Total", "total"],
    ["Stage", "stage"],
    ["Call stage", "call_stage"],
    ["Calls", "call_count"],
    ["Last call by", "last_call_agent"],
    ["Last call result", "last_call_action"],
    ["Warehouse", "warehouse_status"],
    ["Courier", "courier"],
    ["Packed by", "packed_by"],
    ["Pack date", "pack_date"],
    ["Cancelled at", "cancelled_at"]
  ];
  function writeOrdersTab(m) {
    var _a;
    const book = dataBook();
    const sh = (_a = book.getSheetByName(ORDERS_TAB)) != null ? _a : book.insertSheet(ORDERS_TAB);
    const rows = [...m.status].sort((a, b) => b.created_at.localeCompare(a.created_at)).map((o) => ORDER_TAB_COLS.map(([, k]) => {
      var _a2;
      return (_a2 = o[k]) != null ? _a2 : "";
    }));
    sh.clearContents();
    sh.getRange(1, 1, 1, ORDER_TAB_COLS.length).setValues([ORDER_TAB_COLS.map(([h]) => h)]).setFontWeight("bold");
    sh.setFrozenRows(1);
    if (rows.length) sh.getRange(2, 1, rows.length, ORDER_TAB_COLS.length).setValues(rows);
  }
  function refreshSnapshot() {
    const m = readModel();
    writeSnapshot(m);
    try {
      writeOrdersTab(m);
    } catch (e) {
      console.error(e);
    }
    return m;
  }
  function patchModel(change) {
    const m = loadModel();
    change(m);
    m.status = buildStatus(m.orders, m.calls, m.warehouse);
    writeSnapshot(m);
  }
  function readModel() {
    const sh = sheetsSetting();
    const o = readRows(openTab(sh.orders.url, sh.orders.tab, "master (Shopify) sheet"), "Name", ORDER_COLS);
    const c = sh.calls.url ? readRows(openTab(sh.calls.url, sh.calls.tab, "call sheet"), "Order Id", CALL_COLS) : { rows: [] };
    const w = sh.warehouse.url ? readRows(openTab(sh.warehouse.url, sh.warehouse.tab, "warehouse sheet"), "ORDER ID", WH_COLS) : { rows: [] };
    const { orders, items } = mapOrders(o.rows);
    const calls = mapCalls(c.rows);
    const warehouse = mapWarehouse(w.rows);
    return { orders, items, calls, warehouse, status: buildStatus(orders, calls, warehouse) };
  }
  var count = (a, f) => a.reduce((n, x) => n + (f(x) ? 1 : 0), 0);
  var sum = (a, f) => a.reduce((n, x) => n + (Number(f(x)) || 0), 0);
  function groupBy(a, key) {
    const m = /* @__PURE__ */ new Map();
    for (const x of a) {
      const k = key(x);
      const l = m.get(k);
      if (l) l.push(x);
      else m.set(k, [x]);
    }
    return m;
  }
  var nameOr = (v, dflt) => v && v.trim() ? titleCase(v.trim()) : dflt;
  function summary(m, from, to, payment) {
    const f = m.status.filter((o) => o.order_date >= from && o.order_date <= to && (!payment || o.payment_type === payment));
    const c = m.calls.filter((x) => x.call_date && x.call_date >= from && x.call_date <= to);
    const cod = (o) => o.payment_type === "COD";
    const kpis = {
      total_orders: f.length,
      total_value: sum(f, (o) => o.total),
      cod: count(f, cod),
      cod_value: sum(f.filter(cod), (o) => o.total),
      prepaid: count(f, (o) => o.payment_type === "Prepaid"),
      prepaid_value: sum(f.filter((o) => o.payment_type === "Prepaid"), (o) => o.total),
      cod_confirmed: count(f, (o) => cod(o) && o.call_stage === "Confirmed"),
      cod_cancelled: count(f, (o) => cod(o) && o.call_stage === "Cancelled"),
      cod_under_review: count(f, (o) => cod(o) && o.call_stage === "Under Review"),
      cod_not_called: count(f, (o) => cod(o) && o.call_stage === "Not called yet"),
      packed: count(f, (o) => o.stage === "Packed"),
      packed_cod: count(f, (o) => o.stage === "Packed" && cod(o)),
      packed_prepaid: count(f, (o) => o.stage === "Packed" && o.payment_type === "Prepaid"),
      ready_to_pack: count(f, (o) => o.stage === "Ready to pack"),
      on_hold: count(f, (o) => o.stage === "On Hold"),
      cancelled: count(f, (o) => o.stage === "Cancelled")
    };
    const desc = (a, k) => a.sort((x, y) => k(y) - k(x));
    const daily = [...groupBy(f, (o) => o.order_date)].sort(([a], [b]) => a.localeCompare(b)).map(([day, l]) => ({
      day,
      cod: count(l, cod),
      prepaid: count(l, (o) => o.payment_type === "Prepaid"),
      packed: count(l, (o) => o.stage === "Packed"),
      remaining: count(l, (o) => ["Not called yet", "Under Review", "Ready to pack", "On Hold"].includes(o.stage))
    }));
    const packedRows = f.filter((o) => o.stage === "Packed");
    const ordersOf = new Set(f.map((o) => o.order_no));
    const itemGroups = groupBy(m.items.filter((i) => ordersOf.has(i.order_no)), (i) => i.name && i.name.trim() || i.sku || "");
    return {
      kpis,
      daily,
      stages: desc([...groupBy(f, (o) => o.stage)].map(([stage, l]) => ({ stage, n: l.length })), (x) => x.n),
      agents: desc([...groupBy(c, (x) => nameOr(x.agent, "Unknown"))].map(([agent, l]) => ({
        agent,
        calls: l.length,
        orders: new Set(l.map((x) => x.order_no)).size,
        confirmed: count(l, (x) => {
          var _a;
          return /^processed/i.test((_a = x.action) != null ? _a : "");
        }),
        cancelled: count(l, (x) => {
          var _a;
          return /^cancel/i.test((_a = x.action) != null ? _a : "");
        }),
        under_review: count(l, (x) => {
          var _a;
          return /^under review/i.test((_a = x.action) != null ? _a : "");
        })
      })), (x) => x.calls),
      packers: desc([...groupBy(packedRows, (o) => nameOr(o.packed_by, "Unknown"))].map(([packed_by, l]) => ({ packed_by, packed: l.length })), (x) => x.packed),
      couriers: desc([...groupBy(packedRows, (o) => o.courier || "Not set")].map(([courier, l]) => ({ courier, n: l.length, cod: count(l, cod) })), (x) => x.n),
      hold_reasons: desc([...groupBy(f.filter((o) => o.stage === "On Hold"), (o) => o.issue_reason || o.warehouse_remark || "No reason given")].map(([reason, l]) => ({ reason, n: l.length })), (x) => x.n),
      states: desc([...groupBy(f, (o) => nameOr(o.state, "Unknown"))].map(([state, l]) => ({ state, n: l.length, cod: count(l, cod), cancelled: count(l, (o) => o.call_stage === "Cancelled") })), (x) => x.n).slice(0, 15),
      products: desc([...itemGroups].filter(([k]) => k).map(([product, l]) => ({ product, qty: sum(l, (i) => i.quantity), orders: new Set(l.map((i) => i.order_no)).size })), (x) => x.qty).slice(0, 15)
    };
  }
  function dataIssues(m, limit = 500) {
    const orderSet = new Set(m.orders.map((o) => o.order_no));
    const list = (rows) => ({ n: rows.length, rows: rows.slice(0, limit) });
    const byDesc = (a, k) => a.sort((x, y) => {
      var _a, _b;
      return ((_a = k(y)) != null ? _a : "").localeCompare((_b = k(x)) != null ? _b : "");
    });
    const callsBy = groupBy(m.calls, (c) => c.order_no);
    const twoHoursAgo = new Date(Date.now() - 48 * 36e5).toISOString();
    const conflicting = [...callsBy].filter(([, l]) => l.some((c) => {
      var _a;
      return /^processed/i.test((_a = c.action) != null ? _a : "");
    }) && l.some((c) => {
      var _a;
      return /^cancel/i.test((_a = c.action) != null ? _a : "");
    })).map(([order_no, l]) => ({
      order_no,
      actions: [...new Set(l.map((c) => c.action))].join(" / "),
      calls: l.length,
      agents: [...new Set(l.map((c) => c.agent).filter(Boolean))].join(", "),
      last_call: l.map((c) => {
        var _a;
        return (_a = c.call_date) != null ? _a : "";
      }).sort().pop() || null
    }));
    const dupCalls = [...groupBy(m.calls, (c) => `${c.order_no}|${c.attempt}|${c.call_date}`)].filter(([, l]) => l.length > 1).map(([, l]) => ({
      order_no: l[0].order_no,
      attempt: l[0].attempt,
      call_date: l[0].call_date,
      times: l.length,
      agents: [...new Set(l.map((c) => c.agent).filter(Boolean))].join(", "),
      sheet_rows: l.map((c) => c.sheet_row).sort((a, b) => a - b).join(", ")
    }));
    const sameDay = [...groupBy(m.orders.filter((o) => o.phone && !o.cancelled_at), (o) => `${o.phone}|${istDate(o.created_at)}`)].filter(([, l]) => l.length > 1).map(([k, l]) => ({
      phone: l[0].phone,
      day: k.split("|")[1],
      orders: l.length,
      order_nos: l.sort((a, b) => a.created_at.localeCompare(b.created_at)).map((o) => o.order_no).join(", "),
      customer_name: l[0].customer_name
    }));
    return {
      cancelled_packed: list(byDesc(m.status.filter((o) => {
        var _a;
        return o.warehouse_status === "Packed" && (o.cancelled_at || /^cancel/i.test((_a = o.last_call_action) != null ? _a : ""));
      }), (o) => o.created_at)),
      conflicting_calls: list(byDesc(conflicting, (x) => x.last_call)),
      cod_packed_no_call: list(byDesc(m.status.filter((o) => o.payment_type === "COD" && o.warehouse_status === "Packed" && o.call_count === 0), (o) => o.created_at)),
      waiting_long: list(m.status.filter((o) => o.payment_type === "COD" && ["Not called yet", "Under Review"].includes(o.call_stage) && o.stage !== "Cancelled" && o.created_at < twoHoursAgo).sort((a, b) => a.created_at.localeCompare(b.created_at))),
      calls_unknown_order: list(byDesc(m.calls.filter((c) => !orderSet.has(c.order_no)), (c) => c.call_date)),
      warehouse_unknown_order: list(byDesc(m.warehouse.filter((w) => !orderSet.has(w.order_no)).map((w) => ({ ...w })), (w) => w.pack_date)),
      duplicate_calls: list(byDesc(dupCalls, (x) => x.call_date)),
      repeat_customer_same_day: list(byDesc(sameDay, (x) => x.day))
    };
  }

  // apps-script/src/brand.ts
  var DEFAULT_NAME = "Order Dashboard";
  var IMG = /^data:image\/(png|jpeg|webp|gif|x-icon|vnd\.microsoft\.icon);base64,[A-Za-z0-9+/=]+$/;
  var MAX = 45e3;
  function branding() {
    return {
      name: getSetting("brand_name", { v: "" }).v || DEFAULT_NAME,
      logo: getSetting("brand_logo", { v: "" }).v,
      favicon: getSetting("brand_favicon", { v: "" }).v
    };
  }
  function saveBranding(u, b) {
    need(u, "settings");
    const name = s(b, "name").slice(0, 40);
    setSetting("brand_name", { v: name }, u.display_name);
    for (const k of ["logo", "favicon"]) {
      if (on(b, `clear_${k}`)) {
        setSetting(`brand_${k}`, { v: "" }, u.display_name);
        continue;
      }
      const img = s(b, k);
      if (!img) continue;
      if (!IMG.test(img)) fail(`The ${k} must be a PNG, JPG, WEBP, GIF or ICO picture.`);
      if (img.length > MAX) fail(`The ${k} picture is too big. Use a smaller picture.`);
      setSetting(`brand_${k}`, { v: img }, u.display_name);
    }
    return { message: "Saved. Everyone sees the new name and pictures the next time a page loads.", branding: branding() };
  }

  // shared/linked.ts
  var FIELDS = [
    ["order_no", "Order ID", "Cleaned to #OD-12345, used to link the row to the order"],
    ["phone", "Phone", "Cleaned to 10 digits (no +91, spaces or dashes)"],
    ["person", "Customer or person name", "Extra spaces removed, consistent capitals"],
    ["date", "Date", "Used for the date filter and the per-day chart"],
    ["amount", "Amount", "Added up in totals and charts"],
    ["status", "Status", "Filter and chart by status"],
    ["category", "Category", "A second filter and chart, e.g. reason, courier, agent"]
  ];
  var UNIQUE_RULES = [
    ["order_no", "Order ID (one row per order)"],
    ["order_phone", "Order ID + phone"],
    ["phone", "Phone (one row per customer)"],
    ["none", "No rule (allow repeats)"]
  ];
  function label(v) {
    const s2 = str(v);
    if (!s2) return null;
    return s2 === s2.toUpperCase() || s2 === s2.toLowerCase() ? titleCase(s2) : s2;
  }
  function dupKey(rule, orderNo, phone) {
    if (rule === "order_no") return orderNo;
    if (rule === "phone") return phone;
    if (rule === "order_phone") return orderNo && phone ? `${orderNo}|${phone}` : null;
    return null;
  }
  function derive(data, m, rule) {
    const get = (f) => m[f] ? data[m[f]] : void 0;
    const order_no = m.order_no ? normOrderNo(get("order_no")) : null;
    const phone = m.phone ? normPhone(get("phone")) : null;
    return {
      order_no,
      phone,
      person: m.person ? customerName(get("person")) : null,
      row_date: m.date ? parseDate(get("date")) : null,
      amount: m.amount ? num(get("amount")) : null,
      status: m.status ? label(get("status")) : null,
      category: m.category ? label(get("category")) : null,
      dup_key: dupKey(rule != null ? rule : "none", order_no, phone)
    };
  }
  function guessMapping(headers) {
    const find = (re, not) => headers.find((h) => re.test(h) && !(not && not.test(h)));
    const m = {
      order_no: find(/order.?(id|no|number|#)|^order$/i),
      phone: find(/phone|mobile|contact.?no|whats.?app/i),
      person: find(/customer.?name|client.?name|^customer$|full.?name|billing name|shipping name/i),
      date: find(/date|created|^day$/i, /update|modified/i),
      amount: find(/amount|total|price|value|charges?|cod.?amt/i, /qty|quantity/i),
      status: find(/status|action|outcome|result/i),
      category: find(/reason|courier|logistic|partner|agent|done.?by|category|type|platform/i)
    };
    for (const k of Object.keys(m)) if (!m[k]) delete m[k];
    return m;
  }
  function cleanEntry(header, value, m) {
    var _a, _b, _c, _d;
    const v = str(value);
    if (!v) return "";
    if (header === m.order_no) return (_a = normOrderNo(v)) != null ? _a : v;
    if (header === m.phone) return (_b = normPhone(v)) != null ? _b : v;
    if (header === m.person) return (_c = customerName(v)) != null ? _c : v;
    if (header === m.status || header === m.category) return (_d = label(v)) != null ? _d : v;
    return v;
  }
  function parseChoices(text) {
    return [...new Set(text.split(/[\n,]/).map((s2) => str(s2)).filter(Boolean))].slice(0, 100);
  }

  // shared/issues.ts
  var ISSUES = [
    {
      key: "cancelled_packed",
      title: "Cancelled but packed",
      why: "Cancelled in Shopify or on the confirmation call, yet marked packed by the warehouse.",
      fix: "Stop the shipment or correct the status. The dashboard now refuses to mark a cancelled order as packed.",
      cols: [["order_no", "Order"], ["created_at", "Placed"], ["customer_name", "Customer"], ["phone", "Phone"], ["payment_type", "Payment"], ["last_call_action", "Call outcome"], ["cancelled_at", "Cancelled in Shopify"]]
    },
    {
      key: "conflicting_calls",
      title: "Both confirmed and cancelled on calls",
      why: "The same order has one call marked Processed and another marked Cancel.",
      fix: "Check with the customer which one is right. The latest call decides the order’s stage.",
      cols: [["order_no", "Order"], ["actions", "Call outcomes"], ["calls", "Calls"], ["agents", "By"], ["last_call", "Last call"]]
    },
    {
      key: "cod_packed_no_call",
      title: "COD packed without a confirmation call",
      why: "Cash-on-delivery orders that were packed but have no call logged.",
      fix: "Log the call (or confirm the team’s rule for skipping it).",
      cols: [["order_no", "Order"], ["created_at", "Placed"], ["customer_name", "Customer"], ["phone", "Phone"], ["total", "Amount"], ["pack_date", "Packed on"], ["packed_by", "Packed by"]]
    },
    {
      key: "waiting_long",
      title: "COD orders waiting over 48 hours",
      why: "Not called yet or still under review two days after the order was placed.",
      fix: "Call them first: these are the orders most likely to be refused at the door.",
      cols: [["order_no", "Order"], ["created_at", "Placed"], ["customer_name", "Customer"], ["phone", "Phone"], ["total", "Amount"], ["call_stage", "Stage"]]
    },
    {
      key: "duplicate_calls",
      title: "Same call logged twice",
      why: "Rows in the call sheet with the same order, attempt and date.",
      fix: "Delete the extra rows in the call sheet. New calls from the dashboard can no longer be logged twice.",
      cols: [["order_no", "Order"], ["attempt", "Attempt"], ["call_date", "Date"], ["times", "Times"], ["agents", "By"], ["sheet_rows", "Call sheet rows"]]
    },
    {
      key: "calls_unknown_order",
      title: "Calls with an order ID that doesn’t exist",
      why: "Usually a typo in the order ID in the call sheet (missing digits, a phone number in the ID column).",
      fix: "Correct the order ID in the call sheet at the row shown.",
      cols: [["order_no", "Order ID as typed (cleaned)"], ["call_date", "Date"], ["customer_name", "Customer"], ["phone", "Phone"], ["agent", "By"], ["action", "Outcome"], ["sheet_row", "Call sheet row"]]
    },
    {
      key: "warehouse_unknown_order",
      title: "Warehouse rows with an order ID that doesn’t exist",
      why: "A typo in the warehouse sheet’s ORDER ID column.",
      fix: "Correct the order ID in the warehouse sheet at the row shown.",
      cols: [["order_no", "Order ID (cleaned)"], ["status", "Status"], ["pack_date", "Pack date"], ["packed_by", "Packed by"], ["sheet_row", "Warehouse sheet row"]]
    },
    {
      key: "repeat_customer_same_day",
      title: "Same phone, several orders on one day",
      why: "Often a customer placing the same order twice. Sometimes genuine.",
      fix: "Call the customer and cancel the extra order if it is a repeat.",
      cols: [["day", "Day"], ["phone", "Phone"], ["customer_name", "Customer"], ["orders", "Orders"], ["order_nos", "Order IDs"]]
    }
  ];
  function fmtCell(k, v) {
    if (v === null || v === void 0 || v === "") return "";
    if (/(_at)$/.test(k)) return new Date(String(v)).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "2-digit", hour: "2-digit", minute: "2-digit" });
    if (k === "total") return "₹" + Math.round(Number(v)).toLocaleString("en-IN");
    return String(v);
  }

  // apps-script/src/csv.ts
  var csvCell = (v) => {
    if (v === null || v === void 0) return "";
    let s2 = typeof v === "object" ? JSON.stringify(v) : String(v);
    if (/^[=+\-@]/.test(s2)) s2 = "'" + s2;
    return /[",\r\n]/.test(s2) ? `"${s2.replace(/"/g, '""')}"` : s2;
  };
  function csv(name, header, rows) {
    const text = "\uFEFF" + [header.map(csvCell).join(","), ...rows.map((r) => r.map(csvCell).join(","))].join("\r\n");
    return { file: { name: name.replace(/[^\w.\-]+/g, "_"), type: "text/csv;charset=utf-8", text } };
  }

  // apps-script/src/sheets.ts
  var COLS2 = ["id", "name", "url", "tab", "header_row", "mapping", "view", "active", "created_by", "created_at"];
  var linkedTab = () => tab("Connected sheets", COLS2);
  var json = (v, d) => {
    try {
      return v ? JSON.parse(String(v)) : d;
    } catch {
      return d;
    }
  };
  function listRaw() {
    return readTab(linkedTab()).filter((r) => r.id !== "" && r.id != null).map((r) => {
      var _a, _b;
      return {
        _row: Number(r._row),
        sheet: {
          id: Number(r.id),
          name: String(r.name),
          url: String(r.url),
          spreadsheet_id: sheetId(String(r.url)),
          tab: String(r.tab),
          header_row: Number(r.header_row) || null,
          headers: [],
          mapping: json(r.mapping, {}),
          view: json(r.view, {}),
          active: r.active === true || String(r.active).toUpperCase() === "TRUE",
          row_count: 0,
          last_sync_at: null,
          last_error: null,
          created_by: String((_a = r.created_by) != null ? _a : ""),
          created_at: String((_b = r.created_at) != null ? _b : "")
        }
      };
    });
  }
  function getLinked(id) {
    var _a;
    return (_a = listRaw().find((x) => x.sheet.id === id)) != null ? _a : fail("That sheet was removed from the dashboard.");
  }
  function columnLetter(n) {
    let s2 = "";
    while (n > 0) {
      const m = (n - 1) % 26;
      s2 = String.fromCharCode(65 + m) + s2;
      n = Math.floor((n - 1) / 26);
    }
    return s2;
  }
  function readLinked(sh) {
    var _a, _b;
    let ss;
    try {
      ss = SpreadsheetApp.openById(sh.spreadsheet_id);
    } catch {
      return fail(`Can't open "${sh.name}". Share it with the Google account that runs the dashboard script.`);
    }
    const sheet = (_a = ss.getSheetByName(sh.tab)) != null ? _a : fail(`Tab "${sh.tab}" not found in "${sh.name}". Check the tab name in setup.`);
    const width = Math.max(1, sheet.getLastColumn());
    const last = sheet.getLastRow();
    const all = last ? sheet.getRange(1, 1, last, width).getDisplayValues() : [];
    let r = sh.header_row ? sh.header_row - 1 : all.slice(0, 10).findIndex((row) => row.filter((x) => String(x).trim()).length >= 2);
    if (r < 0) r = 0;
    const seen = {};
    const headers = ((_b = all[r]) != null ? _b : []).map((h, c) => {
      let k = String(h).replace(/\s+/g, " ").trim() || `Column ${columnLetter(c + 1)}`;
      if (seen[k]) {
        seen[k]++;
        k = `${k} (${seen[k]})`;
      } else seen[k] = 1;
      return k;
    });
    const rows = [];
    all.slice(r + 1).forEach((v, i) => {
      if (!v.some((x) => String(x).trim())) return;
      const data = {};
      headers.forEach((h, c) => {
        data[h] = v[c];
      });
      rows.push({ row_no: r + 2 + i, data, ...derive(data, sh.mapping, sh.view.unique_by) });
    });
    return { headers, headerRow: r + 1, rows, sheet };
  }
  function readFilter(p) {
    const get = (k) => {
      var _a;
      return String((_a = p[k]) != null ? _a : "").trim();
    };
    const day = (x) => /^\d{4}-\d{2}-\d{2}$/.test(x) ? x : null;
    return { from: day(get("from")), to: day(get("to")), q: get("q").slice(0, 100).toLowerCase() || null, status: get("status") || null, category: get("category") || null, repeats: get("tab") === "repeats" };
  }
  function repeatKeys(rows) {
    var _a;
    const n = /* @__PURE__ */ new Map();
    for (const r of rows) if (r.dup_key) n.set(r.dup_key, ((_a = n.get(r.dup_key)) != null ? _a : 0) + 1);
    return new Set([...n].filter(([, c]) => c > 1).map(([k]) => k));
  }
  function applyFilter(rows, f, rep) {
    return rows.filter((r) => {
      var _a, _b;
      return (!f.from || r.row_date && r.row_date >= f.from) && (!f.to || r.row_date && r.row_date <= f.to) && (!f.q || JSON.stringify(r.data).toLowerCase().includes(f.q)) && (!f.status || ((_a = r.status) != null ? _a : "Blank") === f.status) && (!f.category || ((_b = r.category) != null ? _b : "Blank") === f.category) && (!rep || r.dup_key && rep.has(r.dup_key));
    });
  }
  function summarize(f, all, group) {
    var _a, _b;
    const rep = repeatKeys(f);
    const tally = (key) => {
      var _a2, _b2;
      const m = /* @__PURE__ */ new Map();
      for (const r of f) {
        const k = key(r);
        const x = (_a2 = m.get(k)) != null ? _a2 : { k, n: 0, amount: 0 };
        x.n++;
        x.amount += (_b2 = r.amount) != null ? _b2 : 0;
        m.set(k, x);
      }
      return [...m.values()].sort((a, b) => b.n - a.n).slice(0, 20);
    };
    const daily = /* @__PURE__ */ new Map();
    for (const r of f) if (r.row_date) {
      const x = (_a = daily.get(r.row_date)) != null ? _a : { day: r.row_date, n: 0, amount: 0 };
      x.n++;
      x.amount += (_b = r.amount) != null ? _b : 0;
      daily.set(r.row_date, x);
    }
    void all;
    return {
      total: f.length,
      orders: new Set(f.map((r) => r.order_no).filter(Boolean)).size,
      people: new Set(f.map((r) => r.phone).filter(Boolean)).size,
      amount: f.reduce((a, r) => {
        var _a2;
        return a + ((_a2 = r.amount) != null ? _a2 : 0);
      }, 0),
      dup_keys: rep.size,
      dup_rows: f.filter((r) => r.dup_key && rep.has(r.dup_key)).length,
      no_order: f.filter((r) => !r.order_no).length,
      by_status: tally((r) => {
        var _a2;
        return (_a2 = r.status) != null ? _a2 : "Blank";
      }),
      by_category: tally((r) => {
        var _a2;
        return (_a2 = r.category) != null ? _a2 : "Blank";
      }),
      by_group: group ? tally((r) => {
        var _a2;
        const v = String((_a2 = r.data[group]) != null ? _a2 : "").trim();
        return v ? v.charAt(0).toUpperCase() + v.slice(1).toLowerCase() : "Blank";
      }) : [],
      daily: [...daily.values()].sort((a, b) => a.day.localeCompare(b.day))
    };
  }
  function sheetsList(u) {
    need(u, "sheets");
    const list = listRaw().map((x) => x.sheet).filter((l) => l.active || can(u, "settings"));
    for (const l of list) {
      try {
        const info = cached(`linkinfo:${l.id}`, 300, () => {
          const r = readLinked(l);
          return { n: r.rows.length, at: (/* @__PURE__ */ new Date()).toISOString() };
        });
        l.row_count = info.n;
        l.last_sync_at = info.at;
      } catch (e) {
        l.last_error = e.message;
      }
    }
    return { sheets: list, fields: FIELDS };
  }
  var PAGE = 100;
  function sheetView(u, b) {
    var _a;
    need(u, "sheets");
    const { sheet } = getLinked(Number(b.id));
    if (!sheet.active && !can(u, "settings")) fail("This sheet is paused.");
    const p = (_a = b.params) != null ? _a : {};
    const f = readFilter(p);
    const page = Math.max(1, Number(p.page) || 1);
    const r = readLinked(sheet);
    sheet.headers = r.headers;
    sheet.row_count = r.rows.length;
    sheet.last_sync_at = (/* @__PURE__ */ new Date()).toISOString();
    const base = applyFilter(r.rows, { ...f, repeats: false }, null);
    const rep = f.repeats ? repeatKeys(r.rows) : null;
    let rows = rep ? applyFilter(r.rows, f, rep) : base;
    rows = f.repeats ? rows.sort((a, c) => {
      var _a2, _b;
      return ((_a2 = a.dup_key) != null ? _a2 : "").localeCompare((_b = c.dup_key) != null ? _b : "") || a.row_no - c.row_no;
    }) : rows.slice().sort((a, c) => c.row_no - a.row_no);
    return {
      sheet,
      page,
      pageSize: PAGE,
      summary: summarize(base, r.rows, sheet.view.group_by),
      count: rows.length,
      fields: FIELDS,
      rows: rows.slice((page - 1) * PAGE, page * PAGE).map((x) => ({ id: x.row_no, row_no: x.row_no, data: x.data, order_no: x.order_no, dup_key: x.dup_key, sheet_dirty: false, created_by: null }))
    };
  }
  function sheetSetup(u, b) {
    need(u, "settings");
    const { sheet } = getLinked(Number(b.id));
    try {
      const r = readLinked(sheet);
      sheet.headers = r.headers;
      sheet.row_count = r.rows.length;
      sheet.last_sync_at = (/* @__PURE__ */ new Date()).toISOString();
    } catch (e) {
      sheet.last_error = e.message;
    }
    const firstSetup = !Object.keys(sheet.mapping).length;
    return { sheet, firstSetup, mapping: firstSetup ? guessMapping(sheet.headers) : sheet.mapping, fields: FIELDS, uniqueRules: UNIQUE_RULES };
  }
  function sheetAdd(u, b) {
    need(u, "settings");
    const url = s(b, "url");
    const tabName = s(b, "tab");
    const id = sheetId(url);
    if (!id) fail("That doesn't look like a Google Sheets link. Copy it from the browser address bar.");
    if (!tabName) fail("Type the tab name (shown at the bottom of the sheet).");
    const list = listRaw();
    const dup = list.find((x) => x.sheet.spreadsheet_id === id && x.sheet.tab === tabName);
    if (dup) fail(`This tab is already connected as "${dup.sheet.name}".`);
    let ss;
    try {
      ss = SpreadsheetApp.openById(id);
    } catch {
      return fail("Can't open that sheet. Share it with the Google account that runs the dashboard script, then try again.");
    }
    if (!ss.getSheetByName(tabName)) fail(`Tab "${tabName}" not found in that sheet. Tabs there: ${ss.getSheets().map((x) => x.getName()).join(", ")}.`);
    const newId = list.reduce((m, x) => Math.max(m, x.sheet.id), 0) + 1;
    writeRow(linkedTab(), null, { id: newId, name: s(b, "name") || tabName, url, tab: tabName, header_row: "", mapping: "{}", view: JSON.stringify({ unique_by: "none", entry: false }), active: true, created_by: u.display_name, created_at: (/* @__PURE__ */ new Date()).toISOString() });
    return { id: newId, message: "Sheet connected. Check the column guesses below and save." };
  }
  function sheetSave(u, b) {
    var _a, _b;
    need(u, "settings");
    const { sheet, _row } = getLinked(Number(b.id));
    const headers = readLinked(sheet).headers;
    const col = (v) => headers.includes(v) ? v : void 0;
    const mapping = {};
    for (const [f] of FIELDS) {
      const v = col(s(b, `map_${f}`));
      if (v) mapping[f] = v;
    }
    const unique = (_b = (_a = UNIQUE_RULES.find(([k]) => k === s(b, "unique_by"))) == null ? void 0 : _a[0]) != null ? _b : "none";
    if ((unique === "order_no" || unique === "order_phone") && !mapping.order_no) fail("To stop duplicate order IDs, first pick which column holds the order ID.");
    if ((unique === "phone" || unique === "order_phone") && !mapping.phone) fail("To stop duplicate phone numbers, first pick which column holds the phone.");
    const choices = {};
    for (const h of headers) {
      const c = parseChoices(s(b, `choices_${h}`));
      if (c.length) choices[h] = c;
    }
    const view = {
      columns: headers.filter((h) => on(b, `show_${h}`)),
      group_by: col(s(b, "group_by")),
      unique_by: unique,
      entry: on(b, "entry"),
      entry_columns: headers.filter((h) => on(b, `entry_${h}`)),
      required: headers.filter((h) => on(b, `req_${h}`)),
      choices
    };
    const url = s(b, "url");
    if (url && !sheetId(url)) fail("That doesn't look like a Google Sheets link.");
    writeRow(linkedTab(), _row, {
      name: s(b, "name") || sheet.name,
      url: url || sheet.url,
      tab: s(b, "tab") || sheet.tab,
      header_row: Number(s(b, "header_row")) > 0 ? Number(s(b, "header_row")) : "",
      mapping: JSON.stringify(mapping),
      view: JSON.stringify(view),
      active: on(b, "active")
    });
    bumpCache();
    return { message: "Saved." };
  }
  function sheetDelete(u, b) {
    need(u, "settings");
    if (s(b, "confirm").toLowerCase() !== "remove") fail('Type "remove" to confirm.');
    const { _row } = getLinked(Number(b.id));
    linkedTab().deleteRow(_row);
    bumpCache();
    return { message: "Sheet removed from the dashboard. Nothing was changed in the Google Sheet." };
  }
  function sheetAddRow(u, b) {
    need(u, "sheets_entry");
    const { sheet } = getLinked(Number(b.id));
    if (!sheet.view.entry) fail("Adding rows is switched off for this sheet.");
    return locked(() => {
      var _a, _b, _c, _d;
      const r = readLinked(sheet);
      const cols = (((_a = sheet.view.entry_columns) == null ? void 0 : _a.length) ? sheet.view.entry_columns : r.headers).filter((h) => r.headers.includes(h));
      const m = sheet.mapping;
      const data = {};
      for (const h of r.headers) data[h] = "";
      for (const h of cols) {
        let v = cleanEntry(h, s(b, `f_${h}`), m);
        if (h === m.date && /^\d{4}-\d{2}-\d{2}$/.test(v)) v = sheetDate(v);
        const ch = (_b = sheet.view.choices) == null ? void 0 : _b[h];
        if (v && (ch == null ? void 0 : ch.length) && !ch.includes(v)) fail(`"${v}" is not one of the choices for ${h}.`);
        data[h] = v;
      }
      for (const h of (_c = sheet.view.required) != null ? _c : []) if (cols.includes(h) && !data[h]) fail(`Fill in ${h}.`);
      if (m.order_no && data[m.order_no] && !normOrderNo(data[m.order_no])) fail(`${m.order_no} doesn't look like an order ID.`);
      if (m.date && data[m.date] && !parseDate(data[m.date])) fail(`${m.date} isn't a date the dashboard can read.`);
      const d = derive(data, m, sheet.view.unique_by);
      if (d.dup_key) {
        const hit = r.rows.find((x) => x.dup_key === d.dup_key);
        if (hit) fail(`Not added: ${(_d = d.order_no) != null ? _d : d.phone} is already in this sheet (row ${hit.row_no}).`);
      }
      const row = Math.max(r.sheet.getLastRow(), r.headerRow) + 1;
      r.sheet.getRange(row, 1, 1, r.headers.length).setValues([r.headers.map((h) => data[h])]);
      bumpCache();
      return { message: `Added to "${sheet.name}" (row ${row}).` };
    });
  }
  function sheetExport(u, b) {
    var _a;
    need(u, "sheets");
    need(u, "export");
    const { sheet } = getLinked(Number(b.id));
    const f = readFilter((_a = b.params) != null ? _a : {});
    const r = readLinked(sheet);
    const rep = repeatKeys(r.rows);
    const rows = applyFilter(r.rows, f, f.repeats ? rep : null).sort((a, c) => a.row_no - c.row_no);
    const m = sheet.mapping;
    const extra = [
      ["order_no", "Clean order ID", !!m.order_no],
      ["phone", "Clean phone", !!m.phone],
      ["person", "Clean name", !!m.person],
      ["row_date", "Clean date", !!m.date],
      ["amount", "Clean amount", !!m.amount],
      ["status", "Clean status", !!m.status],
      ["category", "Clean category", !!m.category]
    ];
    const use = extra.filter((e) => e[2]);
    return csv(
      `${sheet.name}_${todayIST()}${f.repeats ? "_repeats" : ""}.csv`,
      ["Sheet row", ...r.headers, ...use.map((e) => e[1]), "Repeat?"],
      rows.map((x) => [x.row_no, ...r.headers.map((h) => {
        var _a2;
        return (_a2 = x.data[h]) != null ? _a2 : "";
      }), ...use.map(([k]) => x[k]), x.dup_key && rep.has(x.dup_key) ? "Yes" : ""])
    );
  }
  function issues(u) {
    need(u, "sheets");
    const data = cached("issues", 120, () => dataIssues(loadModel(), 200));
    const repeats = listRaw().map((x) => x.sheet).filter((l) => l.active && l.view.unique_by && l.view.unique_by !== "none").map((l) => ({ id: l.id, name: l.name, rule: l.view.unique_by }));
    return { issues: ISSUES, data, repeats };
  }
  function issuesExport(u, b) {
    var _a;
    need(u, "sheets");
    need(u, "export");
    const issue = (_a = ISSUES.find((i) => i.key === s(b, "list"))) != null ? _a : fail("Unknown list.");
    const list = dataIssues(loadModel(), 1e5)[issue.key];
    return csv(`${issue.key}_${todayIST()}.csv`, issue.cols.map(([, l]) => l), list.rows.map((x) => issue.cols.map(([k]) => fmtCell(k, x[k]))));
  }
  function copyConnectedSheets(write) {
    const out2 = {};
    for (const { sheet } of listRaw()) {
      if (!sheet.active) continue;
      const label2 = sheet.name || sheet.tab;
      try {
        const r = readLinked(sheet);
        const extra = ["Order (clean)", "Phone (clean)", "Date (clean)", "Sheet row"];
        write(
          `${label2.replace(/[\[\]*?\/\\:]/g, " ").slice(0, 80)} (live copy)`,
          [...extra, ...r.headers],
          r.rows.map((x) => {
            var _a, _b, _c;
            return [(_a = x.order_no) != null ? _a : "", (_b = x.phone) != null ? _b : "", (_c = x.row_date) != null ? _c : "", x.row_no, ...r.headers.map((h) => x.data[h])];
          })
        );
        out2[label2] = { rows: r.rows.length, error: "" };
      } catch (e) {
        out2[label2] = { rows: 0, error: e.message };
      }
    }
    return out2;
  }

  // apps-script/src/sync.ts
  var SYNC_MINUTES = [1, 5, 10, 15, 30];
  var syncSetting = () => getSetting("sync", { on: true, minutes: 5 });
  var syncStatus = () => getSetting("syncStatus", {});
  function writeTable(name, headers, rows) {
    var _a;
    const book = dataBook();
    const sh = (_a = book.getSheetByName(name)) != null ? _a : book.insertSheet(name);
    sh.clearContents();
    if (!headers.length) return;
    sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight("bold");
    sh.setFrozenRows(1);
    if (rows.length) sh.getRange(2, 1, rows.length, headers.length).setValues(rows.map((r) => headers.map((_, i) => {
      var _a2;
      return (_a2 = r[i]) != null ? _a2 : "";
    })));
  }
  function writeCallsAndWarehouse(m) {
    writeTable(
      "Calls (live copy)",
      ["Order", "Call date", "Attempt", "Agent", "Result", "Customer response", "Customer", "Phone", "Reason", "Remarks", "Sheet row"],
      m.calls.map((c) => [c.order_no, c.call_date, c.attempt, c.agent, c.action, c.customer_response, c.customer_name, c.phone, c.reason, c.remarks, c.sheet_row])
    );
    writeTable(
      "Warehouse (live copy)",
      ["Order", "Status", "Pack date", "Processed by", "Packed by", "Courier", "Hold reason", "Remark", "Shipping charge", "Sheet row"],
      m.warehouse.map((w) => [w.order_no, w.status, w.pack_date, w.processed_by, w.packed_by, w.courier, w.issue_reason, w.remark, w.shipping_charge, w.sheet_row])
    );
  }
  function syncAll() {
    props().setProperty("SYNC_STARTED_AT", (/* @__PURE__ */ new Date()).toISOString());
    const st = {};
    const now = () => (/* @__PURE__ */ new Date()).toISOString();
    try {
      const m = refreshSnapshot();
      st["Orders"] = { at: now(), rows: m.status.length, error: "" };
      try {
        writeCallsAndWarehouse(m);
        st["Calls"] = { at: now(), rows: m.calls.length, error: "" };
        st["Warehouse"] = { at: now(), rows: m.warehouse.length, error: "" };
      } catch (e) {
        st["Calls"] = st["Warehouse"] = { at: now(), rows: 0, error: e.message };
      }
    } catch (e) {
      st["Orders"] = { at: now(), rows: 0, error: e.message };
    }
    for (const [name, r] of Object.entries(copyConnectedSheets(writeTable))) st[name] = { at: now(), ...r };
    setSetting("syncStatus", st, "automatic sync");
    props().setProperty("SYNC_FINISHED_AT", (/* @__PURE__ */ new Date()).toISOString());
    bumpCache();
    return st;
  }
  function applySyncTrigger(force = false) {
    const set = syncSetting();
    const mine = ScriptApp.getProjectTriggers().filter((t) => t.getHandlerFunction() === "refreshData");
    if (!force && (set.on ? mine.length === 1 : mine.length === 0)) return;
    mine.forEach((t) => ScriptApp.deleteTrigger(t));
    if (set.on) ScriptApp.newTrigger("refreshData").timeBased().everyMinutes(SYNC_MINUTES.includes(set.minutes) ? set.minutes : 5).create();
  }
  function saveSync(u, b) {
    need(u, "settings");
    const minutes = Number(s(b, "minutes"));
    if (!SYNC_MINUTES.includes(minutes)) fail("Pick how often to sync.");
    setSetting("sync", { on: on(b, "on"), minutes }, u.display_name);
    applySyncTrigger(true);
    return { message: on(b, "on") ? `Automatic sync on: every ${minutes} minute${minutes > 1 ? "s" : ""}.` : "Automatic sync off. Use Sync now to copy the data by hand." };
  }
  function syncNow(u) {
    need(u, "overview");
    if (syncRunning().running) fail("A sync is running right now. The numbers update when it finishes, usually within 2 minutes.");
    let st;
    try {
      st = syncAll();
    } catch (e) {
      syncFailed(e);
      throw e;
    }
    const bad = Object.entries(st).filter(([, v]) => v.error);
    return { message: bad.length ? `Synced, with problems in: ${bad.map(([k]) => k).join(", ")}. See Settings.` : "All data synced from your sheets." };
  }
  function syncRunning() {
    var _a, _b;
    const a = (_a = props().getProperty("SYNC_STARTED_AT")) != null ? _a : "";
    const f = (_b = props().getProperty("SYNC_FINISHED_AT")) != null ? _b : "";
    return { startedAt: a, finishedAt: f, running: !!a && a > f && Date.now() - Date.parse(a) < 10 * 6e4 };
  }
  function syncFailed(e) {
    var _a;
    const st = syncStatus();
    st["Sync"] = { at: (/* @__PURE__ */ new Date()).toISOString(), rows: 0, error: (_a = e == null ? void 0 : e.message) != null ? _a : String(e) };
    setSetting("syncStatus", st, "automatic sync");
    props().setProperty("SYNC_FINISHED_AT", (/* @__PURE__ */ new Date()).toISOString());
  }

  // shared/range.ts
  var addDays = (day, n) => {
    const d = /* @__PURE__ */ new Date(day + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };
  function readRange(sp) {
    const get = (k) => typeof sp[k] === "string" ? sp[k] : "";
    const t = todayIST();
    const preset = get("range") || "30d";
    let from = addDays(t, -29), to = t;
    if (preset === "today") from = t;
    else if (preset === "yesterday") from = to = addDays(t, -1);
    else if (preset === "7d") from = addDays(t, -6);
    else if (preset === "month") from = t.slice(0, 8) + "01";
    else if (preset === "lastmonth") {
      to = addDays(t.slice(0, 8) + "01", -1);
      from = to.slice(0, 8) + "01";
    } else if (preset === "all") from = "2020-01-01";
    else if (preset === "custom") {
      const ok = (s2) => /^\d{4}-\d{2}-\d{2}$/.test(s2);
      if (ok(get("from"))) from = get("from");
      if (ok(get("to"))) to = get("to");
    }
    const p = get("payment");
    return { from, to, preset, payment: p === "COD" || p === "Prepaid" ? p : null };
  }

  // apps-script/src/ops.ts
  var params = (b) => {
    var _a;
    return Object.fromEntries(Object.entries((_a = b.params) != null ? _a : {}).map(([k, v]) => [k, String(v)]));
  };
  var statusRows = () => loadModel().status;
  function overview(u, b) {
    need(u, "overview");
    const r = readRange(params(b));
    return { ...cached(`overview:${r.from}:${r.to}:${r.payment}`, 60, () => ({ range: r, summary: summary(loadModel(), r.from, r.to, r.payment) })), dataAt: dataAt() };
  }
  var REPORT_COLS = [
    ["order_no", "Order"],
    ["created_at", "Placed at"],
    ["customer_name", "Customer"],
    ["phone", "Phone"],
    ["city", "City"],
    ["state", "State"],
    ["pincode", "Pincode"],
    ["payment_type", "Payment"],
    ["total", "Amount"],
    ["financial_status", "Financial status"],
    ["stage", "Stage"],
    ["call_stage", "Call stage"],
    ["call_count", "Calls"],
    ["last_call_date", "Last call date"],
    ["last_call_agent", "Called by"],
    ["last_call_action", "Call outcome"],
    ["last_call_response", "Customer response"],
    ["warehouse_status", "Warehouse status"],
    ["pack_date", "Pack date"],
    ["processed_by", "Processed by"],
    ["packed_by", "Packed by"],
    ["courier", "Courier"],
    ["issue_reason", "Hold reason"],
    ["warehouse_remark", "Warehouse remark"],
    ["cancelled_at", "Cancelled at"]
  ];
  var ist = (v) => v ? new Date(String(v)).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) : "";
  function exportOverview(u, b) {
    need(u, "export");
    const r = readRange(params(b));
    const rows = statusRows().filter((o) => o.order_date >= r.from && o.order_date <= r.to && (!r.payment || o.payment_type === r.payment)).sort((a, b2) => a.created_at.localeCompare(b2.created_at));
    return csv(
      `order-report_${r.from}_to_${r.to}${r.payment ? "_" + r.payment : ""}.csv`,
      REPORT_COLS.map((c) => c[1]),
      rows.map((o) => REPORT_COLS.map(([k]) => k === "created_at" || k === "cancelled_at" ? ist(o[k]) : o[k]))
    );
  }
  var CALL_TABS = [
    ["All remaining", ["Not called yet", "Under Review"]],
    ["Not called yet", ["Not called yet"]],
    ["Under Review", ["Under Review"]]
  ];
  function callQueue(u, b) {
    var _a;
    need(u, "calls_view");
    const p = params(b);
    const r = readRange({ range: "7d", ...p });
    const t = (_a = CALL_TABS.find(([x]) => x === p.tab)) != null ? _a : CALL_TABS[0];
    return cached(`calls:${r.from}:${r.to}:${t[0]}`, 60, () => {
      const rows = statusRows().filter((o) => o.payment_type === "COD" && t[1].includes(o.call_stage) && o.order_date >= r.from && o.order_date <= r.to).sort((a, b2) => a.created_at.localeCompare(b2.created_at));
      return {
        range: r,
        tab: t[0],
        tabs: CALL_TABS.map((x) => x[0]),
        count: rows.length,
        actions: CALL_ACTIONS,
        responses: CUSTOMER_RESPONSES,
        rows: rows.slice(0, 300).map((o) => ({
          order_no: o.order_no,
          created_at: o.created_at,
          customer_name: o.customer_name,
          phone: o.phone,
          city: o.city,
          state: o.state,
          total: o.total,
          call_stage: o.call_stage,
          call_count: o.call_count,
          last_call_agent: o.last_call_agent,
          last_call_response: o.last_call_response
        }))
      };
    });
  }
  function logActivity(order_no, stage, oldV, newV, by) {
    writeRow(
      tab("Activity", ["changed_at", "order_no", "stage", "old_value", "new_value", "changed_by"]),
      null,
      { changed_at: (/* @__PURE__ */ new Date()).toISOString(), order_no, stage, old_value: oldV != null ? oldV : "", new_value: newV, changed_by: by }
    );
  }
  var FINAL = /^(processed|cancel)/i;
  function logCall(u, b) {
    var _a;
    need(u, "calls_edit");
    const orderNo = normOrderNo(s(b, "order_no"));
    const action = s(b, "outcome");
    if (!orderNo || !CALL_ACTIONS.includes(action)) fail("Pick the outcome of the call.");
    const kind = s(b, "response_type");
    const detail = s(b, "response");
    if (kind === "Other" && !detail) fail('You picked "Other": write what the customer said in Details.');
    const response = [CUSTOMER_RESPONSES.includes(kind) && kind !== "Other" ? kind : "", detail].filter(Boolean).join(": ");
    const order = (_a = statusRows().find((o) => o.order_no === orderNo)) != null ? _a : fail(`${orderNo} is not in the order list. Check the order ID.`);
    const sh = sheetsSetting();
    return locked(() => {
      var _a2, _b, _c, _d, _e, _f, _g, _h, _i;
      const sheet = openTab(sh.calls.url, sh.calls.tab, "call sheet");
      const { rows, hm } = readRows(sheet, "Order Id", CALL_COLS);
      const prev = mapCalls(rows).filter((c) => c.order_no === orderNo).sort((a, c) => c.sheet_row - a.sheet_row);
      const attempt = Number(s(b, "attempt")) || Math.min(((_b = (_a2 = prev[0]) == null ? void 0 : _a2.attempt) != null ? _b : 0) + 1, 5);
      const same = prev.find((p) => p.attempt === attempt);
      if (same) fail(`Not saved: call attempt ${attempt} for ${orderNo} was already logged by ${(_c = same.agent) != null ? _c : "someone"}${same.call_date ? " on " + same.call_date : ""} (call sheet row ${same.sheet_row}). Pick the next attempt.`);
      const final = prev.find((p) => p.action && FINAL.test(p.action));
      if (final && !on(b, "override")) fail(`Not saved: ${orderNo} is already marked "${final.action}" by ${(_d = final.agent) != null ? _d : "someone"}. Tick "log anyway" if the customer changed their mind.`);
      const nextSno = rows.reduce((m, r) => {
        const n = Number(r["S.NO"]);
        return isFinite(n) && n > m ? n : m;
      }, 0) + 1;
      const values = {
        "S.NO": nextSno,
        Calling_Date: sheetDate(todayIST()),
        "Order Id": orderNo,
        "Customer Name": (_e = order.customer_name) != null ? _e : "",
        "Mobile No.": (_f = order.phone) != null ? _f : "",
        "Email Id": (_g = order.email) != null ? _g : "",
        Platform: "Website",
        "Reason to call": "COD Orders Confirmation",
        "Call Attempts": `Call Attempt ${attempt}`,
        "Customer Response": response,
        "Call Done by": u.display_name,
        "Action on Order": action,
        REMARKS: s(b, "remarks"),
        Status: action === "Under Review" ? "Not Done" : "Done"
      };
      const width = sheet.getLastColumn();
      const out2 = new Array(width).fill("");
      Object.keys(values).forEach((h) => {
        if (h in hm.cols) out2[hm.cols[h]] = values[h];
      });
      const row = Math.max(sheet.getLastRow(), hm.row) + 1;
      sheet.getRange(row, 1, 1, width).setValues([out2]);
      logActivity(orderNo, "call", (_i = (_h = prev[0]) == null ? void 0 : _h.action) != null ? _i : null, action, u.display_name);
      const added = mapCalls([{ ...values, _row: row }]);
      patchModel((m) => {
        m.calls.push(...added);
      });
      bumpCache();
      return { message: `Saved call for ${orderNo} in the call sheet (row ${row}).` };
    });
  }
  var WH_TABS = ["Ready to pack", "On Hold", "Packed"];
  function warehouseQueue(u, b) {
    need(u, "warehouse_view");
    const p = params(b);
    const r = readRange({ range: "7d", ...p });
    const t = WH_TABS.includes(p.tab) ? p.tab : WH_TABS[0];
    return cached(`wh:${r.from}:${r.to}:${t}:${r.payment}`, 60, () => {
      const rows = statusRows().filter((o) => o.stage === t && o.order_date >= r.from && o.order_date <= r.to && (!r.payment || o.payment_type === r.payment)).sort((a, b2) => (t === "Packed" ? -1 : 1) * a.created_at.localeCompare(b2.created_at));
      return {
        range: r,
        tab: t,
        tabs: WH_TABS,
        count: rows.length,
        couriers: COURIERS.filter((c) => c !== "Velocity"),
        holdReasons: HOLD_REASONS,
        rows: rows.slice(0, 300).map((o) => ({
          order_no: o.order_no,
          created_at: o.created_at,
          customer_name: o.customer_name,
          city: o.city,
          state: o.state,
          pincode: o.pincode,
          payment_type: o.payment_type,
          total: o.total,
          stage: o.stage,
          courier: o.courier,
          processed_by: o.processed_by,
          packed_by: o.packed_by,
          issue_reason: o.issue_reason,
          warehouse_remark: o.warehouse_remark,
          pack_date: o.pack_date
        }))
      };
    });
  }
  function updateWarehouse(u, b) {
    var _a;
    need(u, "warehouse_edit");
    const orderNo = normOrderNo(s(b, "order_no"));
    const status2 = s(b, "status");
    if (!orderNo || !["Pending", "Packed", "On Hold", "Cancelled"].includes(status2)) fail("Pick a status.");
    const st = statusRows().find((o) => o.order_no === orderNo);
    if (status2 === "Packed" && ((st == null ? void 0 : st.cancelled_at) || /^cancel/i.test((_a = st == null ? void 0 : st.last_call_action) != null ? _a : ""))) {
      fail(`Not saved: ${orderNo} is cancelled (${(st == null ? void 0 : st.cancelled_at) ? "in Shopify" : "on the confirmation call"}), so it can't be packed. Check with the support team.`);
    }
    const courier = s(b, "courier");
    const reason = s(b, "issue_reason");
    const sh = sheetsSetting();
    return locked(() => {
      var _a2, _b, _c, _d;
      const sheet = openTab(sh.warehouse.url, sh.warehouse.tab, "warehouse sheet");
      const { rows, hm } = readRows(sheet, "ORDER ID", WH_COLS);
      const prev = mapWarehouse(rows).find((w) => w.order_no === orderNo);
      const packDate = status2 === "Packed" ? (_a2 = prev == null ? void 0 : prev.pack_date) != null ? _a2 : todayIST() : (_b = prev == null ? void 0 : prev.pack_date) != null ? _b : null;
      const values = {
        "ORDER ID": orderNo,
        Processed_By: s(b, "processed_by"),
        "Order Process Status": status2 === "On Hold" ? "ISSUE" : status2 === "Packed" ? "OK" : "",
        "Packed By": s(b, "packed_by"),
        "Logistic Partner": COURIERS.includes(courier) ? courier : "",
        Remark: [status2 === "On Hold" && HOLD_REASONS.includes(reason) ? reason : "", s(b, "remark")].filter(Boolean).join(" - "),
        "Processed Date": packDate ? sheetDate(packDate).replace(/-(\d{2})$/, "-20$1") : "",
        "CS_Order Action_Status": status2 === "Cancelled" ? "CANCEL" : "Processed"
      };
      if (s(b, "shipping_charge")) values["Shipping Charges"] = Number(s(b, "shipping_charge"));
      const width = sheet.getLastColumn();
      const row = (_c = prev == null ? void 0 : prev.sheet_row) != null ? _c : Math.max(sheet.getLastRow(), hm.row) + 1;
      const cur = prev ? sheet.getRange(row, 1, 1, width).getValues()[0] : new Array(width).fill("");
      Object.keys(values).forEach((h) => {
        if (h in hm.cols) cur[hm.cols[h]] = values[h];
      });
      sheet.getRange(row, 1, 1, width).setValues([cur]);
      logActivity(orderNo, "warehouse", (_d = prev == null ? void 0 : prev.status) != null ? _d : null, status2, u.display_name);
      const rec = { _row: row };
      hm.headers.forEach((h, c) => {
        if (h && !(h in rec)) {
          let x = cur[c];
          if (x instanceof Date) x = x.toISOString();
          rec[h] = x;
        }
      });
      const fresh = mapWarehouse([rec]);
      patchModel((m) => {
        m.warehouse = m.warehouse.filter((w) => w.order_no !== orderNo).concat(fresh);
      });
      bumpCache();
      return { message: `${orderNo} set to ${status2} in the warehouse sheet (row ${row}).` };
    });
  }
  function findOrder(u, b) {
    need(u, "orders");
    const q = s(b, "q");
    if (!q) return { matches: [] };
    const m = loadModel();
    const digits = q.replace(/\D/g, "");
    const orderNo = normOrderNo(q);
    const want = /* @__PURE__ */ new Set([orderNo, "#" + digits, "#OD-" + digits]);
    const matches = m.status.filter(
      (o) => {
        var _a, _b;
        return digits.length >= 10 ? ((_a = o.phone) != null ? _a : "").includes(digits.slice(-10)) : orderNo ? want.has(o.order_no) : ((_b = o.customer_name) != null ? _b : "").toLowerCase().includes(q.toLowerCase());
      }
    ).sort((a, b2) => b2.created_at.localeCompare(a.created_at)).slice(0, 20);
    if (matches.length !== 1) return { matches };
    const no = matches[0].order_no;
    const log = readTab(tab("Activity", ["changed_at", "order_no", "stage", "old_value", "new_value", "changed_by"])).filter((r) => r.order_no === no).map((r, i) => ({ id: i, changed_at: String(r.changed_at), stage: r.stage, old_value: r.old_value || null, new_value: r.new_value, changed_by: r.changed_by }));
    return {
      matches,
      items: m.items.filter((i) => i.order_no === no).map((i, k) => ({ id: k, ...i })),
      calls: m.calls.filter((c) => c.order_no === no).map((c) => ({ id: c.sheet_row, ...c })),
      log
    };
  }

  // apps-script/src/update.ts
  var SRC = {
    CODE_URL: "https://raw.githubusercontent.com/roshan-054/support-dashboard/main/apps-script/Code.gs",
    MANIFEST_URL: "https://raw.githubusercontent.com/roshan-054/support-dashboard/main/apps-script/appsscript.json",
    API: "https://script.googleapis.com/v1/projects/"
  };
  var P = { SHA: "BACKEND_SHA", AT: "BACKEND_UPDATED_AT", BY: "BACKEND_UPDATED_BY", VERSION: "BACKEND_VERSION", DEPLOYMENT: "BACKEND_DEPLOYMENT", CHECKED: "BACKEND_CHECKED_AT", ERROR: "BACKEND_ERROR" };
  function sourceSha(text) {
    const norm = String(text || "").replace(/\r\n/g, "\n").replace(/[ \t]+$/gm, "").replace(/\s+$/, "");
    const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, norm, Utilities.Charset.UTF_8);
    return bytes.map((b) => ("0" + (b & 255).toString(16)).slice(-2)).join("").slice(0, 12);
  }
  function help(status2, m) {
    if (/has not been used|is disabled|SERVICE_DISABLED|not enabled the Apps Script API|User has not enabled/i.test(m)) {
      return 'Fix: open the console.developers.google.com link in this message and click Enable, and check that "Google Apps Script API" is On at script.google.com/home/usersettings. Wait 2 minutes, then press Update backend now.';
    }
    if (status2 === 401 || status2 === 403 || /insufficient|scope|permission/i.test(m)) {
      return 'The script does not have permission yet. In the Apps Script editor run "authorize" once and allow access.';
    }
    return "";
  }
  function scriptApi(method, path, body) {
    var _a, _b;
    let token = "";
    try {
      token = ScriptApp.getOAuthToken();
    } catch (e) {
      return { ok: false, status: 0, error: "No access token: " + e.message };
    }
    const opts = { method, muteHttpExceptions: true, headers: { Authorization: "Bearer " + token } };
    if (body !== void 0) {
      opts.contentType = "application/json";
      opts.payload = JSON.stringify(body);
    }
    let resp;
    try {
      resp = UrlFetchApp.fetch(SRC.API + path, opts);
    } catch (e) {
      return { ok: false, status: 0, error: e.message };
    }
    const status2 = resp.getResponseCode();
    let data = null;
    try {
      data = JSON.parse(resp.getContentText() || "{}");
    } catch {
    }
    if (status2 >= 200 && status2 < 300) return { ok: true, status: status2, data: data != null ? data : {} };
    const msg = (_b = (_a = data == null ? void 0 : data.error) == null ? void 0 : _a.message) != null ? _b : "HTTP " + status2;
    return { ok: false, status: status2, error: msg, help: help(status2, msg) };
  }
  function fetchLatest() {
    const get = (url) => {
      const r = UrlFetchApp.fetch(url + "?t=" + Date.now(), { muteHttpExceptions: true, headers: { "Cache-Control": "no-cache" } });
      if (r.getResponseCode() !== 200) throw new Error(`Could not download ${url.split("/").pop()} from GitHub (HTTP ${r.getResponseCode()}). Is the repository public?`);
      return r.getContentText();
    };
    const code = get(SRC.CODE_URL);
    const manifestText = get(SRC.MANIFEST_URL);
    if (code.length < 2e4 || !code.includes("function doPost(") || !code.includes("function updateBackend(") || !code.includes("SUPPORT_DASHBOARD_BACKEND")) {
      throw new Error("The Code.gs on GitHub does not look like a complete dashboard backend, so nothing was changed.");
    }
    let manifest;
    try {
      manifest = JSON.parse(manifestText);
    } catch {
      throw new Error("appsscript.json on GitHub is not valid JSON, so nothing was changed.");
    }
    return { code, manifest, sha: sourceSha(code) };
  }
  function findFiles(files) {
    let code = null, manifest = null;
    for (const f of files != null ? files : []) {
      if (f.type === "JSON" && f.name === "appsscript") manifest = f;
      else if (f.type === "SERVER_JS" && String(f.source).includes("function doPost(") && (!code || f.name === "Code")) code = f;
    }
    return { code, manifest };
  }
  function pickDeployment(deployments) {
    const web = (deployments != null ? deployments : []).filter((d) => {
      var _a, _b;
      return ((_a = d.deploymentConfig) == null ? void 0 : _a.versionNumber) && ((_b = d.entryPoints) != null ? _b : []).some((e) => e.entryPointType === "WEB_APP");
    });
    const saved = props().getProperty(P.DEPLOYMENT);
    const match = web.filter((d) => d.deploymentId === saved);
    if (match.length === 1) return match[0];
    if (web.length === 1) return web[0];
    throw new Error(web.length ? `Found ${web.length} web app deployments, so nothing was switched. Keep only one (Deploy > Manage deployments > Archive the others).` : "No web app deployment found. Do Deploy > New deployment > Web app first.");
  }
  function updateBackend(by, force = false) {
    var _a, _b, _c, _d, _e, _f;
    const cache = CacheService.getScriptCache();
    if (cache.get("updating")) return { ok: false, message: "An update started less than 5 minutes ago is still running. Try again in a few minutes." };
    cache.put("updating", "1", 300);
    const done = (r) => {
      props().setProperties({ [P.CHECKED]: (/* @__PURE__ */ new Date()).toISOString(), [P.ERROR]: r.ok ? "" : [r.message, r.help].filter(Boolean).join(" ") });
      return r;
    };
    try {
      const scriptId = ScriptApp.getScriptId();
      let latest;
      try {
        latest = fetchLatest();
      } catch (e) {
        return done({ ok: false, message: e.message });
      }
      const content = scriptApi("get", scriptId + "/content");
      if (!content.ok) return done({ ok: false, message: content.error, help: content.help });
      const files = (_a = content.data.files) != null ? _a : [];
      const cur = findFiles(files);
      if (!cur.code) return done({ ok: false, message: "Could not find the dashboard Code.gs file in this Apps Script project." });
      if (sourceSha(cur.code.source) === latest.sha && !force) {
        props().setProperty(P.SHA, latest.sha);
        return done({ ok: true, upToDate: true, message: "The backend already runs the latest version." });
      }
      let curManifest = {};
      try {
        curManifest = JSON.parse(((_b = cur.manifest) == null ? void 0 : _b.source) || "{}");
      } catch {
      }
      const next = latest.manifest;
      if (curManifest.timeZone) next.timeZone = curManifest.timeZone;
      if (curManifest.webapp) next.webapp = curManifest.webapp;
      const missing = ((_c = next.oauthScopes) != null ? _c : []).filter((x) => {
        var _a2;
        return !((_a2 = curManifest.oauthScopes) != null ? _a2 : []).includes(x);
      });
      if (missing.length) {
        return done({
          ok: false,
          message: `The new version needs extra Google permissions (${missing.map((x) => x.split("/").pop()).join(", ")}).`,
          help: 'Do this update by hand once: paste the new appsscript.json and Code.gs in the editor, run authorize, and deploy a new version (SETUP.md, "Updating by hand").'
        });
      }
      const deps = scriptApi("get", scriptId + "/deployments?pageSize=50");
      if (!deps.ok) return done({ ok: false, message: deps.error, help: deps.help });
      let dep;
      try {
        dep = pickDeployment(deps.data.deployments);
      } catch (e) {
        return done({ ok: false, message: e.message });
      }
      const updated = files.map((f) => f === cur.code ? { name: f.name, type: f.type, source: latest.code } : f === cur.manifest ? { name: f.name, type: f.type, source: JSON.stringify(next, null, 2) } : { name: f.name, type: f.type, source: f.source });
      const put = scriptApi("put", scriptId + "/content", { files: updated });
      if (!put.ok) return done({ ok: false, message: put.error, help: put.help });
      const stamp = Utilities.formatDate(/* @__PURE__ */ new Date(), Session.getScriptTimeZone(), "dd-MMM-yy HH:mm");
      const description = `Dashboard update ${stamp} (${latest.sha}) by ${by}`;
      const ver = scriptApi("post", scriptId + "/versions", { description });
      if (!ver.ok || !ver.data.versionNumber) {
        scriptApi("put", scriptId + "/content", { files: files.map((f) => ({ name: f.name, type: f.type, source: f.source })) });
        return done({ ok: false, message: (_d = ver.error) != null ? _d : "No version number returned.", help: ver.help });
      }
      const upd = scriptApi("put", scriptId + "/deployments/" + encodeURIComponent(dep.deploymentId), {
        deploymentConfig: { scriptId, versionNumber: ver.data.versionNumber, manifestFileName: (_f = (_e = dep.deploymentConfig) == null ? void 0 : _e.manifestFileName) != null ? _f : "appsscript", description }
      });
      if (!upd.ok) return done({ ok: false, message: upd.error, help: upd.help });
      props().setProperties({
        [P.SHA]: latest.sha,
        [P.AT]: (/* @__PURE__ */ new Date()).toISOString(),
        [P.BY]: by,
        [P.VERSION]: String(ver.data.versionNumber),
        [P.DEPLOYMENT]: dep.deploymentId
      });
      return done({ ok: true, message: `Backend updated to version ${ver.data.versionNumber}. New requests use it within about a minute.` });
    } finally {
      cache.remove("updating");
    }
  }
  function backendStatus() {
    var _a, _b, _c, _d, _e, _f;
    const p = props();
    return {
      sha: (_a = p.getProperty(P.SHA)) != null ? _a : "",
      version: (_b = p.getProperty(P.VERSION)) != null ? _b : "",
      updatedAt: (_c = p.getProperty(P.AT)) != null ? _c : "",
      updatedBy: (_d = p.getProperty(P.BY)) != null ? _d : "",
      checkedAt: (_e = p.getProperty(P.CHECKED)) != null ? _e : "",
      error: (_f = p.getProperty(P.ERROR)) != null ? _f : "",
      autoUpdate: ScriptApp.getProjectTriggers().some((t) => t.getHandlerFunction() === "autoUpdate"),
      dataRefresh: ScriptApp.getProjectTriggers().some((t) => t.getHandlerFunction() === "refreshData")
    };
  }
  function authorize() {
    var _a;
    const r = scriptApi("get", ScriptApp.getScriptId() + "/content");
    const msg = r.ok ? "Self-update is ready." : `${r.error} ${(_a = r.help) != null ? _a : ""}`;
    Logger.log(msg);
    return msg;
  }
  function ensureTriggers() {
    if (!ScriptApp.getProjectTriggers().some((t) => t.getHandlerFunction() === "autoUpdate")) ScriptApp.newTrigger("autoUpdate").timeBased().everyHours(1).create();
  }

  // apps-script/src/main.ts
  var SUPPORT_DASHBOARD_BACKEND = "1";
  function settings(u) {
    need(u, "settings");
    ensureTriggers();
    applySyncTrigger();
    return {
      dataAt: dataAt(),
      syncRun: syncRunning(),
      sync: syncSetting(),
      syncMinutes: SYNC_MINUTES,
      syncStatus: syncStatus(),
      sheets: sheetsSetting(),
      users: allUsers(),
      roles: Object.fromEntries(Object.entries(ROLES).map(([k, r]) => [k, r.label])),
      permissions: PERMISSIONS,
      backend: backendStatus(),
      dataSheetUrl: dataBook().getUrl()
    };
  }
  function saveSheets(u, b) {
    var _a, _b;
    need(u, "settings");
    const next = {};
    for (const k of Object.keys(DEFAULT_SHEETS)) {
      const url = s(b, `${k}_url`);
      if (url && !sheetId(url)) fail(`The ${k} link is not a Google Sheets link.`);
      next[k] = { url, tab: s(b, `${k}_tab`) || DEFAULT_SHEETS[k].tab };
    }
    setSetting("sheets", next, u.display_name);
    const st = syncAll();
    const bad = Object.entries(st).filter(([, v]) => v.error);
    return { message: bad.length ? `Sheet links saved, but: ${bad.map(([k, v]) => `${k}: ${v.error}`).join(" ")}` : `Sheet links saved and synced: ${((_b = (_a = st.Orders) == null ? void 0 : _a.rows) != null ? _b : 0).toLocaleString("en-IN")} orders.` };
  }
  function updateNow(u) {
    need(u, "settings");
    const r = updateBackend(u.display_name);
    if (!r.ok) fail([r.message, r.help].filter(Boolean).join(" "));
    return { message: r.message };
  }
  var ACTIONS = {
    me: (u) => me(u),
    settings,
    saveSheets,
    saveBranding,
    addUser,
    updateUser,
    updateBackend: updateNow,
    overview,
    exportOverview,
    refreshData: syncNow,
    syncNow,
    saveSync,
    calls: callQueue,
    logCall,
    warehouse: warehouseQueue,
    updateWarehouse,
    findOrder,
    sheets: sheetsList,
    sheet: sheetView,
    sheetSetup,
    sheetAdd,
    sheetSave,
    sheetDelete,
    sheetAddRow,
    sheetExport,
    issues,
    issuesExport
  };
  var PUBLIC = { status: () => ({ ...status(), branding: branding() }), branding: () => branding(), login, setup: setupAdmin };
  var out = (o) => ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
  function handle(b) {
    var _a, _b;
    try {
      const action = s(b, "action");
      if (PUBLIC[action]) return PUBLIC[action](b);
      const fn = ACTIONS[action];
      if (!fn) return { error: `Unknown action "${action}". Reload the page.` };
      return (_a = fn(userFrom(s(b, "token")), b)) != null ? _a : {};
    } catch (e) {
      if (e instanceof AuthError) return { error: e.message, signIn: true };
      if (e instanceof UserError) return { error: e.message };
      console.error(e);
      return { error: "Something went wrong on the server: " + ((_b = e == null ? void 0 : e.message) != null ? _b : String(e)) };
    }
  }
  function doPost(e) {
    var _a;
    let b = {};
    try {
      b = JSON.parse(((_a = e == null ? void 0 : e.postData) == null ? void 0 : _a.contents) || "{}");
    } catch {
      return out({ error: "Bad request." });
    }
    return out(handle(b));
  }
  function doGet() {
    return out({ ok: true, app: "support-dashboard", ready: !!props().getProperty("DATA_SPREADSHEET_ID") });
  }
  function setup() {
    const p = props();
    let id = p.getProperty("DATA_SPREADSHEET_ID");
    if (!id) {
      id = SpreadsheetApp.create("Support Dashboard data (do not edit by hand)").getId();
      p.setProperty("DATA_SPREADSHEET_ID", id);
    }
    if (!p.getProperty("SESSION_SECRET")) p.setProperty("SESSION_SECRET", Utilities.getUuid() + Utilities.getUuid());
    const book = dataBook();
    const first = book.getSheets()[0];
    if (first && first.getName() === "Sheet1" && first.getLastRow() === 0) first.setName("About");
    ensureTriggers();
    applySyncTrigger();
    const lines = [`Data spreadsheet: ${book.getUrl()}`, "Automatic updates from GitHub: every hour.", `Automatic sync of all data into the dashboard sheet: ${syncSetting().on ? `every ${syncSetting().minutes} minutes` : "off"} (change it in Settings).`];
    lines.push(status().firstRun ? "Now open the dashboard: the first email and password you sign in with becomes the admin." : "The admin account already exists.");
    lines.forEach((l) => Logger.log(l));
    return lines.join("\n");
  }
  function authorize2() {
    return authorize();
  }
  function autoUpdate() {
    updateBackend("automatic hourly update");
  }
  function updateBackend2() {
    const r = updateBackend("editor");
    Logger.log(r.message + (r.help ? " " + r.help : ""));
    return r.message;
  }
  function refreshDataTrigger() {
    if (!props().getProperty("DATA_SPREADSHEET_ID") || !sheetsSetting().orders.url) return;
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(6e4)) return;
    try {
      syncAll();
    } catch (e) {
      syncFailed(e);
    } finally {
      lock.releaseLock();
    }
  }
  return __toCommonJS(main_exports);
})();

// Functions Google calls (and the ones you run from the editor).
function doPost(e) { return App.doPost(e); }
function doGet(e) { return App.doGet(e); }
function setup(e) { return App.setup(e); }
function authorize(e) { return App.authorize(e); }
function autoUpdate(e) { return App.autoUpdate(e); }
function updateBackend(e) { return App.updateBackend(e); }
function refreshData(e) { return App.refreshDataTrigger(e); }
