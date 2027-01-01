"use strict";
const $ = (s) => document.querySelector(s);
const STATIC = !!window.ALS_STATIC;
const getJ = (u) => fetch(u, { cache: "no-cache" }).then((r) => (r.ok ? r.json() : Promise.reject(r)));
let ROWS_ALL = null;
// Phone app: no server, the same API is pre-built as JSON files next to index.html.
async function api(p, o) {
  if (!STATIC) return fetch(p, o).then((r) => (r.ok ? r.json() : Promise.reject(r)));
  if (o && o.method === "POST") return {};
  const [path, q] = p.split("?");
  if (path === "/api/rows") {
    if (!ROWS_ALL) ROWS_ALL = await getJ("api/rows.json");
    const want = new URLSearchParams(q).get("syms").split(",").filter(Boolean);
    return want.map((s) => ROWS_ALL[s.toUpperCase()] || { symbol: s.toUpperCase(), missing: true });
  }
  return getJ("api/" + path.slice(5) + ".json");
}

const S = {
  setup: localStorage.getItem("setup") || "momentum",
  sym: localStorage.getItem("sym") || null,
  tf: "1d",
  rows: [],
  sort: { key: "rank", dir: 1 },
  pricesAt: null,
  universe: [],
  plan: null,
  watch: JSON.parse(localStorage.getItem("watch") || "[]"),
  alerts: JSON.parse(localStorage.getItem("alerts") || "[]"),
  alertSetups: JSON.parse(localStorage.getItem("alertSetups") || "[]"),
  unread: 0,
  prevMembers: null,
  prevWatch: null,
  bt: null,
  labels: {},
};

// ---------------------------------------------------------------- format
const num = (x, d = 2) => (x == null ? "—" : x.toLocaleString("en-IN", { minimumFractionDigits: d, maximumFractionDigits: d }));
const pct = (x, d = 1) => (x == null ? "—" : (x >= 0 ? "+" : "") + (x * 100).toFixed(d) + "%");
const cls = (x) => (x == null ? "" : x >= 0 ? "up" : "down");
const inr = (x) => (x == null ? "—" : "₹" + Math.round(x).toLocaleString("en-IN"));
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

function spark(v, w = 70, h = 20) {
  if (!v || v.length < 2) return "";
  const lo = Math.min(...v), hi = Math.max(...v), r = hi - lo || 1;
  const pts = v.map((y, i) => `${((i / (v.length - 1)) * w).toFixed(1)},${(h - ((y - lo) / r) * h).toFixed(1)}`).join(" ");
  const c = v[v.length - 1] >= v[0] ? "var(--up)" : "var(--down)";
  return `<svg class="spark" width="${w}" height="${h}"><polyline fill="none" stroke="${c}" stroke-width="1.3" points="${pts}"/></svg>`;
}

// ---------------------------------------------------------------- status
async function pollStatus() {
  try {
    const st = await api("/api/status");
    const m = $("#mkt");
    m.textContent = st.market_open ? "MARKET OPEN" : "MARKET CLOSED";
    m.className = "pill " + (st.market_open ? "open" : "closed");
    if (STATIC) {
      const ageMin = Math.round((Date.now() - new Date(st.built).getTime()) / 60000);
      const open = marketOpenIST();
      m.textContent = open ? "MARKET OPEN" : "MARKET CLOSED";
      m.className = "pill " + (open ? "open" : "closed");
      st.next_refresh_s = null;
      $("#clock").textContent = `updated ${st.now}` + (ageMin > 45 ? ` (${ageMin < 120 ? ageMin + " min" : Math.round(ageMin / 60) + " h"} ago)` : "");
      st.delivery_date = null;
    } else $("#clock").textContent = st.now;
    $("#fresh").textContent = st.prices_at
      ? `prices ${st.prices_at}` + (st.next_refresh_s != null ? ` · next in ${st.next_refresh_s}s` : "") + (st.delivery_date ? ` · delivery ${st.delivery_date}` : "")
      : "";
    const booting = !st.loaded;
    $("#boot").classList.toggle("hidden", !booting && !st.status.startsWith("error"));
    $("#bootmsg").textContent = st.status;
    if (st.loaded && st.prices_at !== S.pricesAt) {
      const first = S.pricesAt === null;
      S.pricesAt = st.prices_at;
      await loadOverview();
      await loadSetup(S.setup, true);
      checkAlerts();
      if (first && !S.universe.length) S.universe = await api("/api/universe");
      loadNext();
      loadNews();
      loadGlobal();
      loadJournalB();
      if (S.sym) loadSymbol(S.sym, false);
      else if (S.rows.length) loadSymbol(S.rows[0].symbol);
    }
  } catch (e) { $("#fresh").textContent = "server unreachable"; }
}

// -------------------------------------------------------------- overview
async function loadOverview() {
  const o = await api("/api/overview");
  $("#acct").textContent = `capital ${inr(o.account.capital)}, ${(o.account.risk * 100).toFixed(1)}% risk per trade (edit alscreen/config.py)`;
  $("#indices").innerHTML = o.indices.map((i) => `
    <div class="idx"><div class="n">${esc(i.name)}</div>
      <div class="v">${num(i.last)} <span class="${i.name === "INDIA VIX" ? "" : cls(i.chg)}" style="font-size:12px">${i.chg == null ? "" : (i.chg >= 0 ? "+" : "") + i.chg.toFixed(2) + "%"}</span></div>
      <div class="s">${i.adv != null && i.name !== "INDIA VIX" ? `A/D ${i.adv}/${i.dec} · ` : ""}1M ${i.chg30d == null ? "—" : i.chg30d.toFixed(1) + "%"}${i.pe ? ` · PE ${i.pe}` : ""}</div></div>`).join("");

  const b = o.breadth;
  if (b) {
    const bc = b.regime === "Risk-on" ? "on" : b.regime === "Risk-off" ? "off" : "neu";
    $("#regime").innerHTML = `
      <div class="ch" style="flex-basis:100%;margin:0"><h4>Market breadth</h4><span>how many stocks are in uptrends; the system sells everything below 40%</span></div>
      <span class="badge ${bc}">${b.regime}</span>
      <div class="kv"><b>${(b.above50 * 100).toFixed(0)}%</b><span>above EMA50</span></div>
      <div class="kv"><b>${(b.above200 * 100).toFixed(0)}%</b><span>above EMA200</span></div>
      <div class="kv"><b><span class="up">${b.adv}</span> / <span class="down">${b.dec}</span></b><span>adv / dec</span></div>
      <div class="kv"><b><span class="up">${b.new_highs}</span> / <span class="down">${b.new_lows}</span></b><span>52W highs / lows</span></div>
      <div class="kv"><b>${b.n}</b><span>stocks screened</span></div>
      ${b.rule_breadth != null ? `<div class="kv" title="Breadth regime rule (tested): stand aside below 40% of stocks above their 50-day EMA, re-enter above 50%. In the survivorship-free test it cut the best system's max drawdown from -34% to -21% for ~4.7pp of CAGR."><b class="${b.rule_off ? "down" : "up"}">${b.rule_off ? "STAND ASIDE" : "IN MARKET"}</b><span>breadth rule · ${(b.rule_breadth * 100).toFixed(0)}% (off &lt;40 / on &gt;50)${b.rule_since ? " · since " + b.rule_since : ""}</span></div>` : ""}
      <div class="note">${esc(b.regime_note)}</div>`;
  }

  o.setups.forEach((s) => (S.labels[s.key] = s.label));
  $("#tabs").innerHTML = o.setups.map((s) =>
    `<button data-k="${s.key}" class="${s.key === S.setup ? "on" : ""}">${esc(s.label)}<span class="cnt">${s.count}</span></button>`).join("")
    + `<button data-k="watch" class="${S.setup === "watch" ? "on" : ""}">★ Watchlist<span class="cnt">${S.watch.length}</span></button>`;
  $("#tabs").querySelectorAll("button").forEach((b) => (b.onclick = () => loadSetup(b.dataset.k)));

  const maxr = Math.max(...o.sectors.map((s) => Math.abs(s.ret1m || 0)), 0.01);
  $("#sectors").innerHTML = o.sectors.map((s) => `
    <div class="sec"><span class="nm l" title="${esc(s.industry)}" style="text-align:left">${s.leading ? '<b style="color:var(--up)" title="Leading sector: top 30% by 3-month median return">▲ </b>' : ""}${esc(s.industry)} <span class="muted">${s.n}</span></span>
      <span class="${cls(s.ret1m)}">${pct(s.ret1m)}</span><span class="${cls(s.chg)}">${pct(s.chg, 2)}</span>
      <span class="muted">${Math.round(s.above50 * 100)}%</span>
      <div class="bar"><i style="width:${Math.round(s.above50 * 100)}%;background:${(s.ret1m || 0) >= 0 ? "var(--up)" : "var(--down)"};opacity:.6"></i></div></div>`).join("");
}

