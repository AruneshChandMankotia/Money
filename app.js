/* Arunesh Money Manager: app UI and logic. */
(function () {
  "use strict";
  const C = self.APP_CONFIG, P = self.Parser, ST = self.Stores;
  const TABS = C.expenseTabs;
  const $ = s => document.querySelector(s);
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const LS = { get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch (e) { return d; } }, set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }, del(k) { try { localStorage.removeItem(k); } catch (e) {} } };
  const today = () => P.iso(new Date());
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  const S = {
    store: null, mode: LS.get("amm-mode", ""), ready: false, connected: false, busy: false,
    expenses: [], income: [], settings: { incomeSources: [], speechLang: C.speechLang },
    view: "home", period: "month", q: "", incomeSource: "all", online: navigator.onLine, installEvt: null, error: "",
  };
  let D = null; // the open draft

  /* ---------- helpers ---------- */
  function rupees(paise) {
    const v = (paise || 0) / 100;
    return "₹" + v.toLocaleString("en-IN", { minimumFractionDigits: paise % 100 ? 2 : 0, maximumFractionDigits: 2 });
  }
  function shortDate(iso) { const [y, m, d] = iso.split("-").map(Number); return { d, m: MONTHS[m - 1], y }; }
  function longDate(iso) { if (!iso) return ""; const x = shortDate(iso); return `${x.d} ${x.m} ${x.y}`; }
  function periodRange(p) {
    const n = new Date(), y = n.getFullYear(), m = n.getMonth(), iso = P.iso;
    if (p === "today") return [today(), today()];
    if (p === "month") return [iso(new Date(y, m, 1)), iso(new Date(y, m + 1, 0))];
    if (p === "lastmonth") return [iso(new Date(y, m - 1, 1)), iso(new Date(y, m, 0))];
    if (p === "year") return [`${y}-01-01`, `${y}-12-31`];
    if (p.startsWith("ym:")) { const [yy, mm] = p.slice(3).split("-").map(Number); return [iso(new Date(yy, mm - 1, 1)), iso(new Date(yy, mm, 0))]; }
    return ["0000-01-01", "9999-12-31"];
  }
  const inRange = (d, [a, b]) => d >= a && d <= b;
  const sum = rows => rows.reduce((s, r) => s + (r.amountPaise || 0), 0);
  const tabById = id => TABS.find(t => t.id === id);
  const srcById = id => S.settings.incomeSources.find(s => s.id === id);
  const srcName = r => (srcById(r.sourceId) || {}).name || r.sourceName || "Unknown source";
  const srcColor = id => (srcById(id) || {}).color || "#10b981";
  const sortRows = rows => rows.slice().sort((a, b) => (b.date || "").localeCompare(a.date || "") || (b.createdAt || "").localeCompare(a.createdAt || ""));
  function periodLabel(p) {
    return { today: "Today", month: "This month", lastmonth: "Last month", year: "This year", all: "All time" }[p] || (p.startsWith("ym:") ? (() => { const [y, m] = p.slice(3).split("-"); return `${MONTHS[+m - 1]} ${y}`; })() : p);
  }
  function toast(msg, kind) {
    const el = document.createElement("div"); el.className = "tm " + (kind || ""); el.textContent = msg;
    $("#toast").appendChild(el); setTimeout(() => el.remove(), kind === "bad" ? 6000 : 3200);
  }
  function confirmDialog(title, text, okLabel, danger) {
    return new Promise(res => {
      const box = $("#dialog .dialog");
      box.innerHTML = `<h3>${esc(title)}</h3><div class="note" style="font-size:16px">${esc(text)}</div>
        <div class="btns"><button data-r="0" class="btn-ghost">Keep it</button><button data-r="1" class="${danger ? "btn-bad" : "btn-pri"}">${esc(okLabel)}</button></div>`;
      $("#dialog").hidden = false;
      box.querySelector('[data-r="1"]').focus();
      box.onclick = e => { const b = e.target.closest("[data-r]"); if (!b) return; $("#dialog").hidden = true; box.onclick = null; res(b.dataset.r === "1"); };
    });
  }
  const isAuthErr = e => e && (e.name === "AuthError" || e instanceof ST.AuthError);

  /* ---------- boot ---------- */
  async function boot() {
    window.addEventListener("online", () => { S.online = true; render(); });
    window.addEventListener("offline", () => { S.online = false; render(); });
    window.addEventListener("beforeinstallprompt", e => { e.preventDefault(); S.installEvt = e; render(); });
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
    try {
      if (S.mode === "demo") await useDemo(false);
      else if (S.mode === "google") makeGoogle();
    } catch (e) { S.error = e.message; }
    $("#boot").hidden = true; $("#app").hidden = false; render();
  }
  async function useDemo(announce) {
    S.store = ST.LocalStore(); await S.store.init(); S.mode = "demo"; LS.set("amm-mode", "demo"); S.connected = true;
    await loadAll(); if (announce) toast("Demo mode: data stays on this tablet", "ok");
  }
  function clientId() { return LS.get("amm-client-id", "") || C.googleClientId || ""; }
  function makeGoogle() { S.store = ST.GoogleStore(clientId()); S.mode = "google"; S.connected = false; }
  async function connectGoogle() {
    if (!clientId()) { S.view = "settings"; render(); toast("First paste your Google Client ID in Settings", "bad"); return; }
    if (!S.online) { toast("You're offline. Connect to the internet first.", "bad"); return; }
    if (!S.store || S.store.mode !== "google") makeGoogle();
    S.busy = true; render();
    try {
      if (S.connected) await S.store.reconnect(); else await S.store.init();
      S.connected = true; LS.set("amm-mode", "google"); S.error = "";
      await loadAll(); toast("Connected to your Google Sheet ✓", "ok");
    } catch (e) { S.error = e.message; toast(e.message, "bad"); }
    S.busy = false; render();
  }
  async function loadAll() {
    const [ex, inc, st] = await Promise.all([S.store.list("expense"), S.store.list("income"), S.store.getSettings()]);
    S.expenses = ex; S.income = inc;
    S.settings = Object.assign({ incomeSources: [], speechLang: C.speechLang }, st || {});
    S.ready = true;
  }
  async function refresh() {
    if (!S.store || !S.connected) return;
    S.busy = true; render();
    try { await loadAll(); toast("Up to date", "ok"); } catch (e) { handleErr(e); }
    S.busy = false; render();
  }
  function handleErr(e) {
    if (isAuthErr(e)) { S.connected = false; S.error = e.message; }
    toast(e.message || String(e), "bad");
  }

  /* ---------- render ---------- */
  function render() {
    renderNav(); renderTop(); renderBanner(); renderView();
  }
  function navItem(id, icon, name, color) {
    return `<button class="nav-item ${S.view === id ? "on" : ""}" style="--c:${esc(color)}" data-act="go" data-v="${esc(id)}"><span class="ic">${icon}</span><span>${esc(name)}</span></button>`;
  }
  function renderNav() {
    $("#nav").innerHTML = `<div class="brand"><img src="icon-192.png" alt="">Money Manager</div>` +
      navItem("home", "📊", "Home", "#8b5cf6") + `<div class="nav-sep"></div>` +
      TABS.map(t => navItem(t.id, t.icon, innerWidth < 900 ? t.short : t.name, t.color)).join("") + `<div class="nav-sep"></div>` +
      navItem("income", "💰", "Income", "#10b981") + navItem("settings", "⚙️", "Settings", "#64748b");
  }
  function viewTitle() {
    if (S.view === "home") return "Dashboard";
    if (S.view === "income") return "Income";
    if (S.view === "settings") return "Settings";
    const t = tabById(S.view); return t ? t.name : "";
  }
  function renderTop() {
    let pill;
    if (!S.mode) pill = "";
    else if (S.mode === "demo") pill = `<span class="pill warn">🧪 Demo · this tablet only</span>`;
    else if (S.connected) pill = `<span class="pill ok">🔒 Google · private</span>`;
    else pill = `<span class="pill bad">🔒 Locked</span>`;
    if (!S.online) pill += ` <span class="pill bad">📴 Offline</span>`;
    $("#top").innerHTML = `<h1>${esc(viewTitle())}</h1>${pill}
      ${S.mode && S.connected ? `<button class="btn-ghost btn-sm" data-act="refresh" ${S.busy ? "disabled" : ""} aria-label="Refresh">${S.busy ? "⏳" : "↻"} Refresh</button>` : ""}`;
  }
  function renderBanner() {
    let h = "";
    if (!S.online && S.mode === "google") h += `<div class="banner bad"><div class="grow">📴 <b>You're offline.</b> Nothing can be saved until you're back online. Your list may be out of date.</div></div>`;
    if (S.mode === "google" && !S.connected) h += `<div class="banner info"><div class="grow">🔒 <b>Your data is locked.</b> Tap Connect to open your private Google Sheet.${S.error ? `<div class="note">${esc(S.error)}</div>` : ""}</div><button class="btn-pri" data-act="connect" ${S.busy ? "disabled" : ""}>${S.busy ? "Connecting…" : "Connect Google"}</button></div>`;
    $("#banner").innerHTML = h;
  }
  function renderView() {
    const v = $("#view");
    if (!S.mode) { v.innerHTML = welcomeView(); return; }
    if (S.view === "settings") { v.innerHTML = settingsView(); return; }
    if (!S.ready) { v.innerHTML = `<div class="card empty"><div class="big">🔒</div>Connect to see your entries.</div>`; return; }
    if (S.view === "home") v.innerHTML = homeView();
    else if (S.view === "income") v.innerHTML = incomeView();
    else v.innerHTML = tabView(tabById(S.view));
  }

  function welcomeView() {
    return `<div class="welcome"><div class="card">
      <h2 style="font-size:24px">👋 Welcome, Arunesh</h2>
      <p class="note" style="font-size:16px">Choose where your entries are kept. You can change this later in Settings.</p>
      <button class="choice" data-act="start-demo"><span class="big">🧪</span><span><b>Try it first (demo)</b><span>Entries stay only on this tablet. Good for testing voice and the screens. No sign-in.</span></span></button>
      <button class="choice" data-act="start-google"><span class="big">🔒</span><span><b>Use my Google account (private)</b><span>Entries go into your own Google Sheet; receipts go to a Drive folder. The app can only see files it creates.</span></span></button>
    </div></div>`;
  }

  function statCard(k, v, s, color) { return `<div class="stat" style="--c:${esc(color)}"><div class="k">${esc(k)}</div><div class="v">${esc(v)}</div>${s ? `<div class="s">${esc(s)}</div>` : ""}</div>`; }
  function micBlock(label, sub, act, disabled) {
    return `<div class="actions"><button class="mic" data-act="${act}" aria-label="${esc(label)}" ${disabled ? "disabled" : ""}>🎤</button>
      <div class="mic-label"><b>${esc(label)}</b><span>${esc(sub)}</span></div><span style="flex:1"></span>
      <button class="btn-pri" data-act="${act === "mic-income" ? "add-income" : "add-expense"}" ${disabled ? "disabled" : ""}>＋ Add manually</button></div>`;
  }

  function homeView() {
    const mr = periodRange("month"), mEx = S.expenses.filter(r => inRange(r.date, mr)), mIn = S.income.filter(r => inRange(r.date, mr));
    const yr = periodRange("year");
    const now = new Date();
    const perTab = TABS.map(t => ({ t, v: sum(mEx.filter(r => r.tabId === t.id)) }));
    const maxT = Math.max(1, ...perTab.map(x => x.v));
    const perSrc = S.settings.incomeSources.filter(s => !s.hidden).map(s => ({ s, v: sum(mIn.filter(r => r.sourceId === s.id)) }));
    const maxS = Math.max(1, ...perSrc.map(x => x.v));
    const latest = sortRows([...S.expenses.map(r => Object.assign({ _k: "expense" }, r)), ...S.income.map(r => Object.assign({ _k: "income" }, r))]).slice(0, 8);
    return `
      <div class="note" style="margin:-4px 0 8px">${now.toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}</div>
      <div class="grid g4">
        ${statCard("Spent this month", rupees(sum(mEx)), `${mEx.length} entries`, "#ec4899")}
        ${statCard("Income this month", rupees(sum(mIn)), `${mIn.length} entries`, "#10b981")}
        ${statCard("Spent this year", rupees(sum(S.expenses.filter(r => inRange(r.date, yr)))), "", "#6366f1")}
        ${statCard("All-time spent", rupees(sum(S.expenses)), `${S.expenses.length} entries`, "#f59e0b")}
      </div>
      <div class="card">${micBlock("Say an expense", "e.g. “Spent 450 on taxi yesterday under Personal”", "mic-home")}</div>
      <div class="grid g2">
        <div class="card"><h2>Spent by tab · this month</h2>
          ${perTab.map(({ t, v }) => `<div class="bar" style="--c:${t.color}" data-act="go" data-v="${t.id}"><span class="lab">${t.icon} ${esc(t.name)}</span><div class="track"><div class="fill" style="width:${(v / maxT * 100).toFixed(1)}%"></div></div><b>${rupees(v)}</b></div>`).join("")}
        </div>
        <div class="card"><h2>Income by source · this month</h2>
          ${perSrc.length ? perSrc.map(({ s, v }) => `<div class="bar" style="--c:${esc(s.color)}" data-act="go-src" data-v="${esc(s.id)}"><span class="lab">💰 ${esc(s.name)}</span><div class="track"><div class="fill" style="width:${(v / maxS * 100).toFixed(1)}%"></div></div><b>${rupees(v)}</b></div>`).join("")
            : `<div class="empty">No income sources yet.<br><button class="btn-sm btn-pri" style="margin-top:10px" data-act="go" data-v="income">Add income sources</button></div>`}
        </div>
      </div>
      <div class="card"><h2>Latest entries</h2>${latest.length ? `<ul class="list">${latest.map(r => itemRow(r, r._k, true)).join("")}</ul>` : `<div class="empty"><div class="big">🌱</div>No entries yet. Tap the mic to add your first one.</div>`}</div>`;
  }

  function itemRow(r, kind, showWhere) {
    const d = shortDate(r.date || today());
    const where = kind === "expense" ? (() => { const t = tabById(r.tabId) || { name: r.tabName || "?", color: "#888", icon: "❔" }; return `<span class="tag" style="--c:${t.color}">${t.icon} ${esc(t.short || t.name)}</span>`; })()
      : `<span class="tag" style="--c:${esc(srcColor(r.sourceId))}">💰 ${esc(srcName(r))}</span>`;
    const title = kind === "expense" ? r.description : ([r.payer, r.service].filter(Boolean).join(" · ") || "Income");
    return `<li class="item" data-act="edit" data-k="${kind}" data-id="${esc(r.id)}">
      <div class="dt"><b>${d.d}</b><span>${d.m}${d.y !== new Date().getFullYear() ? " " + String(d.y).slice(2) : ""}</span></div>
      <div class="body"><div class="t">${esc(title || "(no description)")}</div><div class="m">${showWhere ? where : ""}${r.receiptId ? `<span>📎 receipt</span>` : ""}${kind === "income" && r.notes ? `<span>${esc(r.notes)}</span>` : ""}</div></div>
      <div class="amt ${kind === "income" ? "inc" : ""}">${kind === "income" ? "+" : ""}${rupees(r.amountPaise)}</div></li>`;
  }

  function filtersBar(color) {
    const ps = ["month", "lastmonth", "year", "all"];
    const ym = S.period.startsWith("ym:") ? S.period.slice(3) : "";
    return `<div class="filters" style="--c:${color}">
      ${ps.map(p => `<button class="chip ${S.period === p ? "on" : ""}" data-act="period" data-v="${p}">${periodLabel(p)}</button>`).join("")}
      <input type="month" aria-label="Pick a month" data-f="month" value="${esc(ym)}" class="${ym ? "chip on" : ""}">
      <input type="search" placeholder="🔍 Search" aria-label="Search" data-f="q" value="${esc(S.q)}">
    </div>`;
  }
  function filterRows(rows, kind) {
    const rg = periodRange(S.period), q = S.q.trim().toLowerCase();
    return sortRows(rows.filter(r => inRange(r.date, rg) && (!q || [r.description, r.payer, r.service, r.notes, (r.amountPaise / 100).toString(), r.receiptName].join(" ").toLowerCase().includes(q))));
  }

  function tabView(t) {
    const rows = S.expenses.filter(r => r.tabId === t.id);
    const td = today(), mr = periodRange("month"), yr = periodRange("year");
    const shown = filterRows(rows, "expense");
    return `<div class="hero" style="--c:${t.color}">
        <div class="hero-top"><div class="hero-ic">${t.icon}</div><div><h2>${esc(t.name)}</h2><div class="note" style="color:#fffc">Expenses only for this account</div></div></div>
        <div class="nums">
          <div class="n"><span>Today</span><b>${rupees(sum(rows.filter(r => r.date === td)))}</b></div>
          <div class="n"><span>This month</span><b>${rupees(sum(rows.filter(r => inRange(r.date, mr))))}</b></div>
          <div class="n"><span>This year</span><b>${rupees(sum(rows.filter(r => inRange(r.date, yr))))}</b></div>
          <div class="n"><span>All time</span><b>${rupees(sum(rows))}</b></div>
        </div></div>
      <div class="card">${micBlock("Tap to speak", "e.g. “Spent 200 rupees on lunch today”", "mic-tab")}</div>
      <div class="card">${filtersBar(t.color)}
        <div class="sum"><span>${shown.length} entries · ${esc(periodLabel(S.period))}</span><b>${rupees(sum(shown))}</b></div>
        ${shown.length ? `<ul class="list">${shown.map(r => itemRow(r, "expense", false)).join("")}</ul>` : `<div class="empty"><div class="big">${t.icon}</div>No ${esc(t.name)} expenses for ${esc(periodLabel(S.period).toLowerCase())}.</div>`}
        <div class="actions" style="margin-top:12px"><button class="btn-ghost btn-sm" data-act="csv" data-k="expense" data-tab="${t.id}">⬇ Export these to CSV</button></div>
      </div>`;
  }

  function incomeView() {
    const srcs = S.settings.incomeSources.filter(s => !s.hidden);
    if (!srcs.length) return `<div class="card"><div class="empty"><div class="big">💰</div><b style="font-size:18px">Add your income sources</b><p>These become the big buttons you tap before recording income, for example a client, a business or “Other Income”.</p></div>
      ${sourceAddForm()}</div>`;
    const sel = S.incomeSource !== "all" ? srcById(S.incomeSource) : null;
    const mr = periodRange("month");
    const rows = S.income.filter(r => !sel || r.sourceId === sel.id);
    const shown = filterRows(rows, "income");
    const c = sel ? sel.color : "#10b981";
    return `<div class="card"><h2>1 · Choose where the money came from</h2>
        <div class="sources">${srcs.map(s => `<button class="src ${S.incomeSource === s.id ? "on" : ""}" style="--c:${esc(s.color)}" data-act="pick-src" data-v="${esc(s.id)}">${esc(s.name)}<small>${rupees(sum(S.income.filter(r => r.sourceId === s.id && inRange(r.date, mr))))} this month</small></button>`).join("")}
          <button class="src ${S.incomeSource === "all" ? "on" : ""}" style="--c:#64748b" data-act="pick-src" data-v="all">All sources<small>view only</small></button></div>
        <details style="margin-top:8px"><summary class="note" style="cursor:pointer;padding:8px 0">＋ Add another source</summary>${sourceAddForm()}</details>
        <div class="note">Rename, hide or delete sources in <a href="#" data-act="go" data-v="settings">Settings</a>.</div></div>
      <div class="hero" style="--c:${esc(c)}"><div class="hero-top"><div class="hero-ic">💰</div><div><h2>${esc(sel ? sel.name : "All income")}</h2></div></div>
        <div class="nums"><div class="n"><span>This month</span><b>${rupees(sum(rows.filter(r => inRange(r.date, mr))))}</b></div>
        <div class="n"><span>This year</span><b>${rupees(sum(rows.filter(r => inRange(r.date, periodRange("year")))))}</b></div>
        <div class="n"><span>All time</span><b>${rupees(sum(rows))}</b></div></div></div>
      <div class="card"><h2>2 · Record income</h2>${micBlock(sel ? "Tap to speak" : "Pick a source above first", "e.g. “Received 5,000 from ABC Technologies for recruitment services”", "mic-income", !sel)}</div>
      <div class="card">${filtersBar(c)}
        <div class="sum"><span>${shown.length} entries · ${esc(periodLabel(S.period))}</span><b>${rupees(sum(shown))}</b></div>
        ${shown.length ? `<ul class="list">${shown.map(r => itemRow(r, "income", !sel)).join("")}</ul>` : `<div class="empty">No income for ${esc(periodLabel(S.period).toLowerCase())}.</div>`}
        <div class="actions" style="margin-top:12px"><button class="btn-ghost btn-sm" data-act="csv" data-k="income" data-src="${esc(sel ? sel.id : "")}">⬇ Export these to CSV</button></div></div>`;
  }
  function sourceAddForm() {
    return `<div class="set-row"><div class="grow"><input data-f="newsrc" maxlength="60" placeholder="New source name, e.g. Other Income"></div>
      <label class="toggle"><input type="checkbox" data-f="newsrc-detail"> Must describe each entry</label>
      <button class="btn-pri" data-act="add-src">＋ Add source</button></div>`;
  }

  function settingsView() {
    const info = S.store ? S.store.info() : {};
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    let topLevel; try { topLevel = window.top === window.self; } catch (e) { topLevel = false; }
    const chk = (n, ok) => `<div class="c"><span>${esc(n)}</span><span class="pill ${ok ? "ok" : "bad"}">${ok ? "OK" : "No"}</span></div>`;
    const srcs = S.settings.incomeSources;
    return `
      <div class="card"><h2>🔐 Where your data is kept</h2>
        <div class="set-row"><div class="grow"><b>${esc(info.label || "Not chosen yet")}</b>
          ${S.mode === "demo" ? `<div class="note">Entries stay only in this browser on this tablet. Clearing Chrome data deletes them. Export a CSV before switching.</div>` : ""}
          ${S.mode === "google" && info.sheetUrl ? `<div class="note"><a href="${esc(info.sheetUrl)}" target="_blank" rel="noopener">Open my private Google Sheet ↗</a></div>` : ""}</div>
          ${S.mode !== "demo" ? `<button class="btn-ghost btn-sm" data-act="start-demo">Use demo mode</button>` : ""}</div>
        <label for="cid">Google Client ID (public ID from Google Cloud, not a password)</label>
        <input id="cid" data-f="cid" value="${esc(clientId())}" placeholder="123456789-abc.apps.googleusercontent.com" autocomplete="off" spellcheck="false">
        <div class="actions" style="margin-top:10px">
          <button class="btn-pri" data-act="save-cid">Save ID</button>
          <button class="btn-ok" data-act="connect" ${S.busy ? "disabled" : ""}>${S.mode === "google" && S.connected ? "Reconnect Google" : "Connect Google"}</button>
          ${S.mode === "google" ? `<button class="btn-ghost" data-act="signout">Sign out</button>` : ""}
        </div>
        <p class="note">Permission requested: <b>drive.file</b> only. The app can only see the Sheet and receipts folder it creates. It can't see the rest of your Drive, your Gmail or anything else.</p>
      </div>

      <div class="card"><h2>💰 Income sources (buttons on the Income tab)</h2>
        ${S.ready ? (srcs.length ? srcs.map(s => `<div class="set-row" style="--c:${esc(s.color)}"><span class="dot"></span>
            <div class="grow"><input data-f="srcname" data-id="${esc(s.id)}" value="${esc(s.name)}" maxlength="60" aria-label="Source name"></div>
            <label class="toggle"><input type="checkbox" data-f="srcdetail" data-id="${esc(s.id)}" ${s.needsDetail ? "checked" : ""}> Must describe</label>
            <button class="btn-sm ${s.hidden ? "btn-pri" : "btn-ghost"}" data-act="toggle-src" data-v="${esc(s.id)}">${s.hidden ? "Show" : "Hide"}</button>
            <button class="btn-sm btn-bad" data-act="del-src" data-v="${esc(s.id)}">Delete</button></div>`).join("") : `<p class="note">None yet.</p>`) + sourceAddForm()
          : `<p class="note">Connect first to manage sources.</p>`}
      </div>

      <div class="card"><h2>🎤 Voice</h2>
        <label for="lang">Speech language</label>
        <select id="lang" data-f="lang">${[["en-IN", "English (India)"], ["hi-IN", "Hindi"], ["en-US", "English (US)"]].map(([v, n]) => `<option value="${v}" ${S.settings.speechLang === v ? "selected" : ""}>${n}</option>`).join("")}</select>
        <div class="checks" style="margin-top:10px">${chk("Secure HTTPS page", window.isSecureContext)}${chk("Running as its own page (not inside a frame)", topLevel)}${chk("Speech recognition available", !!SR)}${chk("Microphone API available", !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia))}</div>
        <p class="note">Voice uses Chrome's built-in speech service. It's free and needs internet. Chrome sends your audio to Google to turn it into text; this app never stores audio.</p>
      </div>

      <div class="card"><h2>📦 Backup, export &amp; import</h2>
        <div class="actions">
          <button class="btn-pri" data-act="csv" data-k="expense" ${S.ready ? "" : "disabled"}>⬇ All expenses CSV</button>
          <button class="btn-pri" data-act="csv" data-k="income" ${S.ready ? "" : "disabled"}>⬇ All income CSV</button>
          <button class="btn-ghost" data-act="import" ${S.ready ? "" : "disabled"}>⬆ Import CSV</button>
        </div>
        <p class="note">Import accepts this app's own CSV exports and your OLD app's sheet (File → Download → CSV on the “Expenses” tab). Rows already imported are skipped. Your old sheet is never changed.</p>
        <input type="file" id="importFile" accept=".csv,text/csv" hidden>
      </div>

      <div class="card"><h2>📲 Install</h2>
        ${S.installEvt ? `<button class="btn-ok" data-act="install">Install on home screen</button>` : `<p class="note">In Chrome: tap ⋮ (top right) → <b>Add to Home screen</b> → <b>Install</b>. If you use “Desktop site”, turn it off first.</p>`}
        <p class="note">Version ${esc(C.version)} · nothing is shared publicly · no paid services.</p>
      </div>`;
  }

  /* ---------- voice ---------- */
  const SR_HELP = {
    "not-allowed": "Microphone is blocked for this site. Tap the icon left of the web address → Permissions → Microphone → Allow, then try again.",
    "service-not-allowed": "Chrome's speech service is blocked. Make sure the Google app is installed and up to date.",
    "no-speech": "I didn't hear anything. Tap the mic and start speaking within a few seconds.",
    "audio-capture": "No microphone input. Another app may be using the mic.",
    "network": "Voice needs internet. Check your connection and try again.",
    "language-not-supported": "This language isn't available. Choose English (India) in Settings.",
  };
  let rec = null, recCancelled = false;
  function listen(onText) {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { toast("Voice isn't available in this browser. Use “Add manually”.", "bad"); return; }
    if (rec) return;
    recCancelled = false;
    const ov = $("#listen");
    ov.innerHTML = `<div class="orb">🎤</div><div class="say" id="lsay">Starting…</div><div class="live" id="llive"></div>
      <div class="actions" style="justify-content:center"><button class="btn-ok" data-act="lstop">✓ Done</button><button class="btn-ghost" data-act="lcancel">Cancel</button></div>
      <div class="hint">Speak naturally. Nothing is saved until you check the draft and tap Save.</div>`;
    ov.hidden = false;
    rec = new SR(); rec.lang = S.settings.speechLang || "en-IN"; rec.interimResults = true; rec.continuous = false; rec.maxAlternatives = 1;
    let finalText = "", interim = "";
    rec.onstart = () => { $("#lsay").textContent = "Listening… speak now"; };
    rec.onresult = e => {
      interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) { const r = e.results[i]; if (r.isFinal) finalText += r[0].transcript; else interim += r[0].transcript; }
      $("#llive").innerHTML = `<b>${esc(finalText)}</b> ${esc(interim)}`;
    };
    let recErr = null;
    rec.onerror = e => { if (e.error !== "aborted") recErr = e.error; };
    rec.onend = () => {
      rec = null; ov.hidden = true;
      if (recCancelled) { toast("Cancelled. Nothing was changed."); return; }
      const text = (finalText || interim).trim();
      if (text) onText(text);
      else if (recErr) toast(`Voice error (${recErr}): ${SR_HELP[recErr] || "Please try again or add manually."}`, "bad");
      else toast(SR_HELP["no-speech"], "bad");
    };
    try { rec.start(); } catch (err) { rec = null; ov.hidden = true; toast(err.message, "bad"); }
  }

  function parseCtx() { return { tabs: TABS, now: new Date() }; }
  function handleSpokenExpense(text, currentTab) {
    const p = P.parseExpense(text, parseCtx());
    if (p.intent === "cancel") return toast("Cancelled");
    if (p.intent === "save" || p.intent === "correct") return toast("There's no draft open. Say the expense first.", "bad");
    if (p.intent === "show") return applyShow(p);
    if (p.intent === "income-hint") { toast("That sounds like income. Opening the Income tab."); S.view = "income"; render(); return; }
    const flags = p.flags.slice();
    let tabId = p.tabId || currentTab || null;
    if (p.tabId && currentTab && p.tabId !== currentTab) flags.push(["warn", `You said “${tabById(p.tabId).name}” while on the ${tabById(currentTab).name} tab. I used ${tabById(p.tabId).name}. Check this is right.`]);
    openDraft({ kind: "expense", tabId, date: p.date, amount: p.amount, description: p.description, heard: text, flags, method: "voice" });
  }
  function handleSpokenIncome(text) {
    const p = P.parseIncome(text, parseCtx());
    if (p.intent === "cancel") return toast("Cancelled");
    if (p.intent === "save" || p.intent === "correct") return toast("There's no draft open. Say the income first.", "bad");
    if (p.intent === "show") return applyShow(Object.assign(p, { kind: "income" }));
    openDraft({ kind: "income", sourceId: S.incomeSource, date: p.date, amount: p.amount, payer: p.payer, service: p.service, heard: text, flags: p.flags, method: "voice" });
  }
  function applyShow(p) {
    let period = p.period;
    if (period.startsWith("m:")) { const n = new Date(), mi = +period.slice(2); const y = mi > n.getMonth() ? n.getFullYear() - 1 : n.getFullYear(); period = `ym:${y}-${String(mi + 1).padStart(2, "0")}`; }
    S.period = period; S.q = "";
    S.view = p.kind === "income" ? "income" : (p.tabId || (tabById(S.view) ? S.view : "home"));
    if (S.view === "home") toast(`Say a tab name too, e.g. “Show Personal expenses this month”. Showing the dashboard.`);
    render();
  }
  function handleSpokenInDraft(text) {
    const p = D.kind === "expense" ? P.parseExpense(text, parseCtx()) : P.parseIncome(text, parseCtx());
    if (p.intent === "cancel") return closeDraft();
    if (p.intent === "save") return saveDraft();
    if (p.intent === "correct") { D[p.field] = p.value; D.flags = [["ok", `Changed ${p.field} to ${p.field === "amount" ? "₹" + p.value : p.value}.`]]; D.heard = text; return renderSheet(); }
    if (p.intent === "show" || p.intent === "income-hint") { D.flags = [["warn", "I didn't understand that as a change. Try “Change amount to 250”."]]; return renderSheet(); }
    // re-dictation: overwrite only what was heard
    if (p.amount != null) D.amount = p.amount;
    if (D.kind === "expense") { if (p.description) D.description = p.description; if (p.tabId) D.tabId = p.tabId; }
    else { if (p.payer) D.payer = p.payer; if (p.service) D.service = p.service; }
    if (!/assumed today/.test(JSON.stringify(p.flags))) D.date = p.date;
    D.heard = text; D.flags = p.flags.filter(f => !/assumed today/.test(f[1])); renderSheet();
  }

  /* ---------- draft sheet ---------- */
  function openDraft(o) {
    const existing = o.rec;
    D = {
      kind: o.kind, isNew: !existing, id: existing ? existing.id : ST.uid(),
      tabId: existing ? existing.tabId : (o.tabId || null),
      sourceId: existing ? existing.sourceId : (o.sourceId && o.sourceId !== "all" ? o.sourceId : null),
      date: existing ? existing.date : (o.date || today()),
      amount: existing ? existing.amountPaise / 100 : (o.amount != null ? o.amount : ""),
      description: existing ? existing.description || "" : (o.description || ""),
      payer: existing ? existing.payer || "" : (o.payer || ""), service: existing ? existing.service || "" : (o.service || ""),
      notes: existing ? existing.notes || "" : "",
      receipt: existing && existing.receiptId ? { receiptId: existing.receiptId, receiptName: existing.receiptName, receiptLink: existing.receiptLink } : null,
      oldReceiptId: existing ? existing.receiptId : null,
      pendingFile: null, uploaded: null, removeReceipt: false,
      heard: o.heard || "", flags: o.flags || [], method: existing ? existing.entryMethod : (o.method || "manual"),
      createdAt: existing ? existing.createdAt : null,
      saving: false, progress: 0, error: "", authErr: false,
    };
    renderSheet(); $("#sheet").hidden = false;
    setTimeout(() => { const f = $("#sheet [data-f=amount]"); if (f && !D.amount) f.focus(); }, 60);
  }
  function closeDraft() { D = null; $("#sheet").hidden = true; }
  function renderSheet() {
    if (!D) return;
    const box = $("#sheet .sheet");
    const isEx = D.kind === "expense";
    const tab = isEx && tabById(D.tabId), src = !isEx && srcById(D.sourceId);
    const title = (D.isNew ? "New " : "Edit ") + (isEx ? "expense" : "income");
    const color = isEx ? (tab ? tab.color : "#6366f1") : (src ? src.color : "#10b981");
    const srcs = S.settings.incomeSources.filter(s => !s.hidden || s.id === D.sourceId);
    const rc = D.pendingFile ? { name: D.pendingFile.name, size: D.pendingFile.size, pending: true } : (D.receipt && !D.removeReceipt ? { name: D.receipt.receiptName } : null);
    box.style.setProperty("--c", color);
    box.innerHTML = `
      <div class="sheet-head"><h2 id="sheetTitle">${esc(title)}</h2><button class="mic" style="width:60px;height:60px;min-height:60px;flex:0 0 60px;font-size:26px" data-act="mic-draft" aria-label="Speak a correction" ${D.saving ? "disabled" : ""}>🎤</button></div>
      ${D.heard ? `<div class="heard">I heard: <b>“${esc(D.heard)}”</b></div>` : ""}
      ${D.flags.map(([k, m]) => `<div class="flag ${k}">${k === "ok" ? "✓" : k === "bad" ? "⛔" : "⚠️"} ${esc(m)}</div>`).join("")}
      <label>${isEx ? "Account tab" : "Income source"}</label>
      <div class="tabpick">${isEx ? TABS.map(t => `<button class="chip ${D.tabId === t.id ? "on" : ""}" style="--c:${t.color}" data-act="d-tab" data-v="${t.id}">${t.icon} ${esc(t.name)}</button>`).join("")
        : (srcs.length ? srcs.map(s => `<button class="chip ${D.sourceId === s.id ? "on" : ""}" style="--c:${esc(s.color)}" data-act="d-src" data-v="${esc(s.id)}">${esc(s.name)}</button>`).join("") : `<span class="note">Add an income source in Settings first.</span>`)}</div>
      <div class="row2">
        <div><label for="dAmt">Amount (₹)</label><input id="dAmt" class="amount-in" data-f="amount" type="number" inputmode="decimal" min="0.01" step="0.01" value="${esc(D.amount)}" placeholder="0"></div>
        <div><label for="dDate">Date</label><input id="dDate" data-f="date" type="date" max="${P.iso(new Date(Date.now() + 864e5))}" value="${esc(D.date)}"></div>
      </div>
      ${isEx ? `<label for="dDesc">Description</label><input id="dDesc" data-f="description" maxlength="200" value="${esc(D.description)}" placeholder="What was it for?">`
        : `<div class="row2"><div><label for="dPayer">From (client / payer)</label><input id="dPayer" data-f="payer" maxlength="120" value="${esc(D.payer)}"></div>
           <div><label for="dSvc">For (service / reason)${src && src.needsDetail ? " · required" : ""}</label><input id="dSvc" data-f="service" maxlength="160" value="${esc(D.service)}"></div></div>
           <label for="dNotes">Note (optional)</label><input id="dNotes" data-f="notes" maxlength="300" value="${esc(D.notes)}">`}
      <label>Receipt / invoice (optional · PDF, JPG, PNG, WEBP · max ${C.maxReceiptMB} MB)</label>
      ${rc ? `<div class="receipt"><span>📎</span><span class="nm">${esc(rc.name)}${rc.pending ? ` · ${(rc.size / 1048576).toFixed(1)} MB · uploads when you save` : ""}</span>
          ${!rc.pending ? `<button class="btn-sm btn-ghost" data-act="d-view-receipt">View</button>` : ""}<button class="btn-sm btn-ghost" data-act="d-rm-receipt">Remove</button></div>`
        : `<div class="actions"><button class="btn-ghost" data-act="d-pick-file">📷 Camera / 📁 file</button></div>`}
      <input type="file" id="dFile" accept="application/pdf,image/jpeg,image/png,image/webp" hidden>
      ${D.saving ? `<div class="progress"><div style="width:${Math.round(D.progress * 100)}%"></div></div><div class="note">${D.progress > 0 && D.progress < 1 ? "Uploading receipt… " + Math.round(D.progress * 100) + "%" : "Saving and waiting for confirmation…"}</div>` : ""}
      ${D.error ? `<div class="err">⛔ ${esc(D.error)}${D.authErr ? `<div style="margin-top:10px"><button class="btn-pri" data-act="d-reconnect">Reconnect Google, then Save again</button></div>` : ""}<div class="note">Your draft is kept. Nothing was saved twice.</div></div>` : ""}
      <div class="sheet-foot">
        ${!D.isNew ? `<button class="btn-bad" data-act="d-delete" ${D.saving ? "disabled" : ""}>🗑 Delete</button>` : ""}
        <span class="grow"></span>
        <button class="btn-ghost" data-act="d-cancel" ${D.saving ? "disabled" : ""}>Cancel</button>
        <button class="btn-ok" data-act="d-save" ${D.saving || (S.mode === "google" && !S.online) ? "disabled" : ""}>${D.saving ? "Saving…" : "✓ Save"}</button>
      </div>
      ${S.mode === "google" && !S.online ? `<div class="note" style="text-align:right">Offline: Save is turned off until you're back online.</div>` : ""}`;
  }
  function validateDraft() {
    const a = parseFloat(D.amount);
    if (!(a > 0)) return "Enter an amount above zero.";
    if (a > 100000000) return "That amount looks too large. Please check it.";
    if (Math.round(a * 100) / 100 !== a) return "Use at most 2 decimal places (paise).";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(D.date || "")) return "Choose a date.";
    if (D.kind === "expense") {
      if (!tabById(D.tabId)) return "Choose which account tab this expense belongs to.";
      if (!String(D.description).trim()) return "Add a short description.";
    } else {
      const s = srcById(D.sourceId); if (!s) return "Choose an income source.";
      if (s.needsDetail && !String(D.service).trim()) return `“${s.name}” needs a short description in the “For” box.`;
    }
    return "";
  }
  function safeFileName(name) {
    const ext = (name.match(/\.[a-z0-9]{2,5}$/i) || [""])[0].toLowerCase();
    const base = name.replace(/\.[^.]+$/, "").replace(/[^\w\- ]+/g, "").trim().slice(0, 50) || "receipt";
    const where = D.kind === "expense" ? (tabById(D.tabId) || {}).short : (srcById(D.sourceId) || {}).name;
    return `${D.date}_${String(where || "").replace(/[^\w\-]+/g, "-")}_${base}${ext}`;
  }
  async function saveDraft() {
    if (!D || D.saving) return; // double-tap guard
    const err = validateDraft(); if (err) { D.error = err; D.authErr = false; renderSheet(); return; }
    if (S.mode === "google" && !S.online) { D.error = "You're offline. Nothing was saved."; renderSheet(); return; }
    D.saving = true; D.error = ""; D.authErr = false; D.progress = 0; renderSheet();
    const d = D;
    try {
      let receipt = d.removeReceipt ? null : d.receipt;
      if (d.pendingFile && !d.uploaded) {
        d.uploaded = await S.store.uploadReceipt(d.pendingFile, { name: safeFileName(d.pendingFile.name), linkedId: d.id }, f => { d.progress = f; if (D === d) renderSheet(); });
      }
      if (d.uploaded) receipt = d.uploaded;
      const base = { id: d.id, date: d.date, amountPaise: Math.round(parseFloat(d.amount) * 100), receiptId: receipt ? receipt.receiptId : "", receiptName: receipt ? receipt.receiptName : "", receiptLink: receipt ? receipt.receiptLink : "", entryMethod: d.method };
      if (d.createdAt) base.createdAt = d.createdAt;
      const rec = d.kind === "expense"
        ? Object.assign(base, { tabId: d.tabId, tabName: tabById(d.tabId).name, description: String(d.description).trim() })
        : Object.assign(base, { sourceId: d.sourceId, sourceName: srcById(d.sourceId).name, payer: String(d.payer).trim(), service: String(d.service).trim(), notes: String(d.notes).trim() });
      const { record } = await S.store.save(d.kind, rec);
      if (d.oldReceiptId && d.oldReceiptId !== rec.receiptId) S.store.trashReceipt(d.oldReceiptId).catch(() => {});
      const arr = d.kind === "expense" ? S.expenses : S.income;
      const i = arr.findIndex(r => r.id === record.id); if (i >= 0) arr[i] = record; else arr.push(record);
      closeDraft(); render();
      toast(S.mode === "google" ? "Saved ✓ (confirmed by Google)" : "Saved ✓ (on this tablet)", "ok");
    } catch (e) {
      d.saving = false; d.error = e.message || String(e); d.authErr = isAuthErr(e);
      if (d.authErr) S.connected = false;
      if (D === d) renderSheet(); render();
    }
  }
  async function deleteDraftRecord() {
    const d = D; if (!d || d.isNew) return;
    const ok = await confirmDialog("Delete this entry?", `${rupees(Math.round(parseFloat(d.amount) * 100))} on ${longDate(d.date)} will be removed${d.receipt ? " and its receipt moved to the Drive bin" : ""}. This can't be undone from the app.`, "Delete", true);
    if (!ok) return;
    d.saving = true; renderSheet();
    try {
      await S.store.remove(d.kind, d.id);
      if (d.oldReceiptId) S.store.trashReceipt(d.oldReceiptId).catch(() => {});
      if (d.kind === "expense") S.expenses = S.expenses.filter(r => r.id !== d.id); else S.income = S.income.filter(r => r.id !== d.id);
      closeDraft(); render(); toast("Deleted", "ok");
    } catch (e) { d.saving = false; d.error = e.message; d.authErr = isAuthErr(e); renderSheet(); }
  }
  function pickFile(file) {
    if (!file || !D) return;
    if (!C.receiptTypes[file.type]) { D.error = `“${file.name}” isn't a PDF, JPG, PNG or WEBP file.`; renderSheet(); return; }
    if (file.size > C.maxReceiptMB * 1048576) { D.error = `That file is ${(file.size / 1048576).toFixed(1)} MB. The limit is ${C.maxReceiptMB} MB.`; renderSheet(); return; }
    if (!file.size) { D.error = "That file is empty."; renderSheet(); return; }
    D.pendingFile = file; D.uploaded = null; D.error = ""; renderSheet();
  }

  /* ---------- settings actions ---------- */
  async function saveSettings(msg) {
    try { await S.store.saveSettings(S.settings); if (msg) toast(msg, "ok"); }
    catch (e) { handleErr(e); }
  }
  async function addSource() {
    const inp = document.querySelector("[data-f=newsrc]"), det = document.querySelector("[data-f=newsrc-detail]");
    const name = (inp.value || "").trim().replace(/\s+/g, " ");
    if (!name) { toast("Type a source name first", "bad"); inp.focus(); return; }
    if (S.settings.incomeSources.some(s => s.name.toLowerCase() === name.toLowerCase())) { toast("That source already exists", "bad"); return; }
    const color = C.incomeColors[S.settings.incomeSources.length % C.incomeColors.length];
    S.settings.incomeSources.push({ id: "src_" + ST.uid().slice(0, 8), name, needsDetail: !!(det && det.checked) || /other/i.test(name), color, hidden: false });
    await saveSettings(`Added “${name}”`); render();
  }

  /* ---------- CSV ---------- */
  function cell(v) {
    let s = v == null ? "" : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // stop spreadsheet formula injection
    return `"${s.replace(/"/g, '""')}"`;
  }
  function downloadCsv(kind, rows, label) {
    const head = kind === "expense" ? ["Date", "Tab", "Description", "Amount INR", "Receipt name", "Receipt link", "Entry method", "ID", "Created at", "Updated at"]
      : ["Date", "Source", "From", "For", "Note", "Amount INR", "Receipt name", "Receipt link", "Entry method", "ID", "Created at", "Updated at"];
    const body = sortRows(rows).map(r => kind === "expense"
      ? [r.date, (tabById(r.tabId) || {}).name || r.tabName, r.description, (r.amountPaise / 100).toFixed(2), r.receiptName, r.receiptLink, r.entryMethod, r.id, r.createdAt, r.updatedAt]
      : [r.date, srcName(r), r.payer, r.service, r.notes, (r.amountPaise / 100).toFixed(2), r.receiptName, r.receiptLink, r.entryMethod, r.id, r.createdAt, r.updatedAt]);
    const csv = "﻿" + [head, ...body].map(row => row.map(cell).join(",")).join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    a.download = `arunesh-${kind}-${String(label || "all").toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${today()}.csv`;
    document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    toast(`Exported ${body.length} rows`, "ok");
  }
  function parseCsv(text) {
    const rows = []; let row = [], f = "", q = false;
    text = text.replace(/^﻿/, "");
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) { if (ch === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += ch; }
      else if (ch === '"') q = true;
      else if (ch === ",") { row.push(f); f = ""; }
      else if (ch === "\n" || ch === "\r") { if (ch === "\r" && text[i + 1] === "\n") i++; row.push(f); rows.push(row); row = []; f = ""; }
      else f += ch;
    }
    if (f || row.length) { row.push(f); rows.push(row); }
    return rows.filter(r => r.some(c => c.trim()));
  }
  function parseAnyDate(s, dmy) {
    s = String(s || "").trim(); if (!s) return null;
    let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/); if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
    m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/);
    if (m) { let [, a, b, y] = m; if (y.length === 2) y = "20" + y; const [d, mo] = dmy ? [a, b] : [b, a]; if (+mo > 12 || +d > 31) return null; return `${y}-${mo.padStart(2, "0")}-${d.padStart(2, "0")}`; }
    const x = new Date(s); return isNaN(x) ? null : P.iso(x);
  }
  function stripQuote(s) { return String(s || "").replace(/^'(?=[=+\-@])/, ""); }
  async function importCsv(file) {
    const rows = parseCsv(await file.text());
    if (rows.length < 2) { toast("That file has no rows.", "bad"); return; }
    const h = rows[0].map(x => x.trim().toLowerCase()), ix = n => h.indexOf(n);
    let kind, fmt;
    if (ix("division") >= 0 && ix("amount inr") >= 0) { kind = "expense"; fmt = "legacy"; }
    else if (ix("tab") >= 0 && ix("amount inr") >= 0) { kind = "expense"; fmt = "app"; }
    else if (ix("source") >= 0 && ix("amount inr") >= 0) { kind = "income"; fmt = "app"; }
    else { toast("I don't recognise these columns. Use the old app's “Expenses” sheet or this app's export.", "bad"); return; }
    const slashDates = rows.slice(1).some(r => /^\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}/.test((r[ix("date")] || "").trim()));
    let dmy = true;
    if (slashDates) dmy = await confirmDialog("How are dates written in this file?", "Choose “Day first” if 03/11/2025 means 3 November 2025 (usual in India). Choose “Keep it” for month first (03/11/2025 = 11 March 2025).", "Day first (DD/MM)", false);
    const recs = [], problems = []; const unknownDiv = new Set();
    for (const r of rows.slice(1)) {
      const g = n => (ix(n) >= 0 ? r[ix(n)] || "" : "").trim();
      const date = parseAnyDate(g("date"), dmy);
      const amt = parseFloat(g("amount inr").replace(/[₹,\s]/g, ""));
      if (!date || !(amt > 0)) { problems.push(r.join(" | ").slice(0, 80)); continue; }
      if (kind === "expense") {
        let tabId;
        if (fmt === "legacy") { const dv = g("division").toLowerCase().replace(/\s+/g, " "); tabId = C.legacyDivisionMap[dv]; if (!tabId) { unknownDiv.add(g("division")); continue; } }
        else { const t = TABS.find(t => t.name.toLowerCase() === g("tab").toLowerCase()); if (!t) { unknownDiv.add(g("tab")); continue; } tabId = t.id; }
        const desc = fmt === "legacy" ? [stripQuote(g("description")), g("category") ? `(${stripQuote(g("category"))})` : ""].filter(Boolean).join(" ") : stripQuote(g("description"));
        const link = fmt === "legacy" ? g("invoice url") : g("receipt link");
        recs.push({ id: fmt === "legacy" ? "old-" + (g("id") || `${date}-${amt}-${desc}`.replace(/\W+/g, "")) : g("id") || ST.uid(), tabId, tabName: tabById(tabId).name, date, amountPaise: Math.round(amt * 100), description: desc || "(imported)",
          receiptId: link ? (fmt === "legacy" ? "legacy:" + link : g("receipt name") ? link : "") : "", receiptName: link ? (g("receipt name") || "Old invoice link") : "", receiptLink: link, entryMethod: "import", createdAt: g("created at") || undefined });
      } else {
        const s = S.settings.incomeSources.find(s => s.name.toLowerCase() === g("source").toLowerCase());
        if (!s) { unknownDiv.add(g("source")); continue; }
        recs.push({ id: g("id") || ST.uid(), sourceId: s.id, sourceName: s.name, date, amountPaise: Math.round(amt * 100), payer: stripQuote(g("from")), service: stripQuote(g("for")), notes: stripQuote(g("note")), receiptId: "", receiptName: g("receipt name"), receiptLink: g("receipt link"), entryMethod: "import" });
      }
    }
    const existing = new Set((kind === "expense" ? S.expenses : S.income).map(r => r.id));
    const fresh = recs.filter(r => !existing.has(r.id));
    const msg = `${fresh.length} new ${kind} rows will be added. ${recs.length - fresh.length} already exist and will be skipped.` +
      (unknownDiv.size ? ` Skipped unknown ${kind === "expense" ? "tabs/divisions" : "sources"}: ${[...unknownDiv].join(", ")}.` : "") +
      (problems.length ? ` ${problems.length} rows had no valid date or amount and will be skipped.` : "");
    if (!fresh.length) { await confirmDialog("Nothing new to import", msg, "OK", false); return; }
    if (!(await confirmDialog("Import these rows?", msg, `Import ${fresh.length}`, false))) return;
    S.busy = true; render();
    try { const n = await S.store.bulkAdd(kind, fresh); await loadAll(); toast(`Imported ${n} rows ✓`, "ok"); }
    catch (e) { handleErr(e); }
    S.busy = false; render();
  }

  /* ---------- events ---------- */
  const ACT = {
    go: el => { S.view = el.dataset.v; S.q = ""; render(); scrollTo(0, 0); },
    "go-src": el => { S.view = "income"; S.incomeSource = el.dataset.v; render(); scrollTo(0, 0); },
    refresh, connect: connectGoogle,
    "start-demo": async () => {
      if (S.mode === "google" && !(await confirmDialog("Switch to demo mode?", "Your Google data stays safe in your Sheet. Demo entries are kept separately on this tablet only.", "Switch", false))) return;
      try { await useDemo(true); } catch (e) { toast(e.message, "bad"); } render();
    },
    "start-google": () => { S.mode = "google"; LS.set("amm-mode", "google"); makeGoogle(); S.ready = false; S.view = "settings"; render(); if (clientId()) connectGoogle(); else toast("Paste your Google Client ID, then tap Connect Google"); },
    "save-cid": () => {
      const v = (document.querySelector("[data-f=cid]").value || "").trim();
      if (v && !/^[\w-]+\.apps\.googleusercontent\.com$/.test(v)) { toast("That doesn't look like a Client ID. It ends with .apps.googleusercontent.com", "bad"); return; }
      LS.set("amm-client-id", v); if (S.mode === "google") makeGoogle(); toast("Client ID saved", "ok"); render();
    },
    signout: async () => {
      if (!(await confirmDialog("Sign out of Google?", "Your data stays in your Google Sheet. You'll need to tap Connect next time.", "Sign out", false))) return;
      if (S.store && S.store.signOut) S.store.signOut();
      S.connected = false; S.ready = false; S.expenses = []; S.income = []; render();
    },
    install: async () => { if (!S.installEvt) return; S.installEvt.prompt(); await S.installEvt.userChoice; S.installEvt = null; render(); },
    period: el => { S.period = el.dataset.v; render(); },
    "pick-src": el => { S.incomeSource = el.dataset.v; render(); },
    "mic-home": () => listen(t => handleSpokenExpense(t, null)),
    "mic-tab": () => listen(t => handleSpokenExpense(t, S.view)),
    "mic-income": () => listen(handleSpokenIncome),
    "add-expense": () => openDraft({ kind: "expense", tabId: tabById(S.view) ? S.view : null, method: "manual" }),
    "add-income": () => openDraft({ kind: "income", sourceId: S.incomeSource, method: "manual" }),
    edit: el => {
      const arr = el.dataset.k === "expense" ? S.expenses : S.income, r = arr.find(x => x.id === el.dataset.id);
      if (r) openDraft({ kind: el.dataset.k, rec: r });
    },
    csv: el => {
      const k = el.dataset.k; let rows = k === "expense" ? S.expenses : S.income, label = "all";
      if (el.dataset.tab) { rows = rows.filter(r => r.tabId === el.dataset.tab); rows = filterRows(rows); label = tabById(el.dataset.tab).short + "-" + periodLabel(S.period); }
      else if (el.dataset.src !== undefined) { if (el.dataset.src) rows = rows.filter(r => r.sourceId === el.dataset.src); rows = filterRows(rows); label = (el.dataset.src ? srcById(el.dataset.src).name : "all") + "-" + periodLabel(S.period); }
      downloadCsv(k, rows, label);
    },
    import: () => { const f = $("#importFile"); f.value = ""; f.onchange = () => f.files[0] && importCsv(f.files[0]); f.click(); },
    "add-src": addSource,
    "toggle-src": async el => { const s = srcById(el.dataset.v); if (!s) return; s.hidden = !s.hidden; if (S.incomeSource === s.id) S.incomeSource = "all"; await saveSettings(s.hidden ? "Hidden" : "Shown"); render(); },
    "del-src": async el => {
      const s = srcById(el.dataset.v); if (!s) return;
      const used = S.income.filter(r => r.sourceId === s.id).length;
      if (used) { await confirmDialog("Can't delete a source that has entries", `“${s.name}” has ${used} income entries. Tap Hide instead to remove its button but keep the history.`, "OK", false); return; }
      if (!(await confirmDialog(`Delete “${s.name}”?`, "This removes the button. It has no entries.", "Delete", true))) return;
      S.settings.incomeSources = S.settings.incomeSources.filter(x => x.id !== s.id); if (S.incomeSource === s.id) S.incomeSource = "all";
      await saveSettings("Deleted"); render();
    },
    lstop: () => rec && rec.stop(),
    lcancel: () => { if (rec) { recCancelled = true; rec.abort(); } },
    "mic-draft": () => listen(handleSpokenInDraft),
    "d-tab": el => { D.tabId = el.dataset.v; renderSheet(); },
    "d-src": el => { D.sourceId = el.dataset.v; renderSheet(); },
    "d-pick-file": () => { const f = $("#dFile"); f.value = ""; f.onchange = () => pickFile(f.files[0]); f.click(); },
    "d-rm-receipt": () => { if (D.pendingFile) { D.pendingFile = null; D.uploaded = null; } else D.removeReceipt = true; renderSheet(); },
    "d-view-receipt": async () => { try { await S.store.openReceipt(D.receipt); } catch (e) { toast(e.message, "bad"); } },
    "d-cancel": async () => { if (D.isNew && (D.amount || D.description) && !(await confirmDialog("Discard this draft?", "Nothing has been saved yet.", "Discard", true))) return; closeDraft(); },
    "d-save": saveDraft,
    "d-delete": deleteDraftRecord,
    "d-reconnect": async () => { try { await S.store.reconnect(); S.connected = true; D.error = ""; D.authErr = false; renderSheet(); render(); saveDraft(); } catch (e) { D.error = e.message; renderSheet(); } },
  };
  document.addEventListener("click", e => {
    const el = e.target.closest("[data-act]"); if (!el || el.disabled) return;
    if (el.tagName === "A") e.preventDefault();
    const fn = ACT[el.dataset.act]; if (fn) fn(el, e);
  });
  document.addEventListener("input", e => {
    const f = e.target.dataset && e.target.dataset.f; if (!f) return;
    if (D && e.target.closest("#sheet") && ["amount", "date", "description", "payer", "service", "notes"].includes(f)) { D[f] = e.target.value; return; }
    if (f === "q") { S.q = e.target.value; clearTimeout(ACT._qt); ACT._qt = setTimeout(() => { const pos = e.target.selectionStart; renderView(); const n = document.querySelector("[data-f=q]"); if (n) { n.focus(); try { n.setSelectionRange(pos, pos); } catch (x) {} } }, 250); }
  });
  document.addEventListener("change", async e => {
    const f = e.target.dataset && e.target.dataset.f; if (!f) return;
    if (f === "month" && e.target.value) { S.period = "ym:" + e.target.value; render(); }
    if (f === "lang") { S.settings.speechLang = e.target.value; await saveSettings("Voice language saved"); }
    if (f === "srcname") { const s = srcById(e.target.dataset.id), v = e.target.value.trim(); if (s && v && v !== s.name) { s.name = v; await saveSettings("Renamed"); render(); } }
    if (f === "srcdetail") { const s = srcById(e.target.dataset.id); if (s) { s.needsDetail = e.target.checked; await saveSettings("Saved"); } }
  });
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && !$("#sheet").hidden && D && !D.saving) closeDraft();
    if (e.key === "Enter" && D && e.target.closest && e.target.closest("#sheet") && e.target.tagName === "INPUT") { e.preventDefault(); saveDraft(); }
  });
  window.addEventListener("resize", () => { clearTimeout(ACT._rt); ACT._rt = setTimeout(renderNav, 200); });

  // exposed for automated tests only
  self.__amm = { S, ACT, parseCsv, parseAnyDate, cell };
  boot();
})();
