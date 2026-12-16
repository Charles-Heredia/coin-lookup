#!/usr/bin/env node
// Coin Lookup stale-anchor check (v128). Loads the BUILT app in headless Chrome and flags:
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
await br.close(); if (server) server.close();
if (flag("json")) console.log(JSON.stringify({ ver, rows, problems }, null, 1));
else {
  console.log("Coin Lookup " + ver + " stale-anchor check | " + base + " | stale after " + STALE + " days");
  for (const r of rows) console.log("  " + r.kind.padEnd(9) + " " + r.id.padEnd(34) + " date=" + (r.date || "none").padEnd(10) + " age=" + String(r.age ?? "?").padStart(3) + (r.tagged !== undefined ? " tagged=" + r.tagged : "") + (r.basis ? " " + r.basis : ""));
  if (problems.length) { console.log("PROBLEMS: " + problems.length); for (const p of problems) console.log(" - " + JSON.stringify(p)); } else console.log("CLEAN: every stale or undated anchor shows a stale tag; no hard-coded reference spot is used for pricing.");
}
process.exit(problems.length ? 1 : 0);
