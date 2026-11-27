/* Arunesh Money Manager: storage adapters.
   Both adapters expose the same API:
     init(), list(kind), save(kind, record), remove(kind, id),
     uploadReceipt(file, meta, onProgress), openReceipt(rec), trashReceipt(id),
     getSettings(), saveSettings(obj), info()
   kind = "expense" | "income". Amounts are stored as integer paise. */
(function (root) {
  "use strict";
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
  const nowIso = () => new Date().toISOString();

  /* ---------------- Demo store: IndexedDB on this tablet only ---------------- */
  function LocalStore() {
    let db;
    const STORES = ["expense", "income", "receipts", "settings", "audit"];
    function open() {
      return new Promise((res, rej) => {
        const r = indexedDB.open("amm-demo", 1);
        r.onupgradeneeded = () => STORES.forEach(s => r.result.objectStoreNames.contains(s) || r.result.createObjectStore(s, { keyPath: "id" }));
        r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
      });
    }
    function tx(store, mode, fn) {
      return new Promise((res, rej) => {
        const t = db.transaction(store, mode), s = t.objectStore(store); let out;
        Promise.resolve(fn(s)).then(v => { out = v; });
        t.oncomplete = () => res(out); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
      });
    }
    const reqP = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    return {
      mode: "demo",
      async init() { db = await open(); return true; },
      info() { return { mode: "demo", label: "Demo · saved on this tablet only" }; },
      async list(kind) { return tx(kind, "readonly", s => reqP(s.getAll())); },
      async save(kind, rec) {
        return tx(kind, "readwrite", async s => {
          const before = await reqP(s.get(rec.id));
          const row = Object.assign({}, before || {}, rec, { createdAt: before ? before.createdAt : (rec.createdAt || nowIso()), updatedAt: nowIso() });
          s.put(row); return { record: row, created: !before };
        }).then(async r => { await this._audit(r.created ? "create" : "update", kind, rec.id, null, r.record); return r; });
      },
      async bulkAdd(kind, recs) {
        const existing = new Set((await this.list(kind)).map(r => r.id));
        const fresh = recs.filter(r => !existing.has(r.id));
        await tx(kind, "readwrite", s => { fresh.forEach(r => s.put(Object.assign({ createdAt: nowIso() }, r, { updatedAt: nowIso() }))); });
        await this._audit("import", kind, `${fresh.length} rows`, null, null);
        return fresh.length;
      },
      async remove(kind, id) {
        const before = await tx(kind, "readonly", s => reqP(s.get(id)));
        await tx(kind, "readwrite", s => s.delete(id));
        await this._audit("delete", kind, id, before, null);
      },
      async uploadReceipt(file, meta, onProgress) {
        const id = uid(); onProgress && onProgress(1);
        await tx("receipts", "readwrite", s => s.put({ id, name: meta.name, type: file.type, blob: file, createdAt: nowIso() }));
        return { receiptId: id, receiptName: meta.name, receiptLink: "" };
      },
      async openReceipt(rec) {
        const r = await tx("receipts", "readonly", s => reqP(s.get(rec.receiptId)));
        if (!r) throw new Error("Receipt file not found on this tablet.");
        const url = URL.createObjectURL(r.blob); window.open(url, "_blank"); setTimeout(() => URL.revokeObjectURL(url), 60000);
      },
      async trashReceipt(id) { if (id) await tx("receipts", "readwrite", s => s.delete(id)); },
      async getSettings() { const r = await tx("settings", "readonly", s => reqP(s.get("app"))); return (r && r.value) || {}; },
      async saveSettings(value) { await tx("settings", "readwrite", s => s.put({ id: "app", value })); },
      async _audit(action, kind, recordId, before, after) {
        await tx("audit", "readwrite", s => s.put({ id: uid(), timestamp: nowIso(), action, kind, recordId, before: before && JSON.stringify(before), after: after && JSON.stringify(after) }));
      },
    };
  }

  /* ---------------- Google store: your own Sheet + Drive folder ----------------
     Scope: drive.file. The app can only see files it created itself.
     It cannot read the rest of your Google Drive. */
  const SCOPE = "https://www.googleapis.com/auth/drive.file";
  const SHEETS = "https://sheets.googleapis.com/v4/spreadsheets";
  const DRIVE = "https://www.googleapis.com/drive/v3/files";
  const COLS = {
    expense: { sheet: "Expenses", cols: ["id", "tabId", "tabName", "date", "amountINR", "amountPaise", "description", "receiptId", "receiptName", "receiptLink", "entryMethod", "createdAt", "updatedAt"] },
    income: { sheet: "Income", cols: ["id", "sourceId", "sourceName", "date", "amountINR", "amountPaise", "payer", "service", "notes", "receiptId", "receiptName", "receiptLink", "entryMethod", "createdAt", "updatedAt"] },
  };
  const AUDIT_COLS = ["eventId", "timestamp", "action", "kind", "recordId", "before", "after"];
  const colLetter = n => String.fromCharCode(64 + n);

  class AuthError extends Error { constructor(m) { super(m); this.name = "AuthError"; } }

  function GoogleStore(clientId) {
    let token = null, tokenExp = 0, tokenClient = null, ssId = null, folderId = null, sheetIds = {}, email = "";
    const LS_KEY = "amm-google-ids";

    function loadGis() {
      if (root.google && root.google.accounts && root.google.accounts.oauth2) return Promise.resolve();
      return new Promise((res, rej) => {
        const s = document.createElement("script"); s.src = "https://accounts.google.com/gsi/client"; s.async = true;
        s.onload = () => res(); s.onerror = () => rej(new Error("Couldn't load Google sign-in. Check your internet."));
        document.head.appendChild(s);
      });
    }
    /** Must be called from a button tap the first time (Google opens a pop-up). */
    function signIn() {
      return loadGis().then(() => new Promise((res, rej) => {
        tokenClient = root.google.accounts.oauth2.initTokenClient({
          client_id: clientId, scope: SCOPE,
          callback: r => {
            if (r.error) return rej(new AuthError(r.error_description || r.error));
            if (!root.google.accounts.oauth2.hasGrantedAllScopes(r, SCOPE)) return rej(new AuthError("Permission to save files was not granted. Tap Connect again and allow it."));
            token = r.access_token; tokenExp = Date.now() + (r.expires_in - 120) * 1000;
            try { localStorage.setItem("amm-consented", "1"); } catch (e) {}
            res(true);
          },
          error_callback: e => rej(new AuthError(e && e.type === "popup_closed" ? "Sign-in window was closed." : e && e.type === "popup_failed_to_open" ? "Chrome blocked the Google sign-in pop-up. Tap Connect again." : "Google sign-in failed.")),
        });
        tokenClient.requestAccessToken({ prompt: "" });
      }));
    }
    function needToken() { if (!token || Date.now() > tokenExp) throw new AuthError("Google session expired. Tap “Reconnect Google”."); return token; }

    async function api(url, opts = {}, retry = true) {
      const res = await fetch(url, Object.assign({}, opts, { headers: Object.assign({ Authorization: "Bearer " + needToken() }, opts.body && !(opts.body instanceof Blob) && !(opts.body instanceof FormData) ? { "Content-Type": "application/json" } : {}, opts.headers || {}) }));
      if (res.status === 401) { token = null; throw new AuthError("Google session expired. Tap “Reconnect Google”."); }
      if (res.status === 429 || res.status >= 500) { if (retry) { await new Promise(r => setTimeout(r, 1500)); return api(url, opts, false); } }
      if (!res.ok) { let m = res.statusText; try { const j = await res.json(); m = (j.error && j.error.message) || m; } catch (e) {} throw new Error(`Google error ${res.status}: ${m}`); }
      return res.status === 204 ? null : res.json();
    }
    const q = s => encodeURIComponent(s);

    async function findByProp(value, mime) {
      const query = `appProperties has { key='amm' and value='${value}' } and trashed=false` + (mime ? ` and mimeType='${mime}'` : "");
      const r = await api(`${DRIVE}?q=${q(query)}&fields=files(id,name,webViewLink)&spaces=drive`);
      return r.files && r.files[0];
    }
    async function ensureFiles() {
      try { const c = JSON.parse(localStorage.getItem(LS_KEY) || "{}"); ssId = c.ssId; folderId = c.folderId; } catch (e) {}
      if (!ssId) { const f = await findByProp("data-v1", "application/vnd.google-apps.spreadsheet"); if (f) ssId = f.id; }
      if (!ssId) {
        const created = await api(SHEETS, { method: "POST", body: JSON.stringify({
          properties: { title: "Arunesh Money Manager - Data", locale: "en_IN", timeZone: "Asia/Kolkata" },
          sheets: ["Expenses", "Income", "Settings", "Audit"].map(title => ({ properties: { title, gridProperties: { frozenRowCount: 1 } } })),
        }) });
        ssId = created.spreadsheetId;
        await api(`${SHEETS}/${ssId}/values:batchUpdate`, { method: "POST", body: JSON.stringify({ valueInputOption: "RAW", data: [
          { range: "Expenses!A1", values: [COLS.expense.cols] }, { range: "Income!A1", values: [COLS.income.cols] },
          { range: "Settings!A1", values: [["key", "value"]] }, { range: "Audit!A1", values: [AUDIT_COLS] }] }) });
        await api(`${DRIVE}/${ssId}`, { method: "PATCH", body: JSON.stringify({ appProperties: { amm: "data-v1" } }) });
      }
      let meta;
      try { meta = await api(`${SHEETS}/${ssId}?fields=properties.title,sheets.properties(sheetId,title)`); }
      catch (e) { if (e instanceof AuthError) throw e; localStorage.removeItem(LS_KEY); ssId = null; folderId = null; return ensureFiles(); }
      meta.sheets.forEach(s => { sheetIds[s.properties.title] = s.properties.sheetId; });
      if (!folderId) { const f = await findByProp("receipts-v1", "application/vnd.google-apps.folder"); if (f) folderId = f.id; }
      if (!folderId) {
        const f = await api(`${DRIVE}?fields=id`, { method: "POST", body: JSON.stringify({ name: "Arunesh Money Manager - Receipts", mimeType: "application/vnd.google-apps.folder", appProperties: { amm: "receipts-v1" } }) });
        folderId = f.id;
      }
      try { localStorage.setItem(LS_KEY, JSON.stringify({ ssId, folderId })); } catch (e) {}
    }

    function toRow(kind, r) { return COLS[kind].cols.map(c => r[c] === undefined || r[c] === null ? "" : String(r[c])); }
    function fromRow(kind, row) {
      const o = {}; COLS[kind].cols.forEach((c, i) => { o[c] = row[i] === undefined ? "" : row[i]; });
      o.amountPaise = parseInt(o.amountPaise, 10) || Math.round(parseFloat(o.amountINR || "0") * 100);
      return o;
    }
    async function readAll(kind) {
      const { sheet, cols } = COLS[kind];
      const r = await api(`${SHEETS}/${ssId}/values/${q(`${sheet}!A2:${colLetter(cols.length)}`)}?valueRenderOption=UNFORMATTED_VALUE`);
      return (r.values || []).map((row, i) => ({ rowNum: i + 2, rec: fromRow(kind, row) })).filter(x => x.rec.id);
    }
    async function audit(action, kind, recordId, before, after) {
      const row = [uid(), nowIso(), action, kind, recordId, before ? JSON.stringify(before) : "", after ? JSON.stringify(after) : ""];
      await api(`${SHEETS}/${ssId}/values/${q("Audit!A1")}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, { method: "POST", body: JSON.stringify({ values: [row] }) });
    }

    return {
      mode: "google",
      AuthError,
      async init() {
        if (!clientId) throw new Error("Google Client ID is missing. Add it in Settings.");
        await signIn();
        await ensureFiles();
        return true;
      },
      reconnect() { return signIn().then(ensureFiles); },
      isConnected() { return !!token && Date.now() < tokenExp; },
      info() { return { mode: "google", label: "Google · your private Sheet", sheetUrl: ssId ? `https://docs.google.com/spreadsheets/d/${ssId}/edit` : "" }; },
      async list(kind) { return (await readAll(kind)).map(x => x.rec); },
      /** Idempotent: the same id never makes a second row. */
      async save(kind, rec) {
        const all = await readAll(kind);
        const hit = all.find(x => x.rec.id === rec.id);
        const row = Object.assign({}, hit ? hit.rec : {}, rec, { createdAt: hit ? hit.rec.createdAt : (rec.createdAt || nowIso()), updatedAt: nowIso() });
        row.amountINR = (row.amountPaise / 100).toFixed(2);
        const { sheet, cols } = COLS[kind];
        if (hit) await api(`${SHEETS}/${ssId}/values/${q(`${sheet}!A${hit.rowNum}:${colLetter(cols.length)}${hit.rowNum}`)}?valueInputOption=RAW`, { method: "PUT", body: JSON.stringify({ values: [toRow(kind, row)] }) });
        else await api(`${SHEETS}/${ssId}/values/${q(`${sheet}!A1`)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, { method: "POST", body: JSON.stringify({ values: [toRow(kind, row)] }) });
        // read back to confirm it is really there
        const check = (await readAll(kind)).find(x => x.rec.id === rec.id);
        if (!check) throw new Error("Google didn't confirm the save. Please check your list before trying again.");
        await audit(hit ? "update" : "create", kind, rec.id, hit ? hit.rec : null, row).catch(() => {});
        return { record: check.rec, created: !hit };
      },
      async bulkAdd(kind, recs) {
        const existing = new Set((await readAll(kind)).map(x => x.rec.id));
        const fresh = recs.filter(r => !existing.has(r.id)).map(r => { const row = Object.assign({ createdAt: nowIso() }, r, { updatedAt: nowIso() }); row.amountINR = (row.amountPaise / 100).toFixed(2); return toRow(kind, row); });
        for (let i = 0; i < fresh.length; i += 500) {
          await api(`${SHEETS}/${ssId}/values/${q(`${COLS[kind].sheet}!A1`)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, { method: "POST", body: JSON.stringify({ values: fresh.slice(i, i + 500) }) });
        }
        await audit("import", kind, `${fresh.length} rows`, null, null).catch(() => {});
        return fresh.length;
      },
      async remove(kind, id) {
        const hit = (await readAll(kind)).find(x => x.rec.id === id);
        if (!hit) return;
        await api(`${SHEETS}/${ssId}:batchUpdate`, { method: "POST", body: JSON.stringify({ requests: [{ deleteDimension: { range: { sheetId: sheetIds[COLS[kind].sheet], dimension: "ROWS", startIndex: hit.rowNum - 1, endIndex: hit.rowNum } } }] }) });
        await audit("delete", kind, id, hit.rec, null).catch(() => {});
      },
      uploadReceipt(file, meta, onProgress) {
        const tk = needToken();
        return new Promise((res, rej) => {
          const boundary = "amm" + Math.random().toString(36).slice(2);
          const metaJson = JSON.stringify({ name: meta.name, parents: [folderId], appProperties: { amm: "receipt", linkedId: meta.linkedId || "" } });
          const body = new Blob([`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metaJson}\r\n--${boundary}\r\nContent-Type: ${file.type}\r\n\r\n`, file, `\r\n--${boundary}--`], { type: `multipart/related; boundary=${boundary}` });
          const x = new XMLHttpRequest();
          x.open("POST", "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink");
          x.setRequestHeader("Authorization", "Bearer " + tk);
          x.upload.onprogress = e => e.lengthComputable && onProgress && onProgress(e.loaded / e.total);
          x.onload = () => {
            if (x.status === 401) return rej(new AuthError("Google session expired. Tap “Reconnect Google”."));
            if (x.status < 200 || x.status >= 300) return rej(new Error("Receipt upload failed (" + x.status + ")."));
            const j = JSON.parse(x.responseText); res({ receiptId: j.id, receiptName: j.name, receiptLink: j.webViewLink || "" });
          };
          x.onerror = () => rej(new Error("Receipt upload failed. Check your internet."));
          x.send(body);
        });
      },
      async openReceipt(rec) {
        if (rec.receiptLink) { window.open(rec.receiptLink, "_blank", "noopener"); return; }
        throw new Error("No link stored for this receipt.");
      },
      async trashReceipt(id) { if (id && !String(id).startsWith("legacy:")) await api(`${DRIVE}/${id}`, { method: "PATCH", body: JSON.stringify({ trashed: true }) }); },
      async getSettings() {
        const r = await api(`${SHEETS}/${ssId}/values/${q("Settings!A2:B")}`);
        const row = (r.values || []).find(v => v[0] === "app");
        try { return row ? JSON.parse(row[1]) : {}; } catch (e) { return {}; }
      },
      async saveSettings(value) {
        await api(`${SHEETS}/${ssId}/values/${q("Settings!A2:B2")}?valueInputOption=RAW`, { method: "PUT", body: JSON.stringify({ values: [["app", JSON.stringify(value)]] }) });
      },
      signOut() {
        if (token && root.google && root.google.accounts) root.google.accounts.oauth2.revoke(token, () => {});
        token = null; tokenExp = 0;
        try { localStorage.removeItem("amm-consented"); } catch (e) {}
      },
    };
  }

  root.Stores = { LocalStore, GoogleStore, AuthError, uid };
})(self);