// ---------------------------------------------------------------- table
const COLS = [
  { k: "rank", t: "#" },
  { k: "symbol", t: "Symbol", l: true },
  { k: "close", t: "Price" },
  { k: "chg", t: "Chg" },
  { k: "spark", t: "40D", nosort: true },
  { k: "rsi", t: "RSI" },
  { k: "vol_ratio", t: "Vol×" },
  { k: "rs3m", t: "RS 3M" },
  { k: "dist_hi52", t: "vs 52WH" },
  { k: "deliv", t: "Deliv" },
  { k: "entry", t: "Entry" },
  { k: "stop", t: "Stop" },
  { k: "qty", t: "Qty" },
  { k: "rr", t: "R:R" },
];
const val = (r, k) => (["entry", "stop", "qty", "rr"].includes(k) ? r.plan?.[k] : r[k]);

async function loadSetup(k, keepSel = false) {
  S.setup = k;
  localStorage.setItem("setup", k);
  document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("on", b.dataset.k === k));
  if (k === "watch") {
    S.rows = S.watch.length ? (await api("/api/rows?syms=" + encodeURIComponent(S.watch.join(","))))
      .map((r, i) => ({ ...r, rank: i + 1, name: r.missing ? "not in Nifty 500 screen" : r.name })) : [];
    $("#setupinfo").innerHTML = "Stocks you starred (☆ next to the chart title). Tags show which setups each one is in right now. You get an alert when one enters a setup, crosses its planned entry, or hits its stop.";
    $("#bt").classList.add("hidden");
  } else {
    const d = await api("/api/screener/" + k);
    S.rows = d.rows;
    $("#setupinfo").innerHTML = esc(d.desc);
    renderBacktest(k);
  }
  if (!keepSel) S.sort = { key: "rank", dir: 1 };
  renderTable();
}

