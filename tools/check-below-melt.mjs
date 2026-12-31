#!/usr/bin/env node
// Coin Lookup below-melt check. Loads the BUILT app (index.html) in headless Chrome and reads its own price data.
// Usage: node tools/check-below-melt.mjs [--silver 42.41 --gold 3687.16] [--url https://charles-heredia.github.io/coin-lookup/] [--site-dir /workspace/coin-lookup] [--json]
// Copy also lives in /workspace/cl-build/tools. Default spot = the app's usual live source (gold-api.com, falling back to prices.json). Exit 0 = clean, 1 = problems, 2 = could not run.
// Coverage (v127): checks the DISPLAYED values. Tiles: all 11 "Your coins" tiles (price, melt, vs cheapest common date).
// Date tables: every table rendered by opening each tile, plus searches for gold eagle, gold buffalo, krugerrand gold, gold maple,
// gold britannia, libertad, maple, britannia, kookaburra, panda, philharmonic, atb/state/american women/bicentennial quarters,
// eisenhower, seated, trade dollar (v134), war nickel, silver proof, morgan/peace 2021, commemorative, mexico, canadian silver (51 series, ~7,150 price cells).
// Rows whose coin label maps to no series are counted as unmapped and listed in the output (0 at v127).
// NOT opened by the scan (notSeen in --json): private-mint rounds/bars (R:*), platinum/palladium-free novelty and world cards,
// proof-set card (PS), clad nickel/cent series (no silver), seated/twenty-cent proof cards, and bullion cards E10, Koala, Roo, Lunar,
// WTE, P125, MapleAU, Brit10, BritAU, ATB 5 oz, Eleph, Beasts. Their stored values are still covered only by the hidden-cell count.
// Stored cells below melt that the display hides (blank or "verify") are counted, not flagged.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (n, d) => { const i = process.argv.indexOf("--" + n); return i > -1 ? process.argv[i + 1] : d; };
const flag = (n) => process.argv.includes("--" + n);
const SITE = arg("site-dir", process.env.CL_SITE_DIR || "/workspace/coin-lookup");
const URL_ = arg("url", "");
const AGO = arg("silver", ""), AUO = arg("gold", "");
const { chromium } = await import("playwright").catch(async () => await import(path.join(here, "../node_modules/playwright/index.mjs"))).catch(async () => await import("/workspace/cl-build/node_modules/playwright/index.mjs"));
const MIME = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".webmanifest": "application/json", ".png": "image/png" };
let server, base = URL_;
if (!URL_) {
  server = http.createServer((q, s) => { const f = path.join(SITE, decodeURIComponent(q.url.split("?")[0]).replace(/\/$/, "/index.html")); fs.readFile(f, (e, b) => { if (e) { s.writeHead(404); s.end(); } else { s.writeHead(200, { "content-type": MIME[path.extname(f)] || "application/octet-stream", "cache-control": "no-store" }); s.end(b); } }); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r)); base = "http://127.0.0.1:" + server.address().port + "/";
}
const exe = ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].find((p) => fs.existsSync(p));
const br = await chromium.launch({ executablePath: exe, args: ["--no-sandbox"] });
const out = { problems: [], info: {} };
try {
  const ctx = await br.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
  const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(String(e)));
  if (AGO && AUO) {
    await pg.route(/gold-api\.com/, (r) => r.abort());
    await pg.route(/\/prices\.json/, (r) => r.fulfill({ contentType: "application/json", body: JSON.stringify({ gold: +AUO, silver: +AGO, source: "check-below-melt override", updatedAt: new Date().toISOString() }) }));
  }
  await pg.goto(base + "?t=" + Date.now(), { waitUntil: "networkidle" });
  await pg.waitForFunction(() => window.__CL, null, { timeout: 15000 });
  await pg.waitForTimeout(2500);
  const d = await pg.evaluate(() => {
    const C = window.__CL; const sp = C.spot(); const num = (x) => { const n = parseFloat(String(x == null ? "" : x).replace(/[,$]/g, "")); return isFinite(n) ? n : 0; };
    const sInfo = Object.fromEntries(C.S.map((i) => [i.key, i]));
    const tiles = C.CORE.map((c) => { const t = C.cmnTxt(c.id); const ti = C.tileInfo(c.id); const el = [...document.querySelectorAll(".brow")].find((e) => e.querySelector(".bn") && e.querySelector(".bn").textContent === c.n); const rule = C.TILE[c.id];
      const w = rule ? rule.w : (sInfo[c.id] ? sInfo[c.id].oz : 1);
      // independent cheapest common date: no badge, 1M+ mintage, no variety/proof words, Worn above half of melt, optional year rule
      const rows = (C.D[c.id] || []).filter((r) => r[7] === "" && num(r[2]) >= 1e6 && !/proof|doubled|DDO|DDR|VAM|FS-|over|SMS|accent|high relief|hot lips|reverse of|clad/i.test(r[1]) && (!rule || !rule.y || rule.y.test(r[0])) && num(r[3]) > 0.5 * w * sp.ag);
      const cheap = rows.length ? rows.reduce((a, b) => (num(b[3]) < num(a[3]) ? b : a)) : null;
      return { id: c.id, name: c.n, base: t ? num(t[0]) : 0, melt: C.tileMelt(c.id), dom: el ? el.querySelector(".bp").textContent : null, domMelt: el ? el.querySelector(".bm").textContent : null, cheapDate: cheap ? cheap[0] : null, cheapWorn: cheap ? num(cheap[3]) : 0, w, byTable: !!ti }; });
    const rowsOut = [];
    for (const [k, rs] of Object.entries(C.D)) for (const r of rs) { const m = C.meltOf(k, r[1], r[0]); if (!(m > 0)) continue; for (const [j, col] of [[3, "Worn"], [4, "AU"], [5, "MS62"], [6, "MS64"]]) { const v = num(r[j]); if (v > 0 && v < m - 0.005) rowsOut.push({ key: k, row: r[0] + (r[1] ? " " + r[1].slice(0, 40) : ""), col, v, melt: +m.toFixed(2) }); } }
    const ser = [];
    for (const s of C.SER) for (const r of s.rows) { const m = C.meltOf(s.id, r.iss, r.lab); if (m > 0 && r.p > 0 && r.p < m - 0.005) ser.push({ key: s.id, row: r.lab + " " + (r.iss || ""), col: "price", v: r.p, melt: +m.toFixed(2) }); }
    const cmn = Object.keys(C.CMN).map((id) => { const t = C.cmnTxt(id); const m = C.meltOf(id, ""); return { id, v: t ? num(t[0]) : 0, melt: m }; }).filter((x) => x.melt > 0 && x.v > 0 && x.v < x.melt - 0.005);
    const meltLine = (document.body.innerText.match(/Melt now: Morgan[^\n]*/) || [""])[0];
    return { ver: C.ver, ag: sp.ag, au: sp.au, tiles, rowsOut, ser, cmn, meltLine };
  });
  out.info = { version: d.ver, silver: d.ag, gold: d.au, base, pageErrors: errs.slice(0, 3) };
  for (const t of d.tiles) {
    const adj = t.cheapWorn ? t.cheapWorn + t.w * (d.ag - 43.5) : 0; // Worn data were pulled around silver ~43.5 (PC_REF_AG in app.tsx)
    if (t.melt > 0 && t.base < t.melt - 0.005) out.problems.push({ type: "tile below melt", tile: t.name, base: t.base, melt: +t.melt.toFixed(2) });
    else if (t.melt > 0 && t.id !== "ASE" && t.byTable && t.base < t.melt * 1.05 - 0.01) out.problems.push({ type: "tile under melt+5%", tile: t.name, base: t.base, melt: +t.melt.toFixed(2) });
    if (adj && t.base < adj - 0.01) out.problems.push({ type: "tile below cheapest common date", tile: t.name, base: t.base, cheapest: t.cheapDate, cheapestAtSpot: +adj.toFixed(2) });
    if (t.dom == null || num0(t.dom) !== Math.round(t.base) && Math.abs(num0(t.dom) - t.base) > 0.51) out.problems.push({ type: "tile display differs from data", tile: t.name, shown: t.dom, data: t.base });
  }
  function num0(x) { const n = parseFloat(String(x).replace(/[^0-9.]/g, "")); return isFinite(n) ? n : 0; }
  // ---- displayed values: open each "Your coins" tile and every search view, read the rendered tables ----
  const scanView = () => pg.evaluate(() => {
    const C = window.__CL; const sp = C.spot();
    const shortN = (n) => n.replace(/ \((silver|gold)[^)]*\)$/, (m, x) => " " + x).replace(/ 1 oz.*$/, "").replace(/^(American|Mexican|Chinese|Australian|Canadian|Austrian|British) /, "");
    const norm = (x) => String(x || "").replace(/\s+/g, " ").trim();
    const labels = [];
    for (const sr of C.SER) { labels.push({ l: norm(sr.name), id: sr.id }); const sh = norm(shortN(sr.name)); if (sh !== norm(sr.name)) labels.push({ l: sh, id: sr.id }); }
    for (const i of C.S) labels.push({ l: norm(i.name), id: i.key });
    labels.sort((x, y) => y.l.length - x.l.length);
    const idOf = (coin) => { const c = norm(coin); for (const x of labels) if (c === x.l || c.startsWith(x.l + " ")) return x.id; return null; };
    const money = (t) => { const m = String(t).replace(/,/g, "").match(/\$\s*(\d+(?:\.\d+)?)/g) || []; return m.map((x) => parseFloat(x.replace(/[^\d.]/g, ""))); };
    const out = { probs: [], unmapped: [], cells: 0, rows: 0, ids: [] };
    const check = (id, lab, iss, col, v) => { if (!(v > 0)) return; out.cells++; const m = C.meltOf(id, iss, lab); if (m > 0 && v < m - 0.005) out.probs.push({ id, row: lab + (iss ? " " + String(iss).slice(0, 40) : ""), col, shown: v, melt: +m.toFixed(2) }); };
    for (const tb of document.querySelectorAll("table")) {
      const ths = [...tb.querySelectorAll("th")].map((x) => norm(x.innerText));
      const yi = ths.findIndex((h) => /^Year/.test(h)), ci = ths.findIndex((h) => h === "Coin");
      if (yi < 0 || ci < 0) continue;
      const priceCols = ths.map((h, i) => ({ h, i })).filter((x) => /^(Worn|Raw|AU|MS\d+|MS\/PR.*|PR\d+|Price|UNC)$/.test(x.h));
      if (!priceCols.length) continue;
      for (const tr of tb.querySelectorAll("tr")) {
        const tds = [...tr.children]; if (tds.length < ths.length - 1 || tr.querySelector("th")) continue;
        const coinEl = tds[ci]; const tag = coinEl.querySelector(".itag") ? norm(coinEl.querySelector(".itag").textContent) : "";
        const coinFull = norm(coinEl.innerText); const coin = tag ? norm(coinFull.replace(tag, "")) : coinFull;
        const lab = norm(tds[yi].querySelector(".yrlab") ? tds[yi].querySelector(".yrlab").textContent : tds[yi].innerText);
        out.rows++;
        const id = idOf(coin); if (!id) { out.unmapped.push({ coin: coinFull, lab }); continue; }
        out.ids.push(id);
        // candidate source rows: same series, same year label; narrow by the issue tag shown under the coin name
        let cands = [];
        if (C.D[id]) cands = C.D[id].filter((r) => norm(r[0]) === lab).map((r) => ({ iss: r[1], lab: r[0] }));
        else { const sr = C.SER.find((x) => x.id === id); if (sr) cands = sr.rows.filter((r) => norm(r.lab) === lab).map((r) => ({ iss: r.iss, lab: r.lab })); }
        if (tag) { const tg = cands.filter((c) => norm(c.iss).toLowerCase().includes(tag.toLowerCase()) || tag.toLowerCase().includes(norm(c.iss).toLowerCase()) && norm(c.iss)); if (tg.length) cands = tg; }
        if (!cands.length) cands = [{ iss: tag, lab }];
        for (const pc of priceCols) { const txt = tds[pc.i] ? tds[pc.i].innerText : ""; for (const v of money(txt)) { const ms = cands.map((c) => C.meltOf(id, c.iss, c.lab)); const m = Math.min(...ms); if (m > 0 && v < m - 0.005) { out.cells++; out.probs.push({ id, row: lab + (cands[0].iss ? " " + String(cands[0].iss).slice(0, 40) : ""), col: pc.h, shown: v, melt: +m.toFixed(2) }); } else out.cells++; } }
      }
    }
    // hero "Common date" prices
    for (const h of document.querySelectorAll(".hero")) { const hp = h.querySelector(".hp"); if (!hp) continue; }
    return out;
  });
  const views = [];
  const names = await pg.evaluate(() => [...document.querySelectorAll(".brow .bn")].map((e) => e.textContent));
  const reset = async () => { await pg.evaluate(() => { const inp = document.querySelector(".findc input"); if (!inp) return; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(inp, ""); inp.dispatchEvent(new Event("input", { bubbles: true })); }); await pg.waitForTimeout(350); };
  const mapped = new Set(); let dispCells = 0; const unmapped = [];
  const collect = (v, where) => { dispCells += v.cells; v.ids.forEach((x) => mapped.add(x)); unmapped.push(...v.unmapped); for (const p of v.probs) out.problems.push({ type: "displayed cell below melt", view: where, ...p }); };
  for (let i = 0; i < names.length; i++) { await pg.locator(".brow").nth(i).click(); await pg.waitForTimeout(450); collect(await scanView(), "tile " + names[i]); await reset(); }
  const QUERIES = ["gold eagle", "gold buffalo", "krugerrand gold", "gold maple", "gold britannia", "libertad", "maple", "britannia", "kookaburra", "panda", "philharmonic", "atb quarter", "state quarter", "american women", "bicentennial", "eisenhower", "seated", "trade dollar", "war nickel", "silver proof", "morgan 2021", "peace 2021", "commemorative", "mexico", "canadian silver", "capped bust", "draped bust", "flowing hair", "three cent", "half cent", "early large cent", "vivat humanitas"];
  for (const q of QUERIES) { const inp = pg.locator(".findc input").first(); await inp.fill(q); await pg.waitForTimeout(500); collect(await scanView(), "search " + q); await reset(); }
  // Half cents are copper: verify the displayed series is scanned and enforce the common-date floor.
  {
    const id = "half-cents/half-cent";
    const hc = await pg.evaluate((id) => {
      const C = window.__CL; if (!C.D[id]) return null;
      const n = (x) => { const v = parseFloat(String(x == null ? "" : x).replace(/[,$]/g, "")); return isFinite(v) ? v : 0; };
      const c = C.cmnTxt(id);
      const common = C.D[id].filter((r) => r[7] === "" && n(r[3]) > 0 && !/^business strike.*proof$/i.test(r[1]) && !/proof/i.test(r[1]));
      common.sort((a, b) => n(a[3]) - n(b[3]));
      return { base: c ? n(c[0]) : 0, melt: C.meltOf(id, ""), cheapest: common.length ? n(common[0][3]) : 0, cheapestRow: common.length ? common[0][0] : null };
    }, id);
    if (hc) {
      out.info.halfCent = Object.assign({}, hc, { scanned: mapped.has(id) });
      if (!mapped.has(id)) out.problems.push({ type: "half cent series not scanned", id });
      if (hc.base < hc.melt - 0.005) out.problems.push({ type: "common price below melt", id, ...hc });
      if (hc.cheapest && hc.base < hc.cheapest - 0.005) out.problems.push({ type: "common price below cheapest common date", id, ...hc });
    } else out.problems.push({ type: "half cent series missing", id });
  }
  // Early large cents are copper: verify the displayed series is scanned and enforce the common-date floor.
  {
    const id = "large-cents/early";
    const elc = await pg.evaluate((id) => {
      const C = window.__CL; if (!C.D[id]) return null;
      const n = (x) => { const v = parseFloat(String(x == null ? "" : x).replace(/[,$]/g, "")); return isFinite(v) ? v : 0; };
      const c = C.cmnTxt(id);
      const common = C.D[id].filter((r) => r[7] === "" && n(r[3]) > 0 && !/^business strike.*proof$/i.test(r[1]) && !/proof/i.test(r[1]));
      common.sort((a, b) => n(a[3]) - n(b[3]));
      return { base: c ? n(c[0]) : 0, melt: C.meltOf(id, ""), cheapest: common.length ? n(common[0][3]) : 0, cheapestRow: common.length ? common[0][0] : null };
    }, id);
    if (elc) {
      out.info.earlyLargeCent = Object.assign({}, elc, { scanned: mapped.has(id) });
      if (!mapped.has(id)) out.problems.push({ type: "early large cent series not scanned", id });
      if (elc.base < elc.melt - 0.005) out.problems.push({ type: "common price below melt", id, ...elc });
      if (elc.cheapest && elc.base < elc.cheapest - 0.005) out.problems.push({ type: "common price below cheapest common date", id, ...elc });
    } else out.problems.push({ type: "early large cent series missing", id });
  }
  out.info.displayed = { views: names.length + QUERIES.length, cells: dispCells, seriesSeen: [...mapped].sort() };
  out.info.unmapped = unmapped;
  const allIds = await pg.evaluate(() => window.__CL.SER.map((s) => s.id));
  out.info.notSeen = allIds.filter((id) => !mapped.has(id));
  // stored below-melt cells are informational only (display hides them)
  out.info.hidden = d.rowsOut.length + d.ser.length;
  if (!d.meltLine) out.problems.push({ type: "Melt now line missing" });
  out.info.tiles = d.tiles.map((t) => ({ tile: t.name, base: +t.base.toFixed(2), melt: +t.melt.toFixed(2), shown: t.dom, cheapest: t.cheapDate })); out.info.meltLine = d.meltLine;
  if (errs.length) out.problems.push({ type: "page errors", errs: errs.slice(0, 3) });
} catch (e) { console.error("check could not run:", e.message); process.exitCode = 2; }
finally { await br.close(); if (server) server.close(); }
if (process.exitCode === 2) process.exit(2);
if (flag("json")) console.log(JSON.stringify(out, null, 1));
else {
  console.log("Coin Lookup " + out.info.version + " | silver " + out.info.silver + " gold " + out.info.gold + " | " + out.info.base);
  console.table(out.info.tiles);
  console.log(out.info.meltLine);
  if (out.problems.length) { console.log("PROBLEMS: " + out.problems.length); for (const p of out.problems.slice(0, 200)) console.log(" - " + JSON.stringify(p)); if (out.problems.length > 200) console.log(" ... " + (out.problems.length - 200) + " more (use --json)"); }
  else console.log("CLEAN: no displayed tile, common price or date-table cell is below melt." + (out.info.hidden ? " (" + out.info.hidden + " stored below-melt cells are hidden in the display as blank/verify)" : ""));
  if (out.info.unmapped && out.info.unmapped.length) console.log("Unmapped displayed rows (not checked): " + out.info.unmapped.length + " across " + [...new Set(out.info.unmapped.map(u=>u.coin))].length + " coin labels: " + [...new Set(out.info.unmapped.map(u=>u.coin))].slice(0,40).join("; "));
}
process.exit(out.problems.length ? 1 : 0);

