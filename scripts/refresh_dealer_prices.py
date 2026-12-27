#!/usr/bin/env python3
"""Refresh Coin Lookup bullion dealer asks from public dealer product pages.

Writes dealer-prices.json (default: next to prices.json in the coin-lookup repo).
With --push, commits and pushes only that file (rebase, no force push).

Never invents a number: a failed fetch keeps the previous ask and date.
Idempotent: a no-change run does not commit.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
)
PT = ZoneInfo("America/Los_Angeles")
SD = "SD Bullion"

# lead -> one or more product pages, tried in order.
# First in-stock parse wins; otherwise first parse that has an ask.
# divide: ask is listed for `lot` units (Junk is $10 face → per $1 face).
# prefer_in_stock: skip OOS if a later URL is in stock.
# pl: default product qualifier when the page does not override it.
# fixed: do not float with spot in the app (generic bars/rounds and junk).
CATALOG = [
    {"lead": "ASE", "urls": ["https://sdbullion.com/1-oz-american-silver-eagle-coins-random-year"], "pl": "random year"},
    {"lead": "E10", "urls": ["https://sdbullion.com/1-10-oz-walking-liberty-silver-rounds"], "pl": "1/10 oz Walking Liberty / eagle round, check/wire, qty 1"},
    {"lead": "AGE", "urls": ["https://sdbullion.com/1-oz-american-gold-eagle-coin-random-year-bu"], "pl": "random year"},
    {"lead": "AGEH", "urls": ["https://sdbullion.com/1-2-oz-american-gold-eagle-coin-bu-random-year"], "pl": "random year"},
    {"lead": "AGEQ", "urls": ["https://sdbullion.com/1-4-oz-american-gold-eagle-coin-random-year"], "pl": "random year"},
    {"lead": "AGET", "urls": ["https://sdbullion.com/1-10-oz-gold-american-eagle-coin-random-dates"], "pl": "random year"},
    {"lead": "Panda", "urls": ["https://sdbullion.com/30-gram-chinese-silver-panda-coins-random-year"], "pl": "30 g random year"},
    {"lead": "Kook", "urls": ["https://sdbullion.com/1-oz-perth-mint-silver-kookaburra-coin-random-year"], "pl": "random year"},
    {"lead": "Koala", "urls": ["https://sdbullion.com/perth-mint-australian-koala-silver-coin-random-year"], "pl": "random year"},
    {"lead": "Roo", "urls": ["https://sdbullion.com/australian-kangaroo-silver-coin-1-oz-random-year"], "pl": "random year"},
    {"lead": "Lunar", "urls": ["https://sdbullion.com/2026-1-oz-year-of-the-horse-silver-coin-lunar-series-iii"], "pl": "2026 Year of the Horse, Lunar Series III"},
    {"lead": "WTE", "urls": [], "pl": ""},  # no 1 oz silver bullion listing at SD
    {"lead": "P125", "urls": ["https://sdbullion.com/2024-1-oz-australian-perth-mints-125th-anniversary-silver-coin"], "pl": "2024 BU"},
    {"lead": "Maple", "urls": ["https://sdbullion.com/canadian-silver-maple-leaf-coin-random-year"], "pl": "random year"},
    {"lead": "MapleAU", "urls": ["https://sdbullion.com/1-oz-canadian-gold-maple-leaf-coin-random-year"], "pl": "random year"},
    {"lead": "Brit", "urls": [
        "https://sdbullion.com/2026-1-oz-silver-britannia-coin",
        "https://sdbullion.com/1-oz-britannia-silver-coin-random-year",
    ], "pl": "2026 1 oz BU"},
    {"lead": "Brit10", "urls": [
        "https://sdbullion.com/2026-1-10-oz-britannia-silver-coin",
        "https://sdbullion.com/1-10-oz-britannia-silver-coin-random-year",
    ], "pl": "2026 1/10 oz"},
    {"lead": "BritAU", "urls": ["https://sdbullion.com/1-oz-gold-britannia-coin-random-year"], "pl": "random year"},
    {"lead": "Phil", "urls": ["https://sdbullion.com/1-oz-austrian-silver-philharmonic-coin-random-year"], "pl": "silver, random year"},
    {"lead": "Lib", "urls": [
        "https://sdbullion.com/mexican-libertad-silver-coins-1-oz-random-year",
        "https://sdbullion.com/2024-1-oz-mexican-silver-libertad-coin",
    ], "pl": "random year"},
    {"lead": "ATB", "urls": ["https://sdbullion.com/5-oz-america-the-beautiful-silver-coin"], "pl": "random park bullion"},
    {"lead": "KrugAG", "urls": ["https://sdbullion.com/south-african-silver-krugerrand-coin-random-year"], "pl": "random year"},
    {"lead": "Kruger", "urls": ["https://sdbullion.com/1-oz-south-african-gold-krugerrand-coin-random-year"], "pl": "random year"},
    {"lead": "Buffalo", "urls": ["https://sdbullion.com/1-oz-american-gold-buffalo-coin-random-year"], "pl": "random year"},
    {"lead": "Eleph", "urls": [
        "https://sdbullion.com/2024-1-oz-somalia-elephant-silver-coin",
        "https://sdbullion.com/2019-somalian-african-elephant-silver-coin-1-oz",
    ], "pl": "2024 1 oz BU"},
    {"lead": "Beasts", "urls": ["https://sdbullion.com/2023-2-oz-tudor-beast-yale-of-beaufort-silver-coin"], "pl": "2023 Tudor Beast Yale of Beaufort 2 oz"},
    {"lead": "Round", "urls": ["https://sdbullion.com/1-oz-generic-silver-rounds"], "pl": "design our choice", "fixed": True},
    {"lead": "Bar1", "urls": ["https://sdbullion.com/generic-1-oz-silver-bar-999-fine-silver"], "pl": "design our choice", "fixed": True},
    {"lead": "Bar10", "urls": ["https://sdbullion.com/generic-10-oz-silver-bullion-bars"], "pl": "design our choice", "fixed": True},
    {"lead": "Kilo", "urls": ["https://sdbullion.com/generic-1-kilo-silver-bullion-bars"], "pl": "design our choice", "fixed": True},
    {"lead": "Bar100", "urls": ["https://sdbullion.com/100-oz-generic-silver-bullion-bars"], "pl": "design our choice", "fixed": True},
    {"lead": "Junk", "urls": ["https://sdbullion.com/90-percent-silver-10-dollar-face-value"], "pl": "$10 face 90% mixed, per $1 face", "divide": 10, "fixed": True},
]

# Nov 2/3 2026 hardcoded fallback (used only when no file exists yet).
FALLBACK_ITEMS = {
    "ASE": {"ask": 57.35, "dealer": SD, "date": "2026-11-03", "pl": "random year"},
    "E10": {"ask": 10.28, "dealer": "APMEX", "date": "2026-11-12", "pl": "APMEX 1/10 oz Walking Liberty / eagle round, check/wire, 1–99, in stock (dealer ask, not sold). ModernCoinMart SilverTowne version $13.51; plain 1/10 oz designs about $7.05 (Hero Bullion)"},
    "AGE": {"ask": 4099.10, "dealer": SD, "date": "2026-11-03", "pl": "random year"},
    "AGEH": {"ask": None, "dealer": SD, "date": "2026-11-03", "listed": False},
    "AGEQ": {"ask": None, "dealer": SD, "date": "2026-11-03", "listed": False},
    "AGET": {"ask": None, "dealer": SD, "date": "2026-11-03", "listed": False},
    "Panda": {"ask": 61.61, "dealer": SD, "date": "2026-11-03", "pl": "30 g random year (out of stock)", "oos": True},
    "Kook": {"ask": 61.35, "dealer": SD, "date": "2026-11-03", "pl": "random year"},
    "Koala": {"ask": 58.35, "dealer": SD, "date": "2026-11-03", "pl": "random year"},
    "Roo": {"ask": 54.85, "dealer": SD, "date": "2026-11-03", "pl": "random year"},
    "Lunar": {"ask": None, "dealer": SD, "date": "2026-11-03", "listed": False},
    "WTE": {"ask": None, "dealer": SD, "date": "2026-11-03", "listed": False},
    "P125": {"ask": 66.95, "askCheck": 66.95, "askCard": 69.74, "dealer": SD, "date": "2026-11-09", "pl": "BU", "bidCap": False},
    "Maple": {"ask": 55.85, "dealer": SD, "date": "2026-11-03", "pl": "random year"},
    "MapleAU": {"ask": 4056.84, "dealer": SD, "date": "2026-11-03", "pl": "random year"},
    "Brit": {"ask": 54.85, "dealer": SD, "date": "2026-11-03", "pl": "random year"},
    "Brit10": {"ask": 11.24, "dealer": SD, "date": "2026-11-21", "pl": "SD Bullion 2026 1/10 oz, check/wire, 1–15, in stock: $10.18 at silver $41.12 (dealer ask, not sold). APMEX 2026, 1–19: $14.76"},
    "BritAU": {"ask": 4049.95, "dealer": SD, "date": "2026-11-03", "pl": "random year"},
    "Phil": {"ask": 55.35, "dealer": SD, "date": "2026-11-03", "pl": "silver, random year"},
    "Lib": {"ask": 85.35, "dealer": SD, "date": "2026-11-03", "pl": "2024 1 oz BU (out of stock; no random-year listing)", "oos": True},
    "ATB": {"ask": 327.00, "dealer": SD, "date": "2026-11-04", "pl": "random park bullion, SD Bullion Nov 4"},
    "KrugAG": {"ask": 53.85, "dealer": SD, "date": "2026-11-03", "pl": "random year"},
    "Kruger": {"ask": 4009.95, "dealer": SD, "date": "2026-11-03", "pl": "random year"},
    "Buffalo": {"ask": 4219.95, "dealer": SD, "date": "2026-11-03", "pl": "random year"},
    "Eleph": {"ask": None, "dealer": SD, "date": "2026-11-03", "listed": False},
    "Beasts": {"ask": 122.70, "dealer": SD, "date": "2026-11-03", "pl": "2023 Tudor Beast Yale of Beaufort 2 oz"},
    "Round": {"ask": 50.68, "dealer": SD, "date": "2026-11-02", "pl": "design our choice"},
    "Bar1": {"ask": 53.20, "dealer": SD, "date": "2026-11-02", "pl": "design our choice"},
    "Bar10": {"ask": 531.92, "dealer": SD, "date": "2026-11-02", "pl": "design our choice"},
    "Kilo": {"ask": 1710.62, "dealer": SD, "date": "2026-11-02", "pl": "design our choice"},
    "Bar100": {"ask": 5219.30, "dealer": SD, "date": "2026-11-02", "pl": "design our choice; Engelhard or Johnson Matthey $5,418.31"},
    "Junk": {"ask": 36.01, "dealer": SD, "date": "2026-11-02", "pl": "$10 face 90% mixed, $360.06 ÷ 10"},
}


def log(msg: str) -> None:
    print(msg, flush=True)


def find_repo(start: Path) -> Path:
    for p in [start, *start.parents]:
        if (p / "prices.json").exists() or (p / ".git").exists() and (p / "index.html").exists():
            return p
    # common layouts: this script in cl-build or coin-lookup/scripts
    for cand in [start / "coin-lookup", start.parent / "coin-lookup", Path("/workspace/coin-lookup")]:
        if (cand / "prices.json").exists() or (cand / "index.html").exists():
            return cand
    return start


def now_pt() -> datetime:
    return datetime.now(PT)


def iso_date(dt: datetime | None = None) -> str:
    return (dt or now_pt()).date().isoformat()


def iso_ts(dt: datetime | None = None) -> str:
    d = dt or now_pt()
    return d.isoformat(timespec="seconds")


def get(url: str, timeout: int = 30) -> tuple[int, str]:
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "text/html,application/xhtml+xml"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw = r.read()
            code = r.getcode() or 200
            return code, raw.decode("utf-8", "replace")
    except Exception as e:
        # curl often still works when urllib is blocked
        try:
            p = subprocess.run(
                ["curl", "-sL", "-m", str(timeout), "-A", UA, "-w", "\n__HTTP__%{http_code}", url],
                capture_output=True, text=True, timeout=timeout + 5,
            )
            body = p.stdout or ""
            m = re.search(r"\n__HTTP__(\d+)\s*$", body)
            if m:
                return int(m.group(1)), body[: m.start()]
            return 0, f"curl failed: {p.stderr or body[:200]}"
        except Exception as e2:
            return 0, f"{type(e).__name__}: {e}; curl: {e2}"


def parse_sd_product(html: str, url: str) -> dict | None:
    """Parse an SD Bullion product page for qty-1 check/wire and card asks."""
    if not html or len(html) < 2000:
        return None
    title_m = re.search(r"<title>(.*?)</title>", html, re.S | re.I)
    title = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", "", title_m.group(1))).strip() if title_m else ""
    if re.search(r"\b404\b", title) and "bullion" not in title.lower():
        return None
    # Need a real product price table, not a 404 chrome page
    block_m = re.search(
        r'data-testid="pdp-tier-price-container"[\s\S]{0,80000}?</table>',
        html, re.I,
    )
    block = block_m.group(0) if block_m else ""
    if not block:
        # some pages may still have the table without that test id
        block_m = re.search(
            r'class="\s*prices-tier items[\s\S]{0,80000}?</table>',
            html, re.I,
        )
        block = block_m.group(0) if block_m else ""
    if not block:
        return None

    # First quantity tier (qty 1)
    row_m = re.search(
        r'<tr[^>]*data-min-qty="1"[^>]*>[\s\S]*?</tr>',
        block, re.I,
    )
    row = row_m.group(0) if row_m else block

    def amt(payment: str) -> float | None:
        m = re.search(
            rf'data-nfusions-payment-type="{payment}"[^>]*data-price-amount="([\d.]+)"',
            row, re.I,
        )
        if not m:
            m = re.search(
                rf'data-price-amount="([\d.]+)"[^>]*data-nfusions-payment-type="{payment}"',
                row, re.I,
            )
        if not m:
            return None
        try:
            v = float(m.group(1))
        except ValueError:
            return None
        return v if 0 < v < 1_000_000 else None

    check = amt("cash_price")
    card = amt("cc_paypal_price")
    if check is None:
        # JSON-LD fallback: typically the qty-1 check/wire price
        for m in re.findall(r'<script type="application/ld\+json">(.*?)</script>', html, re.S | re.I):
            try:
                data = json.loads(m)
            except Exception:
                continue
            stack = [data]
            while stack:
                o = stack.pop()
                if isinstance(o, dict):
                    if o.get("@type") == "Offer" or "price" in o:
                        try:
                            v = float(str(o.get("price") or o.get("lowPrice") or ""))
                        except ValueError:
                            v = 0
                        if 0 < v < 1_000_000 and check is None:
                            check = v
                    stack.extend(o.values())
                elif isinstance(o, list):
                    stack.extend(o)

    if check is None:
        return None

    # Stock: prefer the schema.org mark in the price container, then JSON-LD
    oos = None
    if re.search(r"schema\.org/OutOfStock", block, re.I) or re.search(r"schema\.org/OutOfStock", html, re.I):
        # JSON-LD of THIS product (not related items) — use the first Product block
        oos = True
    if re.search(r"schema\.org/InStock", block):
        oos = False
    if oos is None:
        m = re.search(r'"availability"\s*:\s*"https?://schema\.org/(InStock|OutOfStock)"', html)
        if m:
            oos = m.group(1) == "OutOfStock"
    if oos is None:
        oos = False

    return {
        "askCheck": check,
        "askCard": card,
        "ask": check,
        "oos": bool(oos),
        "title": title,
        "url": url,
        "dealer": SD,
    }


def apply_divide(parsed: dict, divide: int | None) -> dict:
    if not divide or divide == 1:
        return parsed
    out = dict(parsed)
    for k in ("ask", "askCheck", "askCard"):
        if out.get(k) is not None:
            out[k] = round(out[k] / divide, 2)
            out[k + "Lot"] = parsed[k]
    out["lot"] = divide
    return out


def load_spot(repo: Path) -> dict:
    # 1. Live Kitco spot first (avoids stamping stale overnight prices.json)
    try:
        c_ag, b_ag = get("https://proxy.kitco.com/getPM?symbol=AG&currency=USD&unit=ounce")
        c_au, b_au = get("https://proxy.kitco.com/getPM?symbol=AU&currency=USD&unit=ounce")
        if c_ag == 200 and c_au == 200:
            p_ag = b_ag.strip().split(",")
            p_au = b_au.strip().split(",")
            ag = float(p_ag[4])
            au = float(p_au[4])
            if 5 < ag < 500 and 500 < au < 20000:
                return {
                    "gold": round(au, 2),
                    "silver": round(ag, 3),
                    "source": "kitco.com (live)",
                    "quoteTime": p_ag[3],
                    "updatedAt": iso_ts(),
                }
    except Exception as e:
        log(f"kitco live spot failed: {e}")
    # 2. Live gold-api.com fallback
    try:
        a = json.loads(get("https://api.gold-api.com/price/XAG")[1])
        u = json.loads(get("https://api.gold-api.com/price/XAU")[1])
        ag = float(a["price"])
        au = float(u["price"])
        if 5 < ag < 500 and 500 < au < 20000:
            return {
                "gold": round(au, 2),
                "silver": round(ag, 3),
                "source": "gold-api.com (live fallback)",
                "updatedAt": a.get("updatedAt") or iso_ts(),
            }
    except Exception as e:
        log(f"gold-api fallback failed: {e}")
    # 3. Last resort: local prices.json
    p = repo / "prices.json"
    if p.exists():
        try:
            d = json.loads(p.read_text())
            if 5 < float(d.get("silver", 0)) < 500 and 500 < float(d.get("gold", 0)) < 20000:
                return d
        except Exception as e:
            log(f"prices.json unreadable: {e}")
    return {}


def load_existing(path: Path) -> dict:
    if path.exists():
        try:
            d = json.loads(path.read_text())
            if isinstance(d, dict) and isinstance(d.get("items"), dict):
                return d
        except Exception as e:
            log(f"existing {path.name} unreadable, starting from fallback: {e}")
    return {
        "updatedAt": None,
        "spot": {},
        "items": {k: dict(v) for k, v in FALLBACK_ITEMS.items()},
        "failed": [],
    }


def money(v) -> float | None:
    if v is None:
        return None
    try:
        x = float(v)
    except (TypeError, ValueError):
        return None
    return x if x > 0 else None


def refresh(repo: Path, out_path: Path, sleep_s: float = 0.45) -> dict:
    fetched_at = now_pt()
    today = iso_date(fetched_at)
    existing = load_existing(out_path)
    items = {k: dict(v) for k, v in existing.get("items", {}).items()}
    # ensure every catalog lead is present
    for row in CATALOG:
        items.setdefault(row["lead"], dict(FALLBACK_ITEMS.get(row["lead"], {"ask": None, "dealer": SD, "date": "2026-11-03"})))

    spot = load_spot(repo)
    spot_ag = float(spot["silver"]) if spot.get("silver") else None
    spot_au = float(spot["gold"]) if spot.get("gold") else None

    failed: list[dict] = []
    refreshed = 0
    kept = 0

    for i, row in enumerate(CATALOG):
        lead = row["lead"]
        urls = list(row.get("urls") or [])
        if i:
            time.sleep(sleep_s)
        if not urls:
            # Confirmed no listing to fetch (e.g. WTE 1 oz silver). Keep old ask;
            # record a check date only when there was already no ask.
            old = items.get(lead) or {}
            if money(old.get("ask")) is None:
                items[lead] = {
                    **old,
                    "ask": None,
                    "dealer": old.get("dealer") or SD,
                    "date": old.get("date") or "2026-11-03",
                    "listed": False,
                    "note": "No 1 oz silver bullion product page at SD Bullion",
                }
                log(f"KEEP  {lead}: no product URL, still unlisted (old date {old.get('date')})")
            else:
                log(f"KEEP  {lead}: no product URL, keeping {old.get('ask')} from {old.get('date')}")
            kept += 1
            failed.append({"lead": lead, "reason": "no product URL"})
            continue

        parses = []
        errors = []
        for url in urls:
            code, body = get(url)
            if code != 200 or not isinstance(body, str) or "<html" not in body.lower():
                errors.append(f"{url} HTTP {code}")
                log(f"  fail {lead}: HTTP {code} {url}")
                continue
            parsed = parse_sd_product(body, url)
            if not parsed:
                errors.append(f"{url} parse failed (title={(re.search(r'<title>(.*?)</title>', body, re.S) or type('',(),{'group':lambda *_: '?'})()).group(1)[:80]})")
                log(f"  fail {lead}: parse failed {url} ({len(body)} bytes)")
                continue
            parsed = apply_divide(parsed, row.get("divide"))
            parses.append(parsed)
            log(f"  got  {lead}: check={parsed.get('askCheck')} card={parsed.get('askCard')} oos={parsed.get('oos')} {url}")
            if not parsed.get("oos"):
                break  # first in-stock is enough

        # Prefer an in-stock parse; else first parse with an ask
        chosen = next((p for p in parses if not p.get("oos") and money(p.get("ask"))), None)
        if chosen is None:
            chosen = next((p for p in parses if money(p.get("ask"))), None)

        if chosen is None:
            old = items.get(lead) or {}
            kept += 1
            reason = "; ".join(errors) or "no parse"
            failed.append({"lead": lead, "reason": reason})
            log(f"KEEP  {lead}: {reason}; keeping ask={old.get('ask')} date={old.get('date')}")
            continue

        # Brit10 pl depends on which URL won
        pl = row.get("pl") or items.get(lead, {}).get("pl")
        url = chosen["url"]
        if lead == "Brit10":
            pl = "2026 1/10 oz" if "2026" in url else "random year, 1/10 oz"
        elif lead == "Brit":
            pl = "2026 1 oz BU" if "2026" in url else "random year"
        elif lead == "Lib":
            pl = "random year" if "random-year" in url else "2024 1 oz BU"
        elif lead == "Eleph":
            if "2024" in url:
                pl = "2024 1 oz BU"
            elif "2019" in url:
                pl = "2019 1 oz BU"

        new_item = {
            "ask": chosen["ask"],
            "askCheck": chosen.get("askCheck"),
            "askCard": chosen.get("askCard"),
            "dealer": chosen.get("dealer") or SD,
            "date": today,
            "pl": pl,
            "url": url,
            "oos": bool(chosen.get("oos")),
            "listed": True,
        }
        if row.get("divide"):
            new_item["lot"] = row["divide"]
            if chosen.get("askCheckLot") is not None:
                new_item["askCheckLot"] = chosen["askCheckLot"]
            if chosen.get("askCardLot") is not None:
                new_item["askCardLot"] = chosen["askCardLot"]
        if row.get("fixed"):
            new_item["fixed"] = True
        if spot_ag:
            new_item["spotAg"] = spot_ag
        if spot_au:
            new_item["spotAu"] = spot_au
        # P125 historically had no bid cap; once we have a live ask, use it
        items[lead] = new_item
        refreshed += 1
        log(f"OK    {lead}: {new_item['dealer']} {today} check/wire ${new_item['ask']}"
            + (f" card ${new_item['askCard']}" if new_item.get("askCard") else "")
            + (" OOS" if new_item["oos"] else ""))

    out = {
        "updatedAt": iso_ts(fetched_at),
        "spot": spot,
        "items": items,
        "failed": failed,
    }
    # stable key order
    text = json.dumps(out, indent=2, sort_keys=False) + "\n"
    tmp = out_path.with_suffix(out_path.suffix + ".tmp")
    tmp.write_text(text)
    tmp.replace(out_path)
    log(f"Wrote {out_path}  refreshed={refreshed} kept_stale={kept} failed={len(failed)}")
    if failed:
        for f in failed:
            log(f"  FAILED {f['lead']}: {f['reason']}")
    return out


def git_push_only(repo: Path, rel: str) -> None:
    """Commit and push only rel, rebasing on latest main. No force push."""
    def run(args, check=True):
        return subprocess.run(args, cwd=repo, check=check, text=True, capture_output=True)

    st = run(["git", "status", "--porcelain", rel], check=False)
    if st.returncode != 0:
        log(st.stderr)
        raise SystemExit("git status failed")
    if not st.stdout.strip():
        log("No change to commit")
        return
    run(["git", "add", "--", rel])
    msg = f"dealer prices {datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')}"
    # -c so we do not overwrite the repo's user.name (used for app version commits)
    run(["git", "-c", "user.name=dealer-bot", "-c", "user.email=dealer-bot@users.noreply.github.com", "commit", "-m", msg])
    last_err = ""
    for i in range(1, 6):
        pull = run(["git", "pull", "--rebase", "-q"], check=False)
        if pull.returncode != 0:
            last_err = pull.stderr or pull.stdout
            log(f"rebase attempt {i} failed: {last_err}")
            run(["git", "rebase", "--abort"], check=False)
            time.sleep(i * 10)
            continue
        push = run(["git", "push"], check=False)
        if push.returncode == 0:
            log("Pushed " + rel)
            return
        last_err = push.stderr or push.stdout
        log(f"push attempt {i} failed: {last_err}")
        time.sleep(i * 10)
    log("push failed after retries")
    raise SystemExit(last_err or "push failed")


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--repo", type=Path, help="coin-lookup repo root (contains prices.json)")
    ap.add_argument("--out", type=Path, help="path to dealer-prices.json")
    ap.add_argument("--push", action="store_true", help="commit and push only dealer-prices.json")
    ap.add_argument("--sleep", type=float, default=0.45, help="delay between fetches (seconds)")
    args = ap.parse_args(argv)

    here = Path(__file__).resolve().parent
    repo = (args.repo or find_repo(Path.cwd()) or find_repo(here)).resolve()
    out = (args.out or (repo / "dealer-prices.json")).resolve()
    log(f"repo={repo}")
    log(f"out={out}")
    refresh(repo, out, sleep_s=args.sleep)
    if args.push:
        # only the prices file, relative to repo
        try:
            rel = str(out.relative_to(repo))
        except ValueError:
            log("--push requires --out inside the repo")
            return 1
        if rel != "dealer-prices.json" and Path(rel).name != "dealer-prices.json":
            log(f"refusing to commit unexpected path {rel}")
            return 1
        git_push_only(repo, rel)
    return 0


if __name__ == "__main__":
    sys.exit(main())