function renderTable() {
  const { key, dir } = S.sort;
  const rows = [...S.rows].sort((a, b) => {
    const x = val(a, key), y = val(b, key);
    if (x == null) return 1; if (y == null) return -1;
    return (x > y ? 1 : x < y ? -1 : 0) * dir;
  });
  $("#tbl thead").innerHTML = "<tr>" + COLS.map((c) =>
    `<th class="${c.l ? "l" : ""}" data-k="${c.k}">${c.t}${key === c.k ? (dir > 0 ? " ▲" : " ▼") : ""}</th>`).join("") + "</tr>";
  $("#tbl thead").querySelectorAll("th").forEach((th) => {
    const c = COLS.find((x) => x.k === th.dataset.k);
    if (c.nosort) return;
    th.onclick = () => { S.sort = { key: c.k, dir: S.sort.key === c.k ? -S.sort.dir : (c.k === "rank" || c.k === "symbol" ? 1 : -1) }; renderTable(); };
  });
  $("#tbl tbody").innerHTML = rows.map((r) => {
    const p = r.plan || {};
    return `<tr data-s="${esc(r.symbol)}" class="${r.symbol === S.sym ? "sel" : ""}">
      <td>${r.rank}</td>
      <td class="l"><b>${esc(r.symbol)}</b>${r.event ? '<span class="flag" title="Board meeting / results within a week">⚑ event</span>' : ""}<span class="nm">${esc(r.name)}</span>${(r.setups || []).map((x) => `<span class="tag-s">${esc(x.label)} #${x.rank}</span>`).join("")}</td>
      <td>${num(r.close)}</td>
      <td class="${cls(r.chg)}">${pct(r.chg, 2)}</td>
      <td>${spark(r.spark)}</td>
      <td>${r.rsi == null ? "—" : r.rsi.toFixed(0)}</td>
      <td>${r.vol_ratio == null ? "—" : r.vol_ratio.toFixed(1)}</td>
      <td class="${cls(r.rs3m)}">${pct(r.rs3m)}</td>
      <td>${pct(r.dist_hi52)}</td>
      <td>${r.deliv == null ? "—" : r.deliv.toFixed(0) + "%"}</td>
      <td>${num(p.entry)}</td>
      <td class="down">${num(p.stop)}</td>
      <td>${p.qty ?? "—"}</td>
      <td>${p.rr == null ? (r.plan ? "trail" : "—") : p.rr.toFixed(1)}</td></tr>`;
  }).join("");
  $("#empty").classList.toggle("hidden", rows.length > 0);
  $("#empty").textContent = S.setup === "watch" ? "Your watchlist is empty. Open a stock and click ☆ to add it." : "No stocks qualify for this setup right now.";
  $("#tbl tbody").querySelectorAll("tr").forEach((tr) => (tr.onclick = () => { loadSymbol(tr.dataset.s); showDetail(); }));
}

// ---------------------------------------------------------------- chart
let chart, rsiChart, candle, volS, e20, e50, e200, rsiS, planLines = [];
function initCharts() {
  const base = {
    layout: { background: { color: "transparent" }, textColor: "#7f899e", fontSize: 11, fontFamily: "Inter, Segoe UI, system-ui, sans-serif" },
    grid: { vertLines: { color: "#161b26" }, horzLines: { color: "#161b26" } },
    rightPriceScale: { borderColor: "#222938", minimumWidth: 72 },
    timeScale: { borderColor: "#222938", timeVisible: true, secondsVisible: false },
    crosshair: { mode: 0, vertLine: { color: "#4a5470", labelBackgroundColor: "#2e3649" }, horzLine: { color: "#4a5470", labelBackgroundColor: "#2e3649" } },
    autoSize: true,
  };
  chart = LightweightCharts.createChart($("#chart"), base);
  candle = chart.addCandlestickSeries({ upColor: "#2ec27e", downColor: "#f25f68", borderVisible: false, wickUpColor: "#2ec27e", wickDownColor: "#f25f68" });
  volS = chart.addHistogramSeries({ priceScaleId: "", priceFormat: { type: "volume" }, lastValueVisible: false, priceLineVisible: false });
  volS.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
  candle.priceScale().applyOptions({ scaleMargins: { top: 0.06, bottom: 0.2 } });
  const ln = (c) => chart.addLineSeries({ color: c, lineWidth: 1.4, lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false });
  e20 = ln("#f0b44c"); e50 = ln("#4fc3f7"); e200 = ln("#e07bf2");

  rsiChart = LightweightCharts.createChart($("#rsichart"), { ...base, layout: { ...base.layout, attributionLogo: false }, timeScale: { ...base.timeScale, visible: false } });
  rsiS = rsiChart.addLineSeries({ color: "#8b9cff", lineWidth: 1.2, priceLineVisible: false, priceFormat: { type: "price", precision: 0, minMove: 1 } });
  [70, 30].forEach((p) => rsiS.createPriceLine({ price: p, color: "#3a4358", lineStyle: 2, lineWidth: 1, axisLabelVisible: true }));
  rsiChart.priceScale("right").applyOptions({ scaleMargins: { top: 0.1, bottom: 0.1 } });

  // keep the RSI pane aligned with the price pane
  let syncing = false;
  const sync = (src, dst) => src.timeScale().subscribeVisibleLogicalRangeChange((r) => {
    if (syncing || !r) return; syncing = true; dst.timeScale().setVisibleLogicalRange(r); syncing = false;
  });
  sync(chart, rsiChart); sync(rsiChart, chart);
}

function unzipChart(z) {
  const ln = (a) => z.t.map((t, i) => ({ time: t, value: a[i] })).filter((p) => p.value != null);
  return {
    bars: z.t.map((t, i) => ({ time: t, open: z.o[i], high: z.h[i], low: z.l[i], close: z.c[i] })),
    volume: z.t.map((t, i) => ({ time: t, value: z.v[i], up: z.c[i] >= z.o[i] })),
    ema20: ln(z.e20), ema50: ln(z.e50), ema200: ln(z.e200), rsi: ln(z.rsi),
  };
}

async function loadChart(sym) {
  const msg = $("#chartmsg");
  try {
    let d = await api(`/api/chart/${encodeURIComponent(sym)}?tf=${S.tf}`);
    if (d.z) d = unzipChart(d);
    if (sym !== S.sym) return;
    msg.classList.add("hidden");
    candle.setData(d.bars);
    volS.setData(d.volume.map((v) => ({ time: v.time, value: v.value, color: v.up ? "rgba(46,194,126,.32)" : "rgba(242,95,104,.32)" })));
    e20.setData(d.ema20); e50.setData(d.ema50); e200.setData(d.ema200);
    rsiS.setData(d.rsi);
    drawPlan();
    const n = d.bars.length, show = { "5m": 150, "15m": 130, "1h": 140, "1d": 160, "1wk": 150 }[S.tf] || 150;
    chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - show), to: n + 3 });
  } catch (e) {
    msg.textContent = "Chart data unavailable for " + sym + " on this timeframe.";
    msg.classList.remove("hidden");
  }
}

function drawPlan() {
  planLines.forEach((l) => candle.removePriceLine(l));
  planLines = [];
  const p = S.plan;
  $("#lplan").classList.toggle("hidden", !p);
  if (!p) return;
  const add = (price, color, title) => price && planLines.push(candle.createPriceLine({ price, color, lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title }));
  add(p.entry, "#8b9cff", "entry"); add(p.stop, "#f25f68", "stop"); add(p.target, "#2ec27e", "target");
}

// ---------------------------------------------------------------- symbol panel
async function loadSymbol(sym, resetTf = false) {
  S.sym = sym;
  localStorage.setItem("sym", sym);
  document.querySelectorAll("#tbl tbody tr").forEach((tr) => tr.classList.toggle("sel", tr.dataset.s === sym));
  $("#csym").textContent = sym;
  renderStar();
  let info = null;
  try { info = await api("/api/stock/" + encodeURIComponent(sym)); } catch (e) { /* outside universe */ }
  if (sym !== S.sym) return;
  const f = info?.features;
  $("#cname").textContent = f ? `${f.name} · ${f.industry}` : "";
  $("#cpx").textContent = f ? num(f.close) : "";
  $("#cchg").innerHTML = f ? `<span class="${cls(f.chg)}">${pct(f.chg, 2)}</span>` : "";
  $("#ctrend").textContent = f ? f.trend : "";
  $("#ctrend").classList.toggle("hidden", !f);

  const mine = info?.setups || [];
  const here = mine.find((s) => s.setup === S.setup) || mine[0];
  S.plan = here ? here.plan : null;
  if (here) {
    const p = here.plan;
    $("#plancard").innerHTML = `<div class="plan"><h4>Trade plan · ${esc(here.label)} #${here.rank}</h4>
      <div class="planrow">
        <div><span>Entry</span><b>${num(p.entry)}</b></div>
        <div><span>Stop</span><b class="down">${num(p.stop)}</b></div>
        <div><span>Target</span><b class="up">${p.target ? num(p.target) : "trail"}</b></div>
        <div><span>Risk to stop</span><b>${(p.risk_pct * 100).toFixed(1)}%</b></div>
        <div><span>Qty</span><b>${p.qty}</b></div>
        <div><span>Capital</span><b>${inr(p.capital)}</b></div>
        <div><span>Max loss</span><b class="down">${inr(p.max_loss)}</b></div>
        <div><span>R:R</span><b>${p.rr == null ? "—" : p.rr.toFixed(1)}</b></div>
      </div>
      <div class="plannote">${esc(p.note)}${mine.length > 1 ? ` · also in: ${mine.filter((m) => m !== here).map((m) => esc(m.label)).join(", ")}` : ""}</div></div>`;
  } else {
    $("#plancard").innerHTML = `<div class="plan"><h4>Trade plan</h4><span class="muted">${f ? "Not in any setup right now." : "Not in the Nifty 500 screen; chart only."}</span></div>`;
  }

  $("#pointers").innerHTML = `<h4>Pointers</h4>` + (info?.pointers?.length
    ? info.pointers.map((p) => `<div class="ptr ${p.kind}"><i>${p.kind === "good" ? "▲" : p.kind === "bad" ? "▼" : "●"}</i><span>${esc(p.text)}</span></div>`).join("")
    : `<span class="muted">—</span>`);

  $("#stats").innerHTML = f ? `<h4>Key levels & stats ${f.live ? '<span class="muted">(live bar)</span>' : `<span class="muted">(as of ${f.date})</span>`}</h4><div class="g">
    <div><span>Day range</span>${num(f.low)} – ${num(f.high)}</div>
    <div><span>Gap at open</span><span class="${cls(f.gap)}" style="display:inline">${pct(f.gap, 2)}</span></div>
    <div><span>ATR(14)</span>${num(f.atr)} (${pct(f.atr_pct)})</div>
    <div><span>52W high</span>${num(f.hi52)}</div>
    <div><span>52W low</span>${num(f.lo52)}</div>
    <div><span>20D high</span>${num(f.hi20)}</div>
    <div><span>EMA20 / 50</span>${num(f.ema20, 0)} / ${num(f.ema50, 0)}</div>
    <div><span>EMA200</span>${num(f.ema200, 0)}</div>
    <div><span>RSI(14)</span>${f.rsi == null ? "—" : f.rsi.toFixed(1)}</div>
    <div><span>1W / 1M</span><span class="${cls(f.ret1w)}" style="display:inline">${pct(f.ret1w)}</span> / <span class="${cls(f.ret1m)}" style="display:inline">${pct(f.ret1m)}</span></div>
    <div><span>3M / 6M</span><span class="${cls(f.ret3m)}" style="display:inline">${pct(f.ret3m)}</span> / <span class="${cls(f.ret6m)}" style="display:inline">${pct(f.ret6m)}</span></div>
    <div><span>Momentum score</span>${f.mom == null ? "—" : f.mom.toFixed(0)}</div>
    <div><span>Turnover (20D)</span>₹${num(f.turnover_cr, 1)} cr</div>
    <div><span>Volume vs 20D</span>${f.vol_ratio == null ? "—" : f.vol_ratio.toFixed(2) + "×"}</div>
    <div><span>Index</span>${esc(f.bucket)}</div></div>` : "";

  renderStockNews(sym);
  if (resetTf) setTf("1d", false);
  loadChart(sym);
}

function setTf(tf, reload = true) {
  S.tf = tf;
  document.querySelectorAll("#tf button").forEach((b) => b.classList.toggle("on", b.dataset.tf === tf));
  if (reload && S.sym) loadChart(S.sym);
}

// ---------------------------------------------------------------- search
function initSearch() {
  const q = $("#q"), box = $("#qres");
  let sel = 0, hits = [];
  const render = () => {
    box.innerHTML = hits.map((h, i) => `<div class="${i === sel ? "sel" : ""}" data-s="${esc(h.symbol)}"><b>${esc(h.symbol)}</b><span class="muted">${esc(h.name || "")}</span></div>`).join("");
    box.classList.toggle("hidden", !hits.length);
    box.querySelectorAll("div").forEach((d) => (d.onmousedown = () => pick(d.dataset.s)));
  };
  const pick = (s) => { q.value = ""; hits = []; render(); loadSymbol(s.toUpperCase()); showDetail(); };
  q.oninput = () => {
    const t = q.value.trim().toUpperCase();
    sel = 0;
    hits = !t ? [] : S.universe.filter((u) => u.symbol.startsWith(t) || (u.name || "").toUpperCase().includes(t)).slice(0, 12);
    if (t && !hits.some((h) => h.symbol === t)) hits.push({ symbol: t, name: "open chart (outside Nifty 500)" });
    render();
  };
  q.onkeydown = (e) => {
    if (e.key === "ArrowDown") { sel = Math.min(sel + 1, hits.length - 1); render(); e.preventDefault(); }
    if (e.key === "ArrowUp") { sel = Math.max(sel - 1, 0); render(); e.preventDefault(); }
    if (e.key === "Enter" && hits[sel]) pick(hits[sel].symbol);
    if (e.key === "Escape") { hits = []; render(); q.blur(); }
  };
  q.onblur = () => setTimeout(() => box.classList.add("hidden"), 120);
  document.addEventListener("keydown", (e) => { if (e.key === "/" && document.activeElement !== q) { q.focus(); e.preventDefault(); } });
}

// ---------------------------------------------------------------- backtest
const RESEARCH_MAP = { rally: ["breakout_sector", "trail12"], breakout: ["breakout", "trail12"], momentum: ["momentum", "trail12"] };

function researchBlock(k) {
  const R = S.research;
  if (!R || !R.available || !RESEARCH_MAP[k]) return "";
  const [en, ex] = RESEARCH_MAP[k];
  const c = R.configs.find((x) => x.entry === en && x.exit === ex);
  if (!c) return "";
  const fails = Object.entries(R.criteria).filter(([, v]) => !v.pass).map(([n, v]) => `${n} ${esc(v.rule)}`);
  const lf = R.lift[en];
  const o = R.oos;
  return `<div class="row" style="margin-bottom:8px">
      <span class="verdict ${c.sharpe >= 1 ? "holds" : c.sharpe > 0.5 ? "mixed" : "none"}">portfolio test</span>
      <div class="kv"><b class="${cls(c.cagr)}">${pct(c.cagr)}</b><span>CAGR 2016–26</span></div>
      <div class="kv"><b class="down">${pct(c.maxdd)}</b><span>max drawdown</span></div>
      <div class="kv"><b>${c.sharpe.toFixed(2)}</b><span>Sharpe</span></div>
      <div class="kv"><b>${c.trades}</b><span>trades · ${(c.win * 100).toFixed(0)}% win</span></div>
      <div class="kv"><b>${c.avg_days.toFixed(0)}d</b><span>avg hold</span></div>
      <div class="kv"><b>${c.years_beat_nifty}/8</b><span>years beat NIFTY</span></div>
      ${lf ? `<div class="kv"><b>${lf.lift.toFixed(2)}×</b><span>rally hit-rate vs random</span></div>` : ""}
    </div>
    <div class="vnote">Survivorship-free (delisted stocks included), point-in-time top-500, ₹1L in 10 equal slots, full Indian cost card; NIFTY 50 did ${pct(R.benchmarks.nifty_2016.cagr)} (DD ${pct(R.benchmarks.nifty_2016.maxdd)}).
      These are in-sample figures for this one rule. The full walk-forward system (out-of-sample) <b>${R.passed ? "PASSED" : "FAILED"}</b> its pre-registered test${fails.length ? ` (${fails.join("; ")})` : ""}: out-of-sample ${pct(o.cagr)}/yr vs NIFTY ${pct(o.nifty_cagr)}, max DD ${pct(o.maxdd)}. ${k === "rally" ? "Only " + c.trades + " trades in 10 years and the top 5 made ~40% of the profit, so expect long dry spells." : ""}</div>
    <hr style="border:none;border-top:1px solid var(--line);margin:10px 0">`;
}

async function loadBacktest() {
  try { S.research = await api("/api/research"); } catch (e) { S.research = null; }
  try { S.bt = await api("/api/backtest"); } catch (e) { S.bt = null; }
  if (S.setup !== "watch") renderBacktest(S.setup);
}

function renderBacktest(k) {
  const el = $("#bt");
  el.classList.remove("hidden");
  const bt = S.bt;
  if (!bt || !bt.available) {
    el.innerHTML = `<div class="row"><span class="muted">${bt && bt.running ? "Backtest running (about 1–2 min)…" : "No backtest yet for these screens."}</span>
      ${bt && bt.running ? "" : '<button id="btrun">Run 10-year backtest</button>'}</div>`;
    $("#btrun") && ($("#btrun").onclick = runBacktest);
    return;
  }
  const s = bt.setups[k];
  const rb = researchBlock(k);
  if (!s || !s.n) { el.innerHTML = rb || `<span class="muted">No backtest trades for this setup.</span>`; return; }
  const vc = s.verdict === "holds up" ? "holds" : s.verdict === "mixed" ? "mixed" : "none";
  const p2 = (x) => (x == null ? "—" : pct(x, 2));
  el.innerHTML = rb + `
    ${rb ? '<div class="muted" style="font-size:11px;margin-bottom:6px">Older per-trade test (current Nifty 500, survivorship-biased, 2R exits):</div>' : ""}
    <div class="row">
      <span class="verdict ${vc}">${esc(s.verdict)}</span>
      <div class="kv"><b>${s.n.toLocaleString("en-IN")}</b><span>trades ${s.start.slice(0, 4)}–${s.end.slice(0, 4)}</span></div>
      <div class="kv"><b>${(s.win * 100).toFixed(0)}%</b><span>win rate</span></div>
      <div class="kv"><b class="${cls(s.avg_net)}">${p2(s.avg_net)}</b><span>avg / trade after costs</span></div>
      <div class="kv"><b class="${cls(s.avg_excess)}">${p2(s.avg_excess)}</b><span>vs holding universe</span></div>
      <div class="kv"><b>${s.pf == null ? "—" : s.pf.toFixed(2)}</b><span>profit factor</span></div>
      <div class="kv"><b>${s.avg_hold.toFixed(0)}d</b><span>avg hold</span></div>
    </div>
    <div class="vnote">${esc(s.verdict_note)} First half vs universe ${p2(s.first_half.avg_excess)}, second half ${p2(s.second_half.avg_excess)} (from ${s.second_half.from}).</div>
    <details><summary>By year, exits, method</summary>
      <div class="years">${s.by_year.map((y) => `<div class="yr">${y.year}<b class="${cls(y.avg)}">${pct(y.avg, 2)}</b><span class="${cls(y.excess)}">${pct(y.excess, 2)} xs</span><br><span class="muted">${y.n} tr</span></div>`).join("")}</div>
      <div class="bias">Exits: ${Object.entries(s.exits).map(([r, f]) => `${esc(r)} ${(f * 100).toFixed(0)}%`).join(" · ")}. Gross ${p2(s.avg_gross)}, avg ${s.avg_R.toFixed(2)}R, t ${s.t_stat == null ? "—" : s.t_stat.toFixed(1)} (overstated: trades overlap in time).</div>
      <div class="bias">${esc(bt.bias)} Costs: ${(bt.costs.swing * 100).toFixed(2)}% round trip delivery, ${(bt.costs.intraday * 100).toFixed(2)}% intraday. Buy-stops fill only if traded through; a bar touching stop and target counts as the stop. Generated ${esc(bt.generated)}.
      ${k === "gapdown" ? "<br><b>Assumes a fill at the 09:15 opening print.</b> alBot measured ~0.8% worse fills one minute later, which turns this negative." : ""}
      <button id="btrun" style="margin-left:6px">Re-run</button></div>
    </details>`;
  $("#btrun").onclick = runBacktest;
}

async function runBacktest() {
  await api("/api/backtest/run", { method: "POST" });
  S.bt = { available: false, running: true };
  renderBacktest(S.setup);
  const iv = setInterval(async () => {
    const b = await api("/api/backtest");
    if (!b.running) { clearInterval(iv); S.bt = b; renderBacktest(S.setup); if (b.error) toast("Backtest failed: " + b.error); }
  }, 4000);
}

// ---------------------------------------------------------------- watchlist
function renderStar() {
  const on = S.watch.includes(S.sym);
  $("#star").textContent = on ? "★" : "☆";
  $("#star").title = on ? "Remove from watchlist" : "Add to watchlist";
}

function toggleStar() {
  if (!S.sym) return;
  S.watch = S.watch.includes(S.sym) ? S.watch.filter((x) => x !== S.sym) : [...S.watch, S.sym];
  localStorage.setItem("watch", JSON.stringify(S.watch));
  renderStar();
  const tab = document.querySelector('#tabs button[data-k="watch"] .cnt');
  if (tab) tab.textContent = S.watch.length;
  if (S.setup === "watch") loadSetup("watch", true);
}

// ---------------------------------------------------------------- alerts
function toast(text) {
  const t = document.createElement("div");
  t.className = "toast";
  t.textContent = text;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 6000);
}

function pushAlert(text) {
  S.alerts.unshift({ t: new Date().toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }), text });
  S.alerts = S.alerts.slice(0, 60);
  localStorage.setItem("alerts", JSON.stringify(S.alerts));
  S.unread++;
  renderBell();
  toast(text);
  if ("Notification" in window && Notification.permission === "granted") new Notification("alScreen", { body: text });
}

function renderBell() {
  $("#nalerts").textContent = S.unread;
  $("#nalerts").classList.toggle("hidden", !S.unread);
}

function renderAlertPanel() {
  const keys = Object.keys(S.labels);
  const perm = "Notification" in window ? Notification.permission : "unsupported";
  $("#alertpanel").innerHTML = `
    <h5>Alert me on new hits in</h5>
    ${keys.map((k) => `<label><input type="checkbox" data-k="${k}" ${S.alertSetups.includes(k) ? "checked" : ""}> ${esc(S.labels[k])}</label>`).join("")}
    <div class="muted" style="font-size:11px;margin-top:4px">Watchlist stocks always alert when they enter a setup, cross their entry, or hit their stop.</div>
    <div class="btns">
      ${perm === "default" ? '<button id="notif">Enable desktop notifications</button>' : `<span class="muted" style="font-size:11px">Desktop notifications: ${perm}</span>`}
      <button id="clearal">Clear</button>
    </div>
    <h5>Recent</h5>
    ${S.alerts.length ? S.alerts.map((a) => `<div class="al"><span>${esc(a.t)}</span>${esc(a.text)}</div>`).join("") : '<div class="muted">No alerts yet. Checks run each time prices refresh.</div>'}`;
  $("#alertpanel").querySelectorAll("input[type=checkbox]").forEach((cb) => (cb.onchange = () => {
    S.alertSetups = [...$("#alertpanel").querySelectorAll("input:checked")].map((x) => x.dataset.k);
    localStorage.setItem("alertSetups", JSON.stringify(S.alertSetups));
  }));
  $("#notif") && ($("#notif").onclick = async () => { await Notification.requestPermission(); renderAlertPanel(); });
  $("#clearal").onclick = () => { S.alerts = []; localStorage.setItem("alerts", "[]"); renderAlertPanel(); };
}

async function checkAlerts() {
  try {
    const mem = await api("/api/membership");
    if (S.prevMembers) {
      for (const [k, syms] of Object.entries(mem)) {
        const before = new Set(S.prevMembers[k] || []);
        for (const sym of syms) {
          if (before.has(sym)) continue;
          if (S.watch.includes(sym)) pushAlert(`★ ${sym} entered ${S.labels[k] || k}`);
          else if (S.alertSetups.includes(k)) pushAlert(`New ${S.labels[k] || k}: ${sym}`);
        }
      }
    }
    S.prevMembers = mem;

    if (!S.watch.length) return;
    const rows = await api("/api/rows?syms=" + encodeURIComponent(S.watch.join(",")));
    const now = Object.fromEntries(rows.filter((r) => !r.missing).map((r) => [r.symbol, r]));
    if (S.prevWatch) {
      for (const [sym, r] of Object.entries(now)) {
        const prev = S.prevWatch[sym], p = prev && prev.plan;
        if (!prev || !p) continue;
        if (prev.close < p.entry && r.close >= p.entry) pushAlert(`★ ${sym} crossed its entry ${num(p.entry)} (now ${num(r.close)})`);
        if (prev.close > p.stop && r.close <= p.stop) pushAlert(`★ ${sym} hit its stop ${num(p.stop)} (now ${num(r.close)})`);
      }
    }
    S.prevWatch = now;
  } catch (e) { /* next refresh will retry */ }
}

// ------------------------------------------------- tomorrow + news
function marketOpenIST() {
  const t = new Date(Date.now() + (5.5 * 60 + new Date().getTimezoneOffset()) * 60000);
  const d = t.getDay(), m = t.getHours() * 60 + t.getMinutes();
  return d >= 1 && d <= 5 && m >= 555 && m < 940;
}

function nextSessionLabel(sess) {
  if (!sess) return "next open";
  const d = new Date(sess + "T00:00:00");
  do d.setDate(d.getDate() + 1); while (d.getDay() === 0 || d.getDay() === 6);
  return d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" }) + " open";
}

async function loadNext() {
  let j;
  try { j = await api("/api/journal"); } catch (e) { j = null; }
  const el = $("#next");
  if (!j || !j.capital) { el.innerHTML = `<h4>Next open</h4><span class="muted">Forward journal not started.</span>`; return; }
  S.journal = j;
  const sym = (s) => `<a href="#" data-s="${esc(s)}">${esc(s)}</a>`;
  const orders = j.orders.length ? j.orders.map((o) => `<div class="ord ${o.action === "BUY" ? "buy" : "sell"}">
      <b>${o.action}</b> ${sym(o.symbol)} ×${o.qty}<span class="muted"> ref ₹${num(o.ref_close)}${o.initial_stop ? ` · stop ₹${num(o.initial_stop)}` : ""}</span>
      <div class="why">${esc(o.reason)}${fnoTag(o.symbol)}</div></div>`).join("")
    : `<div class="muted">${j.regime_off ? "Standing aside: market breadth is below the rule." : "No orders: no new rally candidates, or all 10 slots are full."}</div>`;
  const band = j.band ? ` · backtest range for ~${j.band.name}: ${pct(j.band.lo)} to ${pct(j.band.hi)} ${j.band.inside ? "(inside)" : "<b class=down>(OUTSIDE: check)</b>"}` : "";
  el.innerHTML = `<div class="ch"><h4>Orders for the ${esc(nextSessionLabel(j.session))}</h4><span>decided after the ${esc(j.session || "—")} close · fills at the opening price</span></div>
    ${orders}
    ${S.global ? gapLine(S.global.gap) : ""}
    <div class="jstat">${j.regime_off ? "<b class=down>Standing aside</b>" : "<b class=up>In the market</b>"} (breadth ${j.breadth == null ? "—" : Math.round(j.breadth * 100) + "%"})
      · ${j.logged} sessions logged, ${j.missed ? `<b class=down>${j.missed} missed</b>` : "none missed"} · ${j.chain_ok ? "log untampered" : "<b class=down>LOG EDITED</b>"}${band}</div>`;
  el.querySelectorAll("a[data-s]").forEach((a) => (a.onclick = (ev) => { ev.preventDefault(); loadSymbol(a.dataset.s, true); showDetail(); }));
  renderJournal(j);
}

function eqChart(h) {
  if (!h || h.length < 2) return `<div class="muted small">Equity chart appears after a few logged sessions.</div>`;
  const W = 320, H = 70, e0 = h[0].equity, n0 = h[0].nifty;
  const a = h.map((x) => x.equity / e0 - 1), b = h.map((x) => x.nifty / n0 - 1);
  const lo = Math.min(...a, ...b, 0), hi = Math.max(...a, ...b, 0), r = hi - lo || 0.01;
  const pts = (v) => v.map((y, i) => `${((i / (v.length - 1)) * W).toFixed(1)},${(H - ((y - lo) / r) * H).toFixed(1)}`).join(" ");
  const z = (H - ((0 - lo) / r) * H).toFixed(1);
  return `<svg class="eq" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><line x1="0" x2="${W}" y1="${z}" y2="${z}" stroke="var(--line)"/>
    <polyline fill="none" stroke="var(--muted)" stroke-width="1.2" stroke-dasharray="3 2" points="${pts(b)}"/>
    <polyline fill="none" stroke="var(--accent)" stroke-width="1.8" points="${pts(a)}"/></svg>
    <div class="small muted"><span style="color:var(--accent)">━</span> paper portfolio ${pct(a[a.length - 1])} &nbsp; <span>┅</span> NIFTY ${pct(b[b.length - 1])} · ${h[0].session} → ${h[h.length - 1].session}</div>`;
}

function peerText(p) {
  const g = p.peer; if (!g) return "—";
  const r = p.live_ret ?? p.ret;
  const where = r < g["10"] ? "<b class=down>worse than 90%</b>" : r < g["25"] ? "<span class=down>bottom quarter</span>"
    : r > g["90"] ? "<b class=up>better than 90%</b>" : r > g["75"] ? "<span class=up>top quarter</span>" : "middle half";
  return `${pct(g["25"])} to ${pct(g["75"])}<div class="small muted">${where}</div>`;
}

function renderJournal(j) {
  const el = $("#journal");
  if (!j || !j.capital) { el.innerHTML = ""; return; }
  const live = j.live_equity != null;
  const eq = live ? j.live_equity : j.equity;
  const sym = (s) => `<a href="#" data-s="${esc(s)}">${esc(s)}</a>`;
  const rows = j.positions.map((p) => {
    const px = p.live_px ?? p.close, r = p.live_ret ?? p.ret, pnl = p.live_pnl ?? p.pnl, ts = p.live_to_stop ?? p.to_stop;
    return `<tr><td class="l">${sym(p.symbol)}<span class="nm">${esc(p.sector || "")}</span></td>
      <td>${p.qty}<span class="nm">${pct(p.weight, 0)} of equity</span></td>
      <td>${num(p.fill)}<span class="nm">${esc(p.entry_date)}</span></td>
      <td>${num(px)}<span class="nm ${cls(p.live_day_chg)}">${p.live_day_chg != null ? pct(p.live_day_chg) + " today" : "close"}</span></td>
      <td class="${cls(r)}">${pct(r)}<span class="nm ${cls(pnl)}">${pnl >= 0 ? "+" : "−"}₹${Math.abs(Math.round(pnl)).toLocaleString("en-IN")}</span></td>
      <td>${p.held}</td>
      <td>${peerText(p)}</td>
      <td class="down">${num(p.stop)}<span class="nm">${pct(ts)} away</span></td>
      <td>${p.hi ? num(p.hi) : "—"}<span class="nm">${p.from_hi != null ? pct(p.from_hi) + " off high" : ""}</span></td></tr>`;
  }).join("");
  const t = j.trade_stats;
  const exp = t ? `<details class="exp"><summary>What a normal trade looks like (backtest, ${t.n} trades)</summary><ul>
      <li><b>${Math.round(t.win_rate * 100)}%</b> of trades win. Average winner <b class=up>${pct(t.avg_win)}</b>, average loser <b class=down>${pct(t.avg_loss)}</b>. Half of all trades end between ${pct(t.ret_pct["25"])} and ${pct(t.ret_pct["75"])}.</li>
      <li>The best <b>10% of trades make ${Math.round(t.top10pct_share_of_profit * 100)}% of the profit</b>. ${Math.round(t.reach["+20%"] * 100)}% of trades reach +20% at some point, ${Math.round(t.reach["+50%"] * 100)}% reach +50% and ${Math.round(t.reach["+100%"] * 100)}% double. Most trades are small; a few big ones carry the system.</li>
      <li>Typical holding period is <b>${t.hold_days_pct["50"]} sessions</b> (${t.hold_days_pct["25"]}–${t.hold_days_pct["75"]}); winners are held ~${t.hold_days_win_median}, losers ~${t.hold_days_loss_median}.</li>
      <li><b>${Math.round((t.exit_reasons.regime || 0) * 100)}% of exits come from the market breadth rule</b>, not the stop. The 12×ATR stop is a disaster brake that rarely triggers. <b>The breadth line (40%) is the exit to watch.</b></li>
      <li>Winners usually dip ${pct(t.winner_dip_pct["50"])} first; 1 in 10 dips ${pct(t.winner_dip_pct["10"])} before working. Small early losses are normal.</li>
      <li>The "backtest range" column shows where the middle half of past trades stood at the same age. It is ${t.source}.</li></ul></details>` : "";
  const closed = (j.closed_trades || []).length ? `<details class="exp"><summary>Closed trades (${j.closed}, ${j.winners} winners, realised ${j.realised >= 0 ? "+" : "−"}₹${Math.abs(Math.round(j.realised)).toLocaleString("en-IN")})</summary>
      <table class="mini"><tr><th class="l">Entry → exit</th><th>Ret</th><th>P/L</th><th class="l">Why</th></tr>${j.closed_trades.slice().reverse().map((c) =>
        `<tr><td class="l">${esc(c.entry_date)} → ${esc(c.exit_date)}</td><td class="${cls(c.ret)}">${pct(c.ret)}</td><td class="${cls(c.pnl)}">${Math.round(c.pnl).toLocaleString("en-IN")}</td><td class="l">${esc(c.why)}</td></tr>`).join("")}</table></details>` : "";
  const br = live && j.live_breadth != null ? j.live_breadth : j.breadth;
  el.innerHTML = `<div class="ch"><h4>Holdings &amp; performance</h4><span>${live ? `live prices ${esc(j.live_at)}; the journal itself books end-of-day` : "end-of-day"}</span></div>
    <div class="kpis">
      <div><span>Equity ${live ? "(live)" : ""}</span><b>${inr(eq)}</b><i class="${cls(eq / j.capital - 1)}">${pct(eq / j.capital - 1, 2)}</i></div>
      <div><span>vs NIFTY since start</span><b class="${cls(j.ret - j.nifty_ret)}">${pct(j.ret - j.nifty_ret, 2)}</b><i>NIFTY ${pct(j.nifty_ret, 2)}</i></div>
      <div><span>Invested / cash</span><b>${pct(j.invested / j.equity, 0)} / ${pct(j.cash / j.equity, 0)}</b><i>${j.slots_used}/10 slots</i></div>
      <div><span>Breadth ${live ? "(live)" : ""}</span><b class="${br != null && br < 0.45 ? "down" : ""}">${br == null ? "—" : Math.round(br * 100) + "%"}</b><i>sells all below 40%</i></div>
      <div><span>Open risk to stops</span><b class="down">${inr(j.positions.reduce((a, p) => a + p.risk_to_stop, 0))}</b><i>if every stop hit</i></div>
      <div><span>Expected (backtest)</span><b>${j.band ? pct(j.band.lo) + " to " + pct(j.band.hi) : "—"}</b><i>${j.band ? "5–95% range, ~" + esc(j.band.name) : ""}</i></div>
    </div>
    ${eqChart(j.history)}
    ${j.positions.length ? `<div class="tw"><table class="mini jt"><tr><th class="l">Stock</th><th>Qty</th><th>Entry</th><th>Now</th><th>P/L</th><th>Days</th><th>Backtest range at this age</th><th>Stop</th><th>High since entry</th></tr>${rows}</table></div>` : `<div class="muted">No open positions.</div>`}
    ${exp}${closed}`;
  el.querySelectorAll("a[data-s]").forEach((a) => (a.onclick = (ev) => { ev.preventDefault(); loadSymbol(a.dataset.s, true); showDetail(); }));
}

function fnoTag(s) {
  const n = S.news; if (!n || !n.in_fno || !(s in n.in_fno)) return "";
  const soon = (n.stocks?.[s] || []).some((h) => h.tags.includes("F&O"));
  return n.in_fno[s] ? ` <span class="tag-s info" title="This stock also has futures & options listed on NSE. That is just a fact about the stock: the order itself is a plain share buy, never an option.">F&O-listed stock · order is shares</span>`
    : soon ? ` <span class="tag-s warnt" title="News says this stock is about to get futures & options. Stocks often move around their F&O debut. The order is still a plain share buy.">joining F&O soon (news)</span>` : "";
}

const ago = (iso) => {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  return m < 60 ? m + "m" : m < 2880 ? Math.round(m / 60) + "h" : Math.round(m / 1440) + "d";
};
const headline = (h) => `<a class="nw" href="${esc(h.url)}" target="_blank" rel="noopener noreferrer">
  <span class="nt">${esc(h.title)}</span><span class="muted">${esc(h.source)} · ${ago(h.time)}${h.tags.map((t) => ` <i class="ntag">${esc(t)}</i>`).join("")}</span></a>`;

function gapLine(g) {
  if (!g) return "";
  if (g.pending || g.spx_move == null) return `<div class="gapline"><b>Expected open</b> · waiting for tonight's US close (about 02:30 IST)</div>`;
  const e = g.expected, sd = g.sd;
  return `<div class="gapline"><b>Expected NIFTY open</b> <span class="${cls(e)}">${pct(e, 2)}</span>
    <span class="muted">(likely ${pct(e - sd, 1)} to ${pct(e + sd, 1)}) · S&P 500 ${pct(g.spx_move, 2)} since the ${esc(g.after_session)} NSE close</span></div>`;
}

function lines3(h) {
  if (!h || h.length < 2) return `<div class="muted small">The comparison chart appears after a few logged sessions.</div>`;
  const W = 320, H = 90, s = [["value", "var(--accent)", "70/30", ""], ["a_equity", "var(--e50)", "system A alone", "4 2"], ["nifty", "var(--muted)", "NIFTY", "2 3"]];
  const ser = s.map(([k]) => h.map((x) => (x[k] && h[0][k] ? x[k] / h[0][k] - 1 : null)));
  const all = ser.flat().filter((x) => x != null).concat([0]);
  const lo = Math.min(...all), hi = Math.max(...all), r = hi - lo || 0.01;
  const Y = (v) => (H - ((v - lo) / r) * H).toFixed(1);
  const pts = (v) => v.map((y, i) => (y == null ? null : `${((i / (v.length - 1)) * W).toFixed(1)},${Y(y)}`)).filter(Boolean).join(" ");
  return `<svg class="eq" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><line x1="0" x2="${W}" y1="${Y(0)}" y2="${Y(0)}" stroke="var(--line)"/>
    ${s.map(([, c, , d], i) => `<polyline fill="none" stroke="${c}" stroke-width="${i ? 1.3 : 2}" ${d ? `stroke-dasharray="${d}"` : ""} points="${pts(ser[i])}"/>`).join("")}</svg>
    <div class="small muted">${s.map(([, c, n], i) => `<span style="color:${c}">━</span> ${n} ${pct(ser[i][ser[i].length - 1])}`).join(" &nbsp; ")}</div>`;
}

async function loadJournalB() {
  let b;
  try { b = await api("/api/journal_b"); } catch (e) { b = null; }
  const el = $("#jb");
  if (!b || !b.capital) { el.innerHTML = `<span class="muted">Forward test B is not set up.</span>`; return; }
  const bd = b.bands?.horizons || {};
  const band = Object.values(bd).map((x) => `<tr><td class="l">${esc(x.name)}</td><td>${pct(x.ret_p05)} to ${pct(x.ret_p95)}</td><td>${pct(x.ret_p50)}</td><td class="down">${pct(x.worst_fall_p05)}</td><td class="down">${pct(x.a_worst_fall_p05)}</td></tr>`).join("");
  const explain = `<details class="exp"><summary>Why 70/30, and what to expect</summary><ul>
      <li>Backtest 2018–26 (amendment 10): system A alone <b>+22.1%/yr, worst fall −20.8%</b>; 70% A + 30% gold <b>+21.4%/yr, worst fall −14.8%</b>, worst 12 months −6.5% vs −11.1%.</li>
      <li>The smaller fall is the dependable part: it held even with gold's return set to 0%. The return figure leaned on gold's unusual +17%/yr run; at a normal ~10%/yr for gold, expect about <b>19%/yr</b>.</li>
      <li>Gold is a crisis diversifier, not a steady earner. In the 2026 Fed hiking cycle (hikes on 17 Sep and 10 Dec) it fell about 15% in rupees. The quarterly rebalance buys it back cheaper after a fall like that.</li>
      <li>The A part is held as units of system A's paper equity, so it follows A's real paper trades exactly. Gold is the real GOLDBEES ETF price (import duty, tracking and expenses included).</li></ul></details>
    ${band ? `<details class="exp"><summary>Backtest ranges (5–95%)</summary><table class="mini"><tr><th class="l">Horizon</th><th>Return range</th><th>Typical</th><th>Bad fall (5%)</th><th>A alone, bad fall</th></tr>${band}</table></details>` : ""}`;
  if (!b.started || !b.logged) {
    el.innerHTML = `<div class="ch"><h4>Starting soon</h4><span>registered after the ${esc(b.registered_after)} session</span></div>
      <div class="muted">At the close of system A's next logged session, ₹${Math.round(b.capital * 0.7).toLocaleString("en-IN")} is put on system A's paper trades. At the next open, ₹${Math.round(b.capital * 0.3).toLocaleString("en-IN")} buys GOLDBEES. After that it rebalances to 70/30 at the start of every quarter.</div>${explain}`;
    return;
  }
  const gw = b.gold_weight || 0;
  el.innerHTML = `<div class="ch"><h4>Live paper results</h4><span>since ${esc(b.started)} · ${b.logged} sessions · ${b.chain_ok ? "log untampered" : "<b class=down>LOG EDITED</b>"}</span></div>
    <div class="kpis">
      <div><span>70/30 value</span><b>${inr(b.value)}</b><i class="${cls(b.ret)}">${pct(b.ret, 2)}</i></div>
      <div><span>vs system A alone</span><b class="${cls(b.ret - b.a_ret)}">${pct(b.ret - b.a_ret, 2)}</b><i>A ${pct(b.a_ret, 2)}</i></div>
      <div><span>vs NIFTY</span><b class="${cls(b.ret - (b.nifty_ret || 0))}">${pct(b.ret - (b.nifty_ret || 0), 2)}</b><i>NIFTY ${pct(b.nifty_ret, 2)}</i></div>
      <div><span>Worst fall so far</span><b class="down">${pct(b.maxdd, 1)}</b><i>A alone ${pct(b.a_maxdd, 1)}</i></div>
      <div><span>Gold share now</span><b>${Math.round(gw * 100)}%</b><i>target 30% · GOLDBEES ₹${num(b.goldbees)}</i></div>
      <div><span>Next rebalance</span><b style="font-size:14px">${esc(b.next_rebalance || "—")}</b><i>${b.rebalances} done${b.pending ? " · <b class=up>pending: " + esc(b.pending.reason) + "</b>" : ""}</i></div>
    </div>
    <div class="alloc"><i style="width:${Math.round((1 - gw) * 100)}%"></i><i class="g" style="width:${Math.round(gw * 100)}%"></i></div>
    <div class="small muted">System A ${inr(b.a_value)} · gold ${inr(b.gold_value)}${b.cash > 1 ? " · cash " + inr(b.cash) : ""}</div>
    ${lines3(b.history)}
    ${(b.actions || []).length ? `<details class="exp"><summary>Actions log</summary><ul>${b.actions.slice().reverse().map((a) => `<li>${esc(a.session)}: ${esc(a.action)}${a.goldbees_px ? ` @ ₹${num(a.goldbees_px)}` : ""}${a.gold_moved != null ? `, gold ${a.gold_moved >= 0 ? "+" : "−"}₹${Math.abs(Math.round(a.gold_moved)).toLocaleString("en-IN")}` : ""}${a.amount ? `, ₹${Math.round(a.amount).toLocaleString("en-IN")}` : ""}</li>`).join("")}</ul></details>` : ""}
    ${explain}`;
}

async function loadGlobal() {
  try { S.global = await api("/api/global"); } catch (e) { S.global = null; }
  const g = S.global, el = $("#global");
  if (!g || !g.cues) { el.innerHTML = ""; return; }
  el.innerHTML = `<div class="ch"><h4>Global cues</h4><span>overnight moves · updated ${esc(g.built)}</span></div>
    ${gapLine(g.gap)}
    <div class="gcues">${g.cues.map((c) => {
      const v = c.level ? (c.chg >= 0 ? "+" : "") + c.chg.toFixed(2) + " pts" : pct(c.chg, 2);
      const col = c.ticker === "^VIX" || c.ticker === "INR=X" || c.ticker === "DX-Y.NYB" ? (c.chg > 0 ? "down" : "up") : cls(c.chg);
      return `<div class="gc" title="${esc(c.note)}"><span>${esc(c.name)}</span><b>${num(c.last, c.last > 1000 ? 0 : 2)}</b>
        <i class="${c.level ? "" : col}">${v}</i>${spark(c.spark, 64, 18)}<small>${esc(c.date.slice(5))}</small></div>`;
    }).join("")}</div>
    <details class="exp"><summary>What these can and can't tell you (tested 2016–2026)</summary><ul>
      <li>Overnight, the <b>S&P 500 explains about a quarter of NIFTY's opening gap</b>: NIFTY typically opens about 0.28 × the S&P's move. Nasdaq and VIX say the same thing; crude, gold, copper, the dollar and the rupee add almost nothing.</li>
      <li><b>After 09:15 the information is used up.</b> No model (S&P alone, ridge regression on all of them, or gradient-boosted trees) predicted the move from open to close, or over the next 5 or 20 sessions. Intraday NIFTY-futures trading on these signals lost money after costs.</li>
      <li>Adding "stand aside when the S&P is below its 200-day average" to system A made it worse (Sharpe 1.10 → 1.03, worst drop −25% → −29%). Indian breadth already catches the danger, and earlier.</li>
      <li>Coloured as good or bad <i>for Indian stocks</i>: VIX, the dollar and USD/INR rising are shown red.</li></ul></details>`;
  if (S.journal) loadNext();
}

async function loadNews() {
  try { S.news = await api("/api/news"); } catch (e) { S.news = null; }
  const n = S.news;
  $("#mnews").innerHTML = n && n.market && n.market.length ? n.market.map(headline).join("") : `<span class="muted">No news fetched yet.</span>`;
  if (S.journal) loadNext();
  if (S.sym) renderStockNews(S.sym);
}

function renderStockNews(sym) {
  const n = S.news, list = n?.stocks?.[sym];
  const fno = n?.in_fno && sym in n.in_fno ? (n.in_fno[sym] ? " · F&O-listed (options exist; the system only buys shares)" : " · no F&O") : "";
  $("#snews").innerHTML = `<h4>News · ${esc(sym)}<span class="muted">${fno}</span></h4>` +
    (list === undefined ? `<span class="muted">Fetched only for today's candidates, orders and holdings.</span>`
      : list.length ? list.map(headline).join("") : `<span class="muted">No headlines in the last 10 days.</span>`);
}

const PHONE = () => window.matchMedia("(max-width: 760px)").matches;
function showDetail() {
  if (!PHONE()) return;
  $("#detail").scrollTop = 0;
  if (!document.body.classList.contains("detail-open")) {
    document.body.classList.add("detail-open");
    history.pushState({ detail: 1 }, "");   // the phone's back button closes the sheet
  }
}
function hideDetail(fromPop = false) {
  if (!document.body.classList.contains("detail-open")) return;
  document.body.classList.remove("detail-open");
  if (!fromPop && history.state && history.state.detail) history.back();
}
window.addEventListener("popstate", () => hideDetail(true));

function setView(v) {
  if (!["portfolio", "balanced", "screener", "market"].includes(v)) v = "portfolio";
  S.view = v;
  localStorage.setItem("view", v);
  document.querySelectorAll(".view").forEach((x) => x.classList.toggle("on", x.dataset.view === v));
  document.querySelectorAll("#views button").forEach((b) => b.classList.toggle("on", b.dataset.v === v));
  hideDetail();
  window.scrollTo({ top: 0 });
}

// ---------------------------------------------------------------- boot
if (STATIC) {
  document.body.classList.add("static");
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
}
setView(localStorage.getItem("view") || "portfolio");
document.querySelectorAll("#views button").forEach((b) => (b.onclick = () => setView(b.dataset.v)));
$("#closedetail").onclick = () => hideDetail();
initCharts();
initSearch();
loadBacktest();
renderBell();
$("#star").onclick = toggleStar;
$("#bell").onclick = (e) => {
  e.stopPropagation();
  const p = $("#alertpanel");
  const opening = p.classList.contains("hidden");
  p.classList.toggle("hidden");
  if (opening) { S.unread = 0; renderBell(); renderAlertPanel(); }
};
$("#alertpanel").onclick = (e) => e.stopPropagation();
document.addEventListener("click", () => $("#alertpanel").classList.add("hidden"));
document.querySelectorAll("#tf button").forEach((b) => (b.onclick = () => setTf(b.dataset.tf)));
$("#refresh").onclick = async () => { $("#refresh").classList.add("spin"); await api("/api/refresh", { method: "POST" }); setTimeout(() => $("#refresh").classList.remove("spin"), 1500); };
pollStatus();
setInterval(pollStatus, STATIC ? 60000 : 5000);
// intraday charts move even when the screen refresh hasn't landed yet
setInterval(() => { if (S.sym && S.tf !== "1d" && S.tf !== "1wk" && $("#mkt").classList.contains("open")) loadChart(S.sym); }, 60000);
if (!STATIC) setInterval(async () => { try { await loadOverview(); } catch (e) {} }, 30000);
