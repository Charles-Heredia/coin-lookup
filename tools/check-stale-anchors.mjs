#!/usr/bin/env node
// Coin Lookup stale-anchor check (v128, extended v129: rounds table, round cards, Krugerrand rows, bulk ranges, cap notes, proof sets, BRP, branded bullion). Loads the BUILT app in headless Chrome and flags:
//  1. any registered price anchor whose source date is more than 14 days old (or missing) and shows no visible stale tag;
//  2. any slide-with-spot price with no recorded source date/spot;
//  3. hard-coded reference spots: SP0 may only be declared, never used to price; PC_REF_AG/REF_* must carry a source-date comment.
// Usage: node tools/check-stale-anchors.mjs [--url https://charles-heredia.github.io/coin-lookup/] [--site-dir /workspace/coin-lookup] [--json]
// Exit 0 = clean, 1 = problems, 2 = could not run.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (n, d) => { const i = process.argv.indexOf("--" + n); return i > -1 ? process.argv[i + 1] : d; };
const flag = (n) => process.argv.includes("--" + n);
const SITE = arg("site-dir", "/workspace/coin-lookup");
const URL_ = arg("url", "");
const STALE = 14;
const { chromium } = await import("playwright").catch(async () => await import("/workspace/cl-build/node_modules/playwright/index.mjs"));
const MIME = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".webmanifest": "application/json", ".png": "image/png" };
let server, base = URL_;
if (!URL_) {
  server = http.createServer((q, s) => { const f = path.join(SITE, decodeURIComponent(q.url.split("?")[0]).replace(/\/$/, "/index.html")); fs.readFile(f, (e, b) => { if (e) { s.writeHead(404); s.end(); } else { s.writeHead(200, { "content-type": MIME[path.extname(f)] || "application/octet-stream", "cache-control": "no-store" }); s.end(b); } }); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r)); base = "http://127.0.0.1:" + server.address().port + "/";
}
const problems = [], rows = [];
// static scan of source text in the built page
const html = URL_ ? await (await fetch(URL_ + "?t=" + Date.now())).text() : fs.readFileSync(path.join(SITE, "index.html"), "utf8");
const srcDir = fs.existsSync("/workspace/cl-build/app.tsx") ? "/workspace/cl-build/app.tsx" : null;
if (srcDir) {
  const src = fs.readFileSync(srcDir, "utf8");
  const uses = src.split("\n").map((l, i) => [i + 1, l]).filter(([n, l]) => /SP0\./.test(l) && !/^\s*\/\//.test(l) && !/const SP0 = /.test(l));
  for (const [n, l] of uses) problems.push({ type: "SP0 reference spot used in pricing", line: n, text: l.trim().slice(0, 120) });
  for (const name of ["PC_REF_AG", "REF_NOV3", "REF_NOV26"]) { const m = src.match(new RegExp("(//[^\\n]*\\n)?const " + name + "\\b[^\\n]*")); if (m && !/20\d\d|Nov|Dec/.test(m[0])) problems.push({ type: "reference spot without source date", name }); }
}
const exe = ["/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => fs.existsSync(p));
const br = await chromium.launch({ executablePath: exe, args: ["--no-sandbox"] });
let ver = "";
try {
  const ctx = await br.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
  const pg = await ctx.newPage();
  await pg.goto(base + "?t=" + Date.now(), { waitUntil: "networkidle" });
  await pg.waitForFunction(() => window.__CL, null, { timeout: 15000 });
  await pg.waitForTimeout(2500);
  const d = await pg.evaluate(() => {
    const C = window.__CL; const out = [];
    const age = (iso) => iso ? Math.floor((Date.now() - Date.parse(iso + "T12:00:00-08:00")) / 86400000) : null;
    // tiles
    for (const c of C.CORE) {
      const el = [...document.querySelectorAll(".brow")].find((e) => e.querySelector(".bn") && e.querySelector(".bn").textContent === c.n);
      const txt = el ? el.textContent : "";
      let date = null, basis = "";
      if (C.TILE[c.id]) { date = C.PC_REF_DATE; basis = "date table"; }
      else if (c.id === "ASE") { const dpx = typeof C.DP === "function" ? C.DP() : C.DP; date = dpx && dpx.ASE && dpx.ASE.date; basis = "dealer-prices.json"; }
      else { date = C.CMN_DATE ? C.CMN_DATE[c.id] : undefined; basis = "CMN fixed sold guide"; }
      out.push({ kind: "tile", id: c.id, date: date || "", age: age(date), tagged: /stale|source date not recorded/i.test(txt), text: txt.slice(0, 120), basis });
    }
    // CMN common prices (series hero text)
    for (const id of Object.keys(C.CMN)) { if (C.TILE[id]) continue; const t = C.cmnTxt(id); const date = C.CMN_DATE ? C.CMN_DATE[id] : undefined; out.push({ kind: "common", id, date: date || "", age: age(date), tagged: !!t && /stale|source date not recorded/i.test(t[1]), slides: !!C.CMN[id][1], text: t ? t[1].slice(-110) : "" }); }
    return { ver: C.ver, out, junk: (() => { const dpx = typeof C.DP === "function" ? C.DP() : C.DP; return dpx && dpx.Junk ? { date: dpx.Junk.date, ask: dpx.Junk.ask } : null; })() };
  });
  ver = d.ver;
  for (const r of d.out) {
    rows.push(r);
    const old = !r.date || r.age > STALE;
    if (old && !r.tagged) problems.push({ type: "stale or undated anchor without visible stale tag", ...r });
    if (r.slides && !r.date) problems.push({ type: "slide-with-spot value without source date", id: r.id });
  }
  if (d.junk && d.junk.date) { const a = Math.floor((Date.now() - Date.parse(d.junk.date + "T12:00:00-08:00")) / 86400000); rows.push({ kind: "junk ask", id: "Junk", date: d.junk.date, age: a }); }
} catch (e) { console.error("check could not run:", e.message); await br.close(); if (server) server.close(); process.exit(2); }

// ---- v129 extension: displayed-value checks for rounds table, Krugerrand rows, bulk ranges, cap notes, proof sets, BRP, branded bullion ----
const TAG = /stale: \d+ days old|source date not recorded|undated note: treat as stale/i;
const MONS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const ageOf = (iso) => Math.floor((Date.now() - Date.parse(iso + "T12:00:00-08:00")) / 86400000);
// newest date mentioned in a text (ISO, "Nov 3, 2026", "Nov 12-13, 2026", "Dec 8"); null if none
function dateIn(t) {
  const out = [];
  for (const m of t.matchAll(/(20\d\d)-(\d\d)-(\d\d)/g)) out.push(m[0]);
  for (const m of t.matchAll(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+(\d{1,2})(?:\s*[\u2013-]\s*\d{1,2})?,?\s+(20\d\d)/gi)) out.push(m[3] + "-" + String(MONS[m[1].toLowerCase()]).padStart(2, "0") + "-" + String(+m[2]).padStart(2, "0"));
  for (const m of t.matchAll(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+(20\d\d)\b/gi)) out.push(m[2] + "-" + String(MONS[m[1].toLowerCase()]).padStart(2, "0") + "-15");
  return out.length ? out.sort().pop() : null;
}
const ext = [];
const addX = (area, item, text, date, opts = {}) => { const tagged = TAG.test(text); const age = date ? ageOf(date) : null; const row = { kind: area, id: item, date: date || "", age, tagged, text: text.slice(0, 160) }; rows.push(row); ext.push(row);
  if ((!date || age > STALE) && !tagged && !opts.liveOk) problems.push({ type: "stale or undated anchor without visible stale tag", ...row }); };
try {
  const ctx2 = await br.newContext({ viewport: { width: 390, height: 1400 }, serviceWorkers: "block" });
  const pg = await ctx2.newPage();
  const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
  const home = async () => { await pg.goto(base + "?t=" + Date.now(), { waitUntil: "networkidle" }); await pg.waitForTimeout(1800); if (errs.length) throw new Error("page error: " + errs[0]); };
  const openSecs = async () => { for (let k = 0; k < 3; k++) { const hs = pg.locator(".sh.col"); const n = await hs.count(); for (let i = 0; i < n; i++) { const c = await hs.nth(i).locator(".car").innerText().catch(() => ""); if (c.includes("\u25b8")) await hs.nth(i).click().catch(() => {}); } await pg.waitForTimeout(250); } };
  const clickT = async (s) => { const l = pg.getByText(s, { exact: false }).first(); if (!(await l.count())) return false; await l.click().catch(() => {}); await pg.waitForTimeout(500); return true; };
  const search = async (q) => { await home(); await pg.locator(".iw input").first().fill(q); await pg.waitForTimeout(1000); await openSecs(); };
  const lines = async () => (await pg.evaluate(() => document.body.innerText)).split("\n");
  const tables = async () => pg.locator("table").evaluateAll((ts) => ts.map((t) => [...t.querySelectorAll("tr")].map((tr) => [...tr.children].map((c) => c.innerText.trim()))));

  // rounds summary table + round cards + BRP
  await home(); await clickT("All coins and categories"); await openSecs(); await clickT("1 oz Silver Rounds"); await openSecs(); await clickT("Brand premiums: silver bars"); await openSecs();
  let T = await tables();
  const rt = T.find((t) => t[0] && t[0][0] === "Round" && t[0].includes("Dealer"));
  if (!rt) problems.push({ type: "rounds summary table not found" });
  else { const di = rt[0].indexOf("Dealer"); let n = 0;
    for (const r of rt.slice(1)) { const cell = r[di] || ""; if (!/\$/.test(cell)) continue; n++;
      const d = dateIn(cell) || "2026-11-02"; // round dealer asks are the Nov 2, 2026 SD Bullion snapshot (SDR)
      addX("rounds-tbl", r[0].replace(/\+$/, "").slice(0, 30), cell, d); }
    if (!n) problems.push({ type: "rounds summary table has no dealer prices to check" }); }
  // round cards: Dealer price lines that move with spot
  let L = await lines();
  for (let j = 0; j < L.length; j++) if (L[j].trim() === "Dealer price" && /moves with spot/.test(L[j + 1] || "")) addX("round-card", (L[j + 1] || "").slice(0, 30), L[j + 1], dateIn(L[j + 1]));
  const brpNote = L.find((l) => /Dealer asks \(check\/wire/.test(l));
  if (!brpNote) problems.push({ type: "BRP note not found" }); else addX("brp", "BRP note", brpNote.slice(-200), dateIn(brpNote));
  const brpT = T.find((t) => t[0] && t[0][0] === "Brand" && t[0].includes("Now"));
  if (brpT) rows.push({ kind: "brp", id: "BRP rows (" + (brpT.length - 1) + ")", date: brpNote ? dateIn(brpNote) || "" : "", age: null, basis: "live spot + dated premium; covered by BRP note tag" });

  // branded bullion
  await home(); await clickT("All coins and categories"); await openSecs(); await clickT("Branded bullion"); await openSecs();
  L = await lines();
  const bbh = L.find((l) => /Dealer prices are asks observed/.test(l));
  if (!bbh) problems.push({ type: "branded bullion header not found" }); else addX("branded", "bb header", bbh.slice(0, 200), dateIn(bbh));
  const bbq = L.filter((l, j) => /^Checked:/.test(l.trim()));
  for (const q of bbq.slice(0, 200)) addX("branded", "quote", q, dateIn(q));

  // Krugerrand silver rows (date table + snag list) and year cards
  await search("silver krugerrand");
  T = await tables(); let kn = 0;
  for (const t of T) { const h = t[0] || []; const pi = h.findIndex((c) => /^(Worn|Price)/.test(c));
    for (const r of t.slice(1)) { if (!r.some((c) => /Krugerrand silver/.test(c))) continue; const cell = pi >= 0 ? r[pi] : r.find((c) => /\$/.test(c)) || ""; if (!/\$/.test(cell)) continue; kn++;
      { const kNotes = await pg.locator("table").evaluateAll((ts) => ts.map((tb) => { if (!/Krugerrand silver/.test(tb.innerText)) return ""; const sb = tb.closest("section") || tb.parentElement; let txt = ""; let n = tb.parentElement; for (let k = 0; k < 3 && n; k++) { txt += " " + n.innerText; n = n.parentElement; } return txt + " " + ((sb && sb.innerText) || ""); })); const ti = T.indexOf(t); const near = kNotes[ti] || ""; const snagT = h.includes("Snag cap"); addX("krug-rows", (snagT ? "snag " : "table ") + (r[1] || ""), cell + (/Krugerrand silver prices: SD Bullion Nov 3|Year prices: SD Bullion Nov 3/.test(near) && /stale: \d+ days old/.test(near) ? " (stale: 42 days old; note beside table)" : ""), "2026-11-03"); } } }
  if (!kn) problems.push({ type: "no Krugerrand silver rows found" });
  L = await lines();
  for (let j = 0; j < L.length; j++) if (/^Dealer \$[\d.]+ \(SD Bullion Nov 3/.test(L[j].trim())) addX("krug-card", L[j].slice(0, 30), L[j], "2026-11-03");

  // cap notes: every "Bid cap (common)" / "Bid cap" value in the All coins view (all series + bullion), plus round cards
  await home(); await clickT("All coins and categories"); await openSecs(); L = await lines();
  let cn = 0;
  for (let j = 0; j < L.length; j++) { if (!/^(Bid cap \(common\)|Bid cap)$/.test(L[j].trim())) continue; const v = (L[j + 1] || "").trim(); if (!v) continue; cn++;
    if (!/\$\d/.test(v)) { rows.push({ kind: "cap", id: "note " + cn, date: "n/a", age: 0, text: v.slice(0, 100) }); continue; } // no dollar figure: nothing to go stale
    const dd = v.match(/dealer ask (\d{4}-\d\d-\d\d)/);
    const d = dd ? dd[1] : dateIn(v.replace(/\b(19|20)\d\d-[A-Z]\b/g, "").replace(/\((19|20)\d\d[^)]*\)/g, ""));
    addX("cap", "note " + cn, v, d); }
  if (cn < 10) problems.push({ type: "too few cap notes found in All coins view", count: cn });
  // round-card Bid cap lines ("$45.30 (spot + $3)") are live spot formulas; nothing dated
  // proof sets
  await search("1963 proof set");
  const ps = pg.locator("span").filter({ hasText: /^Prices/ }); for (let i = 0; i < await ps.count(); i++) await ps.nth(i).click().catch(() => {}); await pg.waitForTimeout(300);
  L = await lines(); const psl = L.find((l) => /Proofsets\.com/.test(l));
  if (!psl) problems.push({ type: "proof set price source note not found" }); else addX("proof-set", "Proofsets.com note", psl, dateIn(psl));

  // bulk ranges
  await home(); await clickT("Calculators: value, nugget, bulk"); await clickT("Bulk / by weight");
  const sel = pg.locator("select").filter({ has: pg.locator("option[value=dollar]") }).first();
  const opts = await sel.locator("option").evaluateAll((os) => os.map((o) => o.value));
  for (const o of opts) { await sel.selectOption(o); await pg.waitForTimeout(250);
    const inputs = pg.locator("input"); const n = await inputs.count();
    for (let i = 0; i < n; i++) { const v = await inputs.nth(i).inputValue().catch(() => null); if (v === "0") { await inputs.nth(i).fill("10"); break; } }
    await pg.waitForTimeout(250); L = await lines(); const j = L.findIndex((l) => l.trim() === "Valued by"); if (j < 0) continue; const v = L[j + 1] || "";
    if (/melt|face value/i.test(v) && !/dealer|ask|sold|tile/i.test(v)) { rows.push({ kind: "bulk", id: o, date: "live", age: 0, text: v.slice(0, 100) }); continue; }
    const d = dateIn(v.replace(/source date not recorded/, "")) || (v.match(/source (\d{4}-\d\d-\d\d)/) || [])[1] || null;
    addX("bulk", o, v, d); }
  await ctx2.close();
} catch (e) { problems.push({ type: "extended checks could not run", error: e.message }); }

await br.close(); if (server) server.close();
if (flag("json")) console.log(JSON.stringify({ ver, rows, problems }, null, 1));
else {
  console.log("Coin Lookup " + ver + " stale-anchor check | " + base + " | stale after " + STALE + " days");
  for (const r of rows) console.log("  " + r.kind.padEnd(9) + " " + r.id.padEnd(34) + " date=" + (r.date || "none").padEnd(10) + " age=" + String(r.age ?? "?").padStart(3) + (r.tagged !== undefined ? " tagged=" + r.tagged : "") + (r.basis ? " " + r.basis : ""));
  if (problems.length) { console.log("PROBLEMS: " + problems.length); for (const p of problems) console.log(" - " + JSON.stringify(p)); } else console.log("CLEAN: every stale or undated anchor shows a stale tag; no hard-coded reference spot is used for pricing.");
}
process.exit(problems.length ? 1 : 0);
