/* Arunesh Money Manager: spoken command parser.
   Turns a transcript into an intent + editable draft. Never saves anything itself. */
(function (root) {
  "use strict";
  const SMALL = { zero:0, one:1, two:2, three:3, four:4, five:5, six:6, seven:7, eight:8, nine:9, ten:10, eleven:11, twelve:12, thirteen:13, fourteen:14, fifteen:15, sixteen:16, seventeen:17, eighteen:18, nineteen:19, twenty:20, thirty:30, forty:40, fifty:50, sixty:60, seventy:70, eighty:80, ninety:90 };
  const MULT = { hundred:100, thousand:1000, lakh:100000, lakhs:100000, lac:100000, crore:10000000, crores:10000000 };
  const WEEK = ["sunday","monday","tuesday","wednesday","thursday","friday","saturday"];
  const MONTHS = ["january","february","march","april","may","june","july","august","september","october","november","december"];
  const MON = MONTHS.join("|");

  function iso(d) { const p = n => String(n).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; }

  function wordsToDigits(text) {
    const toks = text.split(/\s+/), out = [];
    let inRun = false, total = 0, group = 0;
    const flush = () => { if (inRun) out.push(String(total + group)); inRun = false; total = 0; group = 0; };
    for (let i = 0; i < toks.length; i++) {
      const w = toks[i].toLowerCase().replace(/[^a-z-]/g, "");
      const parts = w.split("-");
      if (w && parts.every(p => p in SMALL)) { inRun = true; parts.forEach(p => { group += SMALL[p]; }); continue; }
      if (w in MULT && (inRun || /^(a|one)$/i.test(toks[i - 1] || ""))) {
        if (!inRun && out.length && /^(a|one)$/i.test(out[out.length - 1])) out.pop();
        inRun = true;
        if (w === "hundred") group = (group || 1) * 100; else { total += (group || 1) * MULT[w]; group = 0; }
        continue;
      }
      if (w === "and" && inRun && toks[i + 1] && (toks[i + 1].toLowerCase().replace(/[^a-z]/g, "") in SMALL)) continue;
      flush(); out.push(toks[i]);
    }
    flush(); return out.join(" ");
  }

  function normalize(raw) {
    return wordsToDigits(String(raw || ""))
      .replace(/(\d),(?=\d)/g, "$1")      // 1,200 -> 1200
      .replace(/\b(\d+(?:\.\d+)?)\s*(hundred|thousand|lakhs?|lac|crores?)\b/gi, (_, n, w) => String(Math.round(parseFloat(n) * MULT[w.toLowerCase()]))) // 2 lakh -> 200000
      .replace(/₹\s*/g, "₹")
      .replace(/\s+/g, " ").trim();
  }

  function findAmounts(t) {
    const re = /(₹|\brs\.?|\binr\b|\brupees?\b)?\s*(\d+(?:\.\d{1,2})?)(?!\s*(?:st|nd|rd|th)\b)(?!\s*(?:of\s+)?(?:january|february|march|april|may|june|july|august|september|october|november|december)\b)\s*(k\b|rupees?\b|rs\b|\/-)?/gi;
    const found = []; let m;
    while ((m = re.exec(t))) {
      const before = t.slice(0, m.index);
      if (new RegExp(`\\b(${MON})\\s*$`).test(before)) continue; // "november 25"
      let v = parseFloat(m[2]); if (isNaN(v)) continue;
      if (m[3] && /^k$/i.test(m[3])) v *= 1000;
      found.push({ v, marked: !!(m[1] || (m[3] && !/^k$/i.test(m[3]))), raw: m[0].trim() });
    }
    return found;
  }

  function findDate(t, now) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    if (/day before yesterday/.test(t)) { d.setDate(d.getDate() - 2); return { date: iso(d), how: "day before yesterday" }; }
    if (/\byesterday\b/.test(t)) { d.setDate(d.getDate() - 1); return { date: iso(d), how: "yesterday" }; }
    if (/\btoday\b/.test(t)) return { date: iso(d), how: "today" };
    const wk = t.match(/\b(?:last |on |this )?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/);
    if (wk) { let diff = (d.getDay() - WEEK.indexOf(wk[1]) + 7) % 7; if (diff === 0) diff = 7; d.setDate(d.getDate() - diff); return { date: iso(d), how: `last ${wk[1]}`, ambiguous: true }; }
    const a = t.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MON})\\b`));
    const b = a ? null : t.match(new RegExp(`\\b(${MON})\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`));
    if (a || b) {
      const day = +(a ? a[1] : b[2]), mon = MONTHS.indexOf(a ? a[2] : b[1]);
      const x = new Date(now.getFullYear(), mon, day);
      if (x > now) x.setFullYear(x.getFullYear() - 1);
      return { date: iso(x), how: "spoken date" };
    }
    return { date: iso(d), how: "not said, so I assumed today", ambiguous: true };
  }

  function stripDates(s) {
    return s
      .replace(new RegExp(`\\b(?:on\\s+)?(?:\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?(?:${MON})|(?:${MON})\\s+\\d{1,2}(?:st|nd|rd|th)?)\\b`, "g"), " ")
      .replace(/\b(?:on\s+|last\s+|this\s+)?(?:day before yesterday|today|yesterday|sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/g, " ");
  }

  function findTab(t, tabs) {
    for (const tab of tabs || []) if ((tab.voiceKeys || [tab.name.toLowerCase()]).some(k => t.includes(k))) return tab.id;
    return null;
  }
  function stripTab(s, tabs) {
    for (const tab of tabs || []) for (const k of tab.voiceKeys || []) s = s.split(k).join(" ");
    return s.replace(/\b(under|in|for)\s+(the\s+)?(ai\s+)?(inc|division|tab|account)?\s*$/g, " ");
  }

  /** Restore the speaker's original capitalisation for a phrase found in the lower-cased text. */
  function recase(s, t, cased) {
    if (!s || !cased) return s;
    const i = t.indexOf(s.toLowerCase());
    return i >= 0 ? cased.substr(i, s.length) : s;
  }
  function tidy(s, t, cased) {
    s = s.replace(/\s+/g, " ").replace(/^[\s,.-]+|[\s,.-]+$/g, "").replace(/\b(on|for|under|in|from|to|the|and)$/g, "").trim();
    s = recase(s, t, cased);
    return s ? s.charAt(0).toUpperCase() + s.slice(1) : "";
  }

  function pickAmount(t, flags) {
    const amts = findAmounts(t), marked = amts.filter(a => a.marked);
    let amt = null;
    if (marked.length === 1) amt = marked[0];
    else if (amts.length === 1) amt = amts[0];
    else if (amts.length > 1) { amt = marked[0] || amts[0]; flags.push(["warn", `I heard more than one number (${amts.map(a => a.raw).join(", ")}). Check the amount.`]); }
    if (!amt) flags.push(["bad", "I didn't hear an amount. Type it in or try again."]);
    else if (!(amt.v > 0)) flags.push(["bad", "The amount must be more than zero."]);
    return amt;
  }

  function commonFlags(t, flags) {
    if (/\b(not|didn't|did not|don't|never|no)\b/.test(t)) flags.push(["warn", "I heard a negative word (not / didn't / no). Please make sure this entry is real."]);
    if (/\b(dollars?|usd|euros?|pounds?|cad|gbp)\b/.test(t)) flags.push(["warn", "I heard a foreign currency. This app records rupees (₹) only, so enter the rupee amount."]);
  }

  /** Detect control commands that work on an open draft or navigation. */
  function parseControl(t, tabs) {
    if (/^(cancel|cancel it|never mind|discard)\b/.test(t)) return { intent: "cancel" };
    if (/^(save|save it|confirm|yes,? save|ok save)\b/.test(t)) return { intent: "save" };
    const ca = t.match(/\b(?:correct|change|update|make|set)\s+(?:the\s+)?amount\s+(?:to\s+)?(?:₹|rs\.?\s*)?(\d+(?:\.\d{1,2})?)/);
    if (ca) return { intent: "correct", field: "amount", value: parseFloat(ca[1]) };
    const cd = t.match(/\b(?:correct|change|update|set)\s+(?:the\s+)?date\s+(?:to\s+)?(.+)/);
    if (cd) return { intent: "correct", field: "date", value: findDate(cd[1], new Date()).date };
    const cx = t.match(/\b(?:correct|change|update|set)\s+(?:the\s+)?(?:description|note)\s+(?:to\s+)?(.+)/);
    if (cx) return { intent: "correct", field: "description", value: tidy(cx[1]) };
    if (/^(show|list|display|open)\b/.test(t)) {
      let period = "month";
      if (/\blast month\b/.test(t)) period = "lastmonth"; else if (/\btoday\b/.test(t)) period = "today";
      else if (/\b(this year|year)\b/.test(t)) period = "year"; else if (/\ball\b/.test(t)) period = "all";
      const m = t.match(new RegExp(`\\b(${MON})\\b`)); if (m) period = "m:" + MONTHS.indexOf(m[1]);
      return { intent: "show", kind: /\bincome\b/.test(t) ? "income" : "expense", tabId: findTab(t, tabs), period };
    }
    return null;
  }

  function parseExpense(raw, opts) {
    opts = opts || {}; const now = opts.now || new Date(), tabs = opts.tabs || [];
    const cased = normalize(raw), t = cased.toLowerCase();
    const ctl = parseControl(t, tabs); if (ctl) return Object.assign({ text: t }, ctl);
    if (/^(received|got|earned|income)\b/.test(t)) return Object.assign(parseIncome(raw, opts), { intent: "income-hint" });
    const flags = [];
    const amt = pickAmount(t, flags);
    commonFlags(t, flags);
    const dt = findDate(t, now); if (dt.ambiguous) flags.push(["warn", `Date ${dt.how}. Please check it.`]);
    const tabId = findTab(t, tabs);
    let s = amt ? t.replace(amt.raw, " ") : t;
    s = stripTab(stripDates(s), tabs);
    s = s.replace(/\b(i\s+)?(spent|spend|paid|pay|add|added|expense|of|rupees?|rs\.?|inr|bucks)\b|₹/g, " ");
    const m = s.match(/\b(?:on|for)\s+(.+)/); if (m) s = m[1];
    const description = tidy(s, t, cased);
    if (!description) flags.push(["warn", "I didn't hear a description. Please add one."]);
    return { intent: "expense", text: t, amount: amt ? amt.v : null, date: dt.date, tabId, description, flags };
  }

  function parseIncome(raw, opts) {
    opts = opts || {}; const now = opts.now || new Date();
    const cased = normalize(raw), t = cased.toLowerCase();
    const ctl = parseControl(t, opts.tabs || []); if (ctl) return Object.assign({ text: t }, ctl);
    const flags = [];
    const amt = pickAmount(t, flags);
    commonFlags(t, flags);
    const dt = findDate(t, now); if (dt.ambiguous) flags.push(["warn", `Date ${dt.how}. Please check it.`]);
    let s = amt ? t.replace(amt.raw, " ") : t;
    s = stripDates(s).replace(/\b(i\s+)?(received|receive|got|earned|income|of|rupees?|rs\.?|inr|payment)\b|₹/g, " ").replace(/\s+/g, " ").trim();
    let payer = "", service = "";
    const fm = s.match(/\bfrom\s+(.+?)(?:\s+(?:for|towards|against)\s+(.+))?$/);
    if (fm) { payer = fm[1]; service = fm[2] || ""; }
    else { const sm = s.match(/\b(?:for|towards|against)\s+(.+)$/); if (sm) service = sm[1]; }
    payer = tidy(payer, t, cased); service = tidy(service, t, cased);
    if (!payer) flags.push(["warn", "I didn't hear who paid you (say \"from …\"). Add it if you want."]);
    return { intent: "income", text: t, amount: amt ? amt.v : null, date: dt.date, payer, service, flags };
  }

  const API = { parseExpense, parseIncome, normalize, wordsToDigits, findAmounts, findDate, iso };
  if (typeof module !== "undefined" && module.exports) module.exports = API; else root.Parser = API;
})(typeof self !== "undefined" ? self : this);
