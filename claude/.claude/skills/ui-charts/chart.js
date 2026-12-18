/* DataChart: histogram, scatter and violin charts of a set of rows, with field menus, box selection,
   hover hooks for previews, and copy-as-image. No dependencies; injects its own CSS.
   As a <script>: global DataChart. With require(): the logic only (no DOM needed). */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.DataChart = api;
})(typeof self !== "undefined" ? self : this, function () {
"use strict";

/* =================================== logic =================================== */
const quantile = (s, p) => {
  if (!s.length) return null;
  const i = (s.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i);
  return s[lo] + (s[hi] - s[lo]) * (i - lo);
};
const asc = (a, b) => a - b;
function niceStep(span, n) {
  const raw = (span || 1) / n, mag = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 2.5, 5, 10].map(x => x * mag).find(x => x >= raw);
}
const decOf = step => (String(+step.toPrecision(6)).split(".")[1] || "").length;
const tickFmt = step => v => String(+(+v).toFixed(decOf(step)));
/* the range the axes cover: values more than 3 IQR past the quartiles fall outside it */
function span(sorted) {
  const q1 = quantile(sorted, 0.25), q3 = quantile(sorted, 0.75), iqr = q3 - q1;
  let lo = sorted[0], hi = sorted[sorted.length - 1];
  if (iqr > 0) {
    lo = Math.max(lo, sorted.find(v => v >= q1 - 3 * iqr));
    hi = Math.min(hi, [...sorted].reverse().find(v => v <= q3 + 3 * iqr));
  }
  if (lo === hi) { lo -= 1; hi += 1; }
  return { lo, hi };
}
/* a nice axis over the values; with groups (arrays of values), it covers each group's own spread */
function axis(vals, n, groups) {
  const sp = groups && groups.length
    ? groups.map(g => span(g.slice().sort(asc))).reduce((a, b) => ({ lo: Math.min(a.lo, b.lo), hi: Math.max(a.hi, b.hi) }))
    : span(vals.slice().sort(asc));
  const step = niceStep(sp.hi - sp.lo, n);
  const a = Math.floor(sp.lo / step) * step, b = Math.ceil(sp.hi / step) * step, ticks = [];
  for (let t = a; t <= b + step * 1e-9; t += step) ticks.push(+t.toFixed(10));
  return { lo: a, hi: b === a ? a + step : b, ticks, fmt: tickFmt(step) };
}
const rangeText = (lo, hi, f) => lo === -Infinity ? `< ${f(hi)}` : hi === Infinity ? `≥ ${f(lo)}` : `${f(lo)} to ${f(hi)}`;
/* histogram bins about `target` wide in count; far outliers collect in an overflow bin at each end */
function histBins(sorted, target) {
  const { lo, hi } = span(sorted);
  const step = niceStep(hi - lo, target), f = tickFmt(step);
  const start = Math.floor(lo / step) * step, end = Math.floor(hi / step) * step + step, nb = Math.round((end - start) / step);
  const under = sorted.filter(v => v < start).length, over = sorted.filter(v => v >= end).length, bins = [];
  if (under) bins.push({ lo: -Infinity, hi: start, n: under, over: true });
  for (let i = 0; i < nb; i++) bins.push({ lo: +(start + i * step).toFixed(10), hi: +(start + (i + 1) * step).toFixed(10), n: 0 });
  for (const v of sorted) if (v >= start && v < end) bins[(under ? 1 : 0) + Math.min(Math.floor((v - start) / step), nb - 1)].n++;
  if (over) bins.push({ lo: end, hi: Infinity, n: over, over: true });
  for (const b of bins) b.text = rangeText(b.lo, b.hi, f);
  return { bins, start, end, step, under, over, fmt: f };
}
/* a fixed pseudo-random offset in −1..1 per row index and purpose, so jitter doesn't move between redraws */
function jit(i, salt) {
  let h = Math.imul(i + 1, 2654435761) ^ Math.imul(salt + 7, 40503);
  h ^= h >>> 15; h = Math.imul(h, 2246822519); h ^= h >>> 13;
  return ((h >>> 0) % 10000) / 5000 - 1;
}
/* Gaussian kernel density with Silverman's bandwidth; `fallback` is used when the values don't spread */
function kde(sorted, fallback) {
  const n = sorted.length;
  if (!n) return { dens: () => 0, prof: [] };
  const m = sorted.reduce((a, v) => a + v, 0) / n;
  const sd = n > 1 ? Math.sqrt(sorted.reduce((a, v) => a + (v - m) ** 2, 0) / (n - 1)) : 0;
  const iq = (quantile(sorted, 0.75) - quantile(sorted, 0.25)) / 1.34;
  const h = 0.9 * (Math.min(sd, iq || sd) || fallback || 1) * Math.pow(n, -0.2);
  const dens = y => sorted.reduce((a, v) => a + Math.exp(-0.5 * ((y - v) / h) ** 2), 0) / (n * h * Math.sqrt(2 * Math.PI));
  const lo = sorted[0], hi = sorted[n - 1], prof = [];
  if (hi > lo) for (let j = 0; j <= 60; j++) { const y = lo + (hi - lo) * j / 60; prof.push([y, dens(y)]); }
  return { dens, prof, h };
}
const getter = f => f.get || (r => r[f.key]);
/* each field's distinct values, ordered: by `order[key]` when given, else numerically or naturally */
function categories(rows, fields, order = {}) {
  const out = {};
  for (const f of fields) {
    const g = getter(f), s = new Set();
    for (const r of rows) { const v = g(r); if (v != null && v !== "") s.add(v); }
    const ks = [...s], o = order[f.key];
    out[f.key] = o ? ks.sort((a, b) => (o.indexOf(a) + 1 || 1e9) - (o.indexOf(b) + 1 || 1e9))
      : ks.sort((a, b) => typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b), undefined, { numeric: true }));
  }
  return out;
}
const PALETTE = 5, MAX_GROUPS = 8;
/* the fields each menu offers: numbers with more than one value; groups and colours with a few values */
function menus(fields, cats, first = []) {
  const n = k => cats[k].length, rank = f => first.includes(f.key) ? first.indexOf(f.key) : 1000 + fields.indexOf(f);
  const num = fields.filter(f => f.type === "num" && n(f.key) > 1).sort((a, b) => rank(a) - rank(b));
  const cat = fields.filter(f => n(f.key) > 1 && n(f.key) <= MAX_GROUPS);
  return { hist: num, x: num, y: num, group: cat, color: [{ key: "", label: "None" }, ...cat.filter(f => n(f.key) <= PALETTE)] };
}

/* =================================== the DOM part =================================== */
const ICON_COPY = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/></svg>`;
const ICON_DONE = ICON_COPY.replace("</svg>", `<path d="m9 14 2 2 4-4"/></svg>`);
const LIGHT = `--ch-surface:#fff; --ch-ink:#16202a; --ch-ink-2:#566570; --ch-line:#dde3e7; --ch-mark:#2370cd; --ch-over:#b9c1c7;
  --ch-accent:#d6127e; --ch-c1:#257de0; --ch-c2:#f47230; --ch-c3:#00b894; --ch-c4:#f2a600; --ch-c5:#ee7fac;`;
const DARK = `--ch-surface:#141c22; --ch-ink:#e7eef2; --ch-ink-2:#93a4b0; --ch-line:#26333b; --ch-mark:#338ced; --ch-over:#4f6670;
  --ch-accent:#ff5aa8; --ch-c1:#338ced; --ch-c2:#e76624; --ch-c3:#00a888; --ch-c4:#d28e05; --ch-c5:#e24d8b;`;
const CSS = `
:where(:root){${LIGHT} --ch-sans:system-ui,-apple-system,"Segoe UI",sans-serif}
@media (prefers-color-scheme:dark){:where(:root:not([data-theme="light"])){${DARK}}}
:where(:root[data-theme="dark"]){${DARK}}
.ch{font-family:var(--ch-sans); color:var(--ch-ink)}
.ch *{box-sizing:border-box}
.ch [hidden]{display:none!important}
.ch-head{display:flex; flex-wrap:wrap; gap:10px 16px; align-items:center; margin-bottom:12px}
.ch-title{margin:0; font-size:20px; font-weight:700; line-height:1.2}
.ch-ctl{display:flex; gap:8px; align-items:center}
.ch-ctl label{color:var(--ch-ink-2); font-size:14px}
:where(.ch-ctl select){font:inherit; font-size:15px; color:var(--ch-ink); background:var(--ch-surface); border:1px solid var(--ch-line);
  border-radius:6px; padding:5px 8px; min-height:36px}
.ch-extra{display:contents}
.ch-copy{margin-left:auto; display:inline-flex; align-items:center; justify-content:center; width:36px; height:36px; padding:0;
  border:1px solid transparent; border-radius:6px; background:none; color:var(--ch-ink-2); cursor:pointer}
.ch-copy:hover{border-color:var(--ch-line); color:var(--ch-ink)}
.ch-copy.done{color:var(--ch-c3)}
.ch-box{position:relative; background:var(--ch-surface); border:1px solid var(--ch-line); border-radius:8px; padding:8px 6px 4px}
.ch-svg{display:block; width:100%; height:320px; touch-action:none}
.ch-svg text{font:13px var(--ch-sans); fill:var(--ch-ink-2); font-variant-numeric:tabular-nums}
.ch-svg .ch-bin{cursor:pointer}
.ch-legend{display:flex; flex-wrap:wrap; gap:4px 16px; font-size:14px; padding:2px 8px 0}
.ch-legend:empty{display:none}
.ch-legend i{display:inline-block; width:10px; height:10px; border-radius:50%; margin-right:6px}
.ch-tip{position:absolute; z-index:5; pointer-events:none; background:var(--ch-surface); color:var(--ch-ink); border:1px solid var(--ch-line);
  border-radius:6px; padding:6px 9px; font-size:13px; box-shadow:0 4px 14px rgba(0,0,0,.18); font-variant-numeric:tabular-nums; white-space:nowrap}
.ch-note{color:var(--ch-ink-2); font-size:14px; margin:8px 0 0}
.ch-note:empty{display:none}
`;
let SETUP = false, UID = 0;
function setup() {
  if (SETUP) return;
  SETUP = true;
  const st = document.createElement("style");
  st.textContent = CSS;
  document.head.prepend(st);    // first, so the page's own rules win
}
const esc = v => String(v).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const CHARTS = { hist: "Histogram", scatter: "Scatter", violin: "Violin" };
const CTLS = [["hist", "of", "hist"], ["x", "X", "scatter"], ["group", "By", "violin"], ["y", "Y", "scatter violin"], ["color", "Colour", "scatter"]];

function create(el, opts) {
  setup();
  const fields = opts.fields, F = Object.fromEntries(fields.map(f => [f.key, f]));
  const val = (r, k) => F[k] ? getter(F[k])(r) : r[k];
  const label = k => F[k] ? F[k].label : k, short = k => F[k] ? F[k].short || F[k].label : k;
  const fmt = k => v => v == null ? "–" : String(+(+v).toFixed(F[k] && F[k].dp != null ? F[k].dp : 2));
  const noun = opts.noun || "rows", one = opts.nounOne || noun.replace(/s$/, "");
  const count = n => `${n} ${n === 1 ? one : noun}`;
  const catLabel = (k, v) => opts.catLabel ? opts.catLabel(k, v) : String(v);
  const T = { rows: opts.rows || [], data: opts.data || opts.rows || [], sel: null, cats: {}, idx: new Map() };
  const S = Object.assign({ chart: "hist", hist: "", x: "", y: "", group: "", color: "" }, opts.defaults || {});
  if (opts.id) try { Object.assign(S, JSON.parse(localStorage.getItem(opts.id) || "{}")); } catch (e) {}
  const save = () => { if (opts.id) try { localStorage.setItem(opts.id, JSON.stringify(S)); } catch (e) {} };

  const u = "ch" + ++UID;
  el.classList.add("ch");
  el.innerHTML = `<div class="ch-head"><h3 class="ch-title"></h3>`
    + `<span class="ch-ctl"><label for="${u}-chart">Chart</label><select id="${u}-chart" data-k="chart">`
    + Object.entries(CHARTS).map(([k, v]) => `<option value="${k}">${v}</option>`).join("") + `</select></span>`
    + CTLS.map(([k, l, f]) => `<span class="ch-ctl" data-for="${f}"><label for="${u}-${k}">${l}</label><select id="${u}-${k}" data-k="${k}"></select></span>`).join("")
    + `<div class="ch-extra"></div><button type="button" class="ch-copy" title="Copy chart as image" aria-label="Copy chart as image">${ICON_COPY}</button></div>`
    + `<div class="ch-box"><div class="ch-legend"></div><svg class="ch-svg" role="img"></svg><div class="ch-tip" hidden></div></div><p class="ch-note"></p>`;
  const $ = s => el.querySelector(s), svg = $(".ch-svg"), tip = $(".ch-tip"), box = $(".ch-box");
  const sel = k => $(`select[data-k="${k}"]`);

  function buildMenus() {
    T.cats = categories(T.data, fields, opts.order);
    T.idx = new Map(T.data.map((r, i) => [r, i]));
    const M = menus(fields, T.cats, opts.first);
    for (const [k, list] of Object.entries(M)) {
      sel(k).innerHTML = list.map(f => `<option value="${esc(f.key)}">${esc(f.label)}</option>`).join("");
      if (!list.some(f => f.key === S[k])) S[k] = list.length ? (k === "y" && list[1] ? list[1].key : list[0].key) : "";
      sel(k).value = S[k];
    }
    if (!CHARTS[S.chart]) S.chart = "hist";
    sel("chart").value = S.chart;
    showCtls();
  }
  const showCtls = () => { for (const c of el.querySelectorAll(".ch-ctl[data-for]")) c.hidden = !c.dataset.for.split(" ").includes(S.chart); };
  el.querySelector(".ch-head").addEventListener("change", e => {
    const k = e.target.dataset && e.target.dataset.k;
    if (!k) return;
    S[k] = e.target.value; save(); showCtls();
    if (T.sel) setSel(null); else draw();
  });
  function setSel(s) {
    T.sel = s;
    if (opts.onSelect) opts.onSelect(s); else draw();   // the page redraws through setRows
  }
  const color = (k, v) => `var(--ch-c${T.cats[k].indexOf(v) + 1})`;
  const ix = r => T.idx.has(r) ? T.idx.get(r) : 0;

  function draw() {
    tip.hidden = true;
    svg._pts = svg._bins = svg._groups = svg._sc = null;
    const H = S.chart === "hist" ? (opts.height || 320) : (opts.height2d || 420);
    if (svg.style.height !== H + "px") svg.style.height = H + "px";
    const W = svg.clientWidth || 600;
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    $(".ch-legend").innerHTML = ""; $(".ch-note").textContent = "";
    if (S.chart === "scatter") scatter(W, H); else if (S.chart === "violin") violin(W, H); else hist(W, H);
  }
  const empty = (W, H) => { svg.innerHTML = `<text x="${W / 2}" y="${H / 2}" text-anchor="middle">No ${esc(noun)} match these filters</text>`; };
  const outNote = n => { $(".ch-note").textContent = n ? `${count(n)} beyond the axes, drawn hollow at the edge.` : ""; };
  const title = (t, aria) => { $(".ch-title").textContent = t; svg.setAttribute("aria-label", aria); };

  function hist(W, H) {
    const K = S.hist, m = { t: 14, r: 12, b: 38, l: 44 };
    const vals = T.rows.map(r => val(r, K)).filter(v => v != null).sort(asc);
    title(`Distribution of ${count(vals.length)}`, `Histogram of ${label(K).toLowerCase()} for ${count(vals.length)}`);
    if (!vals.length) return empty(W, H);
    const hb = histBins(vals, Math.max(8, Math.min(30, Math.round(W / 34)))), { bins, start, end, step, under, over, fmt: f } = hb;
    const maxN = Math.max(...bins.map(b => b.n)), iw = W - m.l - m.r, ih = H - m.t - m.b, bw = iw / bins.length;
    const y = n => m.t + ih - (n / maxN) * ih, yStep = niceStep(maxN, 5), yt = [];
    for (let t = 0; t <= maxN + 1e-9; t += yStep) yt.push(t);
    let s = yt.map(t => `<line x1="${m.l}" x2="${W - m.r}" y1="${y(t)}" y2="${y(t)}" stroke="var(--ch-line)"/>`
      + `<text x="${m.l - 8}" y="${y(t) + 4}" text-anchor="end">${t}</text>`).join("");
    bins.forEach((b, i) => {
      const x0 = m.l + i * bw + 1, w = Math.max(1, bw - 2), top = y(b.n), h = m.t + ih - top;
      const on = T.sel && T.sel.kind === "bin" && T.sel.key === K && T.sel.lo === b.lo && T.sel.hi === b.hi;
      const fill = on ? "var(--ch-accent)" : b.over ? "var(--ch-over)" : "var(--ch-mark)", rr = Math.min(4, w / 2, h);
      if (b.n) s += `<path d="M${x0},${m.t + ih}V${top + rr}Q${x0},${top} ${x0 + rr},${top}H${x0 + w - rr}Q${x0 + w},${top} ${x0 + w},${top + rr}V${m.t + ih}Z" fill="${fill}"/>`;
      s += `<rect class="ch-bin" data-i="${i}" x="${m.l + i * bw}" y="${m.t}" width="${bw}" height="${ih}" fill="transparent"/>`;
    });
    const every = Math.max(1, Math.ceil(46 / bw));
    bins.forEach((b, i) => {
      if (b.over) { s += `<text x="${m.l + (i + 0.5) * bw}" y="${H - m.b + 18}" text-anchor="middle">${b.lo === -Infinity ? "<" : "≥"}</text>`; return; }
      if ((i - (under ? 1 : 0)) % every === 0) s += `<text x="${m.l + i * bw}" y="${H - m.b + 18}" text-anchor="middle">${f(b.lo)}</text>`;
    });
    if (start < 0 && end > 0) {
      const zx = m.l + ((under ? 1 : 0) + (0 - start) / step) * bw;
      s += `<line x1="${zx}" x2="${zx}" y1="${m.t}" y2="${m.t + ih}" stroke="var(--ch-ink)" stroke-dasharray="3 3"/>`;
    }
    s += `<line x1="${m.l}" x2="${W - m.r}" y1="${m.t + ih}" y2="${m.t + ih}" stroke="var(--ch-ink-2)"/>`
      + `<text x="${m.l + iw / 2}" y="${H - 4}" text-anchor="middle">${esc(label(K))}</text>`;
    svg.innerHTML = s;
    svg._bins = bins; svg._n = vals.length;
    const parts = [];
    if (under) parts.push(`${under} below ${f(start)}`);
    if (over) parts.push(`${over} at or above ${f(end)}`);
    if (parts.length) $(".ch-note").textContent = `Grey bars collect far outliers (more than 3 IQR past the quartiles): ${parts.join(" and ")}. Largest: ${fmt(K)(vals[vals.length - 1])}.`;
  }

  /* the y axis, its grid and title, shared by scatter and violin */
  function frame(W, H, m, ya, yLabel) {
    let s = ya.ticks.map(t => `<line x1="${m.l}" x2="${W - m.r}" y1="${ya.y(t)}" y2="${ya.y(t)}" stroke="var(--ch-line)"/>`
      + `<text x="${m.l - 8}" y="${ya.y(t) + 4}" text-anchor="end">${ya.fmt(t)}</text>`).join("");
    if (ya.lo < 0 && ya.hi > 0) s += `<line x1="${m.l}" x2="${W - m.r}" y1="${ya.y(0)}" y2="${ya.y(0)}" stroke="var(--ch-ink)" stroke-dasharray="3 3"/>`;
    s += `<text transform="translate(14 ${m.t + (H - m.t - m.b) / 2}) rotate(-90)" text-anchor="middle">${esc(yLabel)}</text>`
      + `<line x1="${m.l}" x2="${W - m.r}" y1="${H - m.b}" y2="${H - m.b}" stroke="var(--ch-ink-2)"/>`;
    return s;
  }
  const yScale = (a, top, bottom, pad) => Object.assign(a, { y: v => bottom - pad - (Math.min(Math.max(v, a.lo), a.hi) - a.lo) / (a.hi - a.lo) * (bottom - top - 2 * pad) });
  const dot = (p, r, col) => p.out
    ? `<circle cx="${p.x}" cy="${p.y}" r="${r}" fill="var(--ch-surface)" stroke="${col}" stroke-width="2"${p.dim ? ' opacity=".2"' : ""}/>`
    : `<circle cx="${p.x}" cy="${p.y}" r="${r}" fill="${col}" stroke="var(--ch-surface)" stroke-width="1"${p.dim ? ' opacity=".2"' : ""}/>`;
  const HOVER = `<circle class="ch-hov" r="8" fill="none" stroke="var(--ch-ink)" stroke-width="2" visibility="hidden"/>`;

  function scatter(W, H) {
    const X = S.x, Y = S.y, C = S.color, m = { t: 14, r: 16, b: 44, l: 62 }, pad = 8;
    const pts = T.rows.filter(r => val(r, X) != null && val(r, Y) != null);
    title(count(pts.length), `Scatter plot of ${label(Y).toLowerCase()} against ${label(X).toLowerCase()} for ${count(pts.length)}`);
    if (!pts.length) return empty(W, H);
    const iw = W - m.l - m.r, ih = H - m.t - m.b;
    const xa = axis(pts.map(r => val(r, X)), Math.max(4, Math.round(iw / 90)));
    const ya = yScale(axis(pts.map(r => val(r, Y)), 6), m.t, m.t + ih, pad);
    const sx = v => m.l + pad + (Math.min(Math.max(v, xa.lo), xa.hi) - xa.lo) / (xa.hi - xa.lo) * (iw - 2 * pad);
    let s = frame(W, H, m, ya, label(Y));
    s += xa.ticks.map(t => `<line x1="${sx(t)}" x2="${sx(t)}" y1="${m.t}" y2="${m.t + ih}" stroke="var(--ch-line)"/>`
      + `<text x="${sx(t)}" y="${H - m.b + 18}" text-anchor="middle">${xa.fmt(t)}</text>`).join("");
    if (xa.lo < 0 && xa.hi > 0) s += `<line x1="${sx(0)}" x2="${sx(0)}" y1="${m.t}" y2="${m.t + ih}" stroke="var(--ch-ink)" stroke-dasharray="3 3"/>`;
    s += `<text x="${m.l + iw / 2}" y="${H - 4}" text-anchor="middle">${esc(label(X))}</text>`;
    // a field with only a few values gets a little jitter, so its points don't stack
    const spread = (k, len) => T.cats[k] && T.cats[k].length <= 12 ? Math.min(9, len / (T.cats[k].length * 8)) : 0;
    const jx = spread(X, iw), jy = spread(Y, ih);
    let outs = 0;
    const P = pts.map(r => {
      const vx = val(r, X), vy = val(r, Y), out = vx < xa.lo || vx > xa.hi || vy < ya.lo || vy > ya.hi;
      if (out) outs++;
      return { r, x: sx(vx) + jx * jit(ix(r), 1), y: ya.y(vy) + jy * jit(ix(r), 2), out, dim: !!T.sel && !T.sel.test(r) };
    }).sort((a, b) => b.dim - a.dim);
    s += P.map(p => dot(p, 4.5, C ? color(C, val(p.r, C)) : "var(--ch-mark)")).join("");
    if (T.sel && T.sel.kind === "box" && T.sel.X === X && T.sel.Y === Y) {
      const b = T.sel, x0 = b.x0 === -Infinity ? m.l : sx(b.x0), x1 = b.x1 === Infinity ? W - m.r : sx(b.x1);
      const y0 = b.y1 === Infinity ? m.t : ya.y(b.y1), y1 = b.y0 === -Infinity ? m.t + ih : ya.y(b.y0);
      s += `<rect x="${x0}" y="${y0}" width="${x1 - x0}" height="${y1 - y0}" fill="var(--ch-accent)" fill-opacity=".06" stroke="var(--ch-accent)" stroke-dasharray="4 3"/>`;
    }
    s += `<rect class="ch-brush" fill="var(--ch-accent)" fill-opacity=".08" stroke="var(--ch-accent)" stroke-dasharray="4 3" visibility="hidden"/>` + HOVER;
    svg.innerHTML = s;
    svg._pts = P;
    svg._sc = { m, W, H, ix: px => xa.lo + (px - m.l - pad) / (iw - 2 * pad) * (xa.hi - xa.lo), iy: py => ya.lo + (m.t + ih - pad - py) / (ih - 2 * pad) * (ya.hi - ya.lo) };
    if (C) $(".ch-legend").innerHTML = T.cats[C].map(v => `<span><i style="background:${color(C, v)}"></i>${esc(catLabel(C, v))}</span>`).join("");
    outNote(outs);
  }

  function violin(W, H) {
    const G = S.group, Y = S.y, m = { t: 14, r: 16, b: 50, l: 62 }, pad = 8;
    const pts = T.rows.filter(r => val(r, Y) != null && val(r, G) != null && val(r, G) !== "");
    title(`${count(pts.length)} by ${short(G).toLowerCase()}`, `Violin plot of ${label(Y).toLowerCase()} by ${label(G).toLowerCase()} for ${count(pts.length)}`);
    if (!pts.length) return empty(W, H);
    const iw = W - m.l - m.r, ih = H - m.t - m.b;
    const keys = T.cats[G].filter(k => pts.some(r => val(r, G) === k));
    const byKey = keys.map(k => pts.filter(r => val(r, G) === k));
    // the range covers each group's own spread, so no group's shape is cut off
    const ya = yScale(axis(null, 6, byKey.map(rs => rs.map(r => val(r, Y)))), m.t, m.t + ih, pad);
    const bw = iw / keys.length, half = Math.min(bw * 0.42, 110);
    const groups = keys.map((k, i) => {
      const rs = byKey[i], all = rs.map(r => val(r, Y)).sort(asc), vin = all.filter(v => v >= ya.lo && v <= ya.hi);
      const d = kde(vin, (ya.hi - ya.lo) / 20);
      return { k, i, cx: m.l + (i + 0.5) * bw, rs, n: all.length, ...d, med: quantile(all, 0.5), q1: quantile(all, 0.25), q3: quantile(all, 0.75) };
    });
    const maxD = Math.max(1e-12, ...groups.flatMap(g => g.prof.map(p => p[1])));
    let s = frame(W, H, m, ya, label(Y)), outs = 0;
    const P = [];
    for (const g of groups) {
      s += `<rect class="ch-vg" data-i="${g.i}" x="${m.l + g.i * bw}" y="${m.t}" width="${bw}" height="${ih}" fill="transparent"/>`;
      if (g.prof.length > 1) {
        const side = sgn => g.prof.map(([y, d]) => `${g.cx + sgn * d / maxD * half},${ya.y(y)}`);
        s += `<path d="M${side(1).join("L")}L${side(-1).reverse().join("L")}Z" fill="var(--ch-mark)" fill-opacity=".16" stroke="var(--ch-mark)" stroke-width="1.5" pointer-events="none"/>`;
      }
      for (const r of g.rs) {
        const v = val(r, Y), out = v < ya.lo || v > ya.hi;
        if (out) outs++;
        const w = out ? 6 : Math.max(3, g.dens(v) / maxD * half * 0.85);
        P.push({ r, x: g.cx + w * jit(ix(r), 3), y: ya.y(v), out, dim: !!T.sel && !T.sel.test(r) });
      }
      s += `<text x="${g.cx}" y="${H - m.b + 18}" text-anchor="middle">${esc(catLabel(G, g.k))}</text>`;
    }
    P.sort((a, b) => b.dim - a.dim);
    s += P.map(p => dot(p, 3, "var(--ch-mark)")).join("");
    for (const g of groups)
      s += `<line x1="${g.cx}" x2="${g.cx}" y1="${ya.y(g.q1)}" y2="${ya.y(g.q3)}" stroke="var(--ch-ink)" stroke-width="5" stroke-linecap="round" pointer-events="none"/>`
        + `<circle cx="${g.cx}" cy="${ya.y(g.med)}" r="4.5" fill="var(--ch-surface)" stroke="var(--ch-ink)" stroke-width="2" pointer-events="none"/>`;
    s += `<text x="${m.l + iw / 2}" y="${H - 4}" text-anchor="middle">${esc(label(G))}</text>` + HOVER;
    svg.innerHTML = s;
    svg._pts = P; svg._groups = groups;
    outNote(outs);
  }

  /* ---------- pointer: tooltips, point hooks, bar clicks and box selection ---------- */
  const local = e => { const b = svg.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; };
  function nearest(e) {
    if (!svg._pts) return null;
    const { x, y } = local(e);
    let best = null, d = 11 * 11;
    for (const p of svg._pts) { const dd = (p.x - x) ** 2 + (p.y - y) ** 2; if (dd < d) { d = dd; best = p; } }
    return best;
  }
  function showTip(e, html) {
    tip.innerHTML = html; tip.hidden = false;
    const b = box.getBoundingClientRect(), x = e.clientX - b.left, y = e.clientY - b.top, tw = tip.offsetWidth;
    tip.style.left = `${x + 14 + tw > b.width ? x - 14 - tw : x + 14}px`;
    tip.style.top = `${Math.max(4, y - 40)}px`;
  }
  const hov = p => {
    const c = svg.querySelector(".ch-hov"); if (!c) return;
    if (p) { c.setAttribute("cx", p.x); c.setAttribute("cy", p.y); c.setAttribute("visibility", "visible"); } else c.setAttribute("visibility", "hidden");
  };
  const pointTip = r => {
    if (opts.pointLabel) return esc(opts.pointLabel(r)).replace(/\n/g, "<br>");
    const ks = S.chart === "scatter" ? [S.x, S.y] : [S.group, S.y];
    return ks.map(k => `${esc(short(k))} <b>${esc(F[k] && F[k].type === "num" ? fmt(k)(val(r, k)) : val(r, k))}</b>`).join("<br>");
  };
  let BRUSH = null, NOCLICK = false;
  svg.addEventListener("pointerdown", e => {
    if (S.chart !== "scatter" || e.button !== 0 || !svg._sc || opts.selectable === false) return;
    const { x, y } = local(e), c = svg._sc;
    if (x < c.m.l || x > c.W - c.m.r || y < c.m.t || y > c.H - c.m.b) return;
    BRUSH = { x0: x, y0: y, x1: x, y1: y };
    if (svg.setPointerCapture) try { svg.setPointerCapture(e.pointerId); } catch (err) {}
  });
  svg.addEventListener("pointermove", e => {
    if (BRUSH) {
      const { x, y } = local(e), c = svg._sc, b = svg.querySelector(".ch-brush");
      BRUSH.x1 = Math.min(Math.max(x, c.m.l), c.W - c.m.r); BRUSH.y1 = Math.min(Math.max(y, c.m.t), c.H - c.m.b);
      if (Math.abs(BRUSH.x1 - BRUSH.x0) + Math.abs(BRUSH.y1 - BRUSH.y0) > 4) {
        b.setAttribute("x", Math.min(BRUSH.x0, BRUSH.x1)); b.setAttribute("y", Math.min(BRUSH.y0, BRUSH.y1));
        b.setAttribute("width", Math.abs(BRUSH.x1 - BRUSH.x0)); b.setAttribute("height", Math.abs(BRUSH.y1 - BRUSH.y0));
        b.setAttribute("visibility", "visible");
        hov(null); tip.hidden = true;
        if (opts.onPointHover) opts.onPointHover(null, e);
      }
      return;
    }
    if (S.chart === "hist") {
      const t = e.target.closest(".ch-bin"); if (!t) { tip.hidden = true; return; }
      const b = svg._bins[+t.dataset.i];
      return showTip(e, `<b>${count(b.n)}</b> · ${(b.n / svg._n * 100).toFixed(1)}%<br>${b.text}`);
    }
    const p = nearest(e);
    hov(p);
    if (p) {
      if (opts.onPointHover) { tip.hidden = true; opts.onPointHover(p.r, e); } else showTip(e, pointTip(p.r));
      return;
    }
    if (opts.onPointHover) opts.onPointHover(null, e);
    const t = S.chart === "violin" && e.target.closest(".ch-vg");
    if (!t) { tip.hidden = true; return; }
    const g = svg._groups[+t.dataset.i], f = fmt(S.y);
    showTip(e, `<b>${esc(catLabel(S.group, g.k))}</b> · ${count(g.n)}<br>Median ${f(g.med)} · middle half ${f(g.q1)} to ${f(g.q3)}`);
  });
  svg.addEventListener("pointerup", () => {
    if (!BRUSH) return;
    const b = BRUSH, c = svg._sc; BRUSH = null;
    if (Math.abs(b.x1 - b.x0) + Math.abs(b.y1 - b.y0) <= 4) return;
    NOCLICK = true;
    // a side dragged to the plot's edge stays open, so it takes in the hollow points beyond the axes
    const edge = 3, xl = Math.min(b.x0, b.x1), xr = Math.max(b.x0, b.x1), yt = Math.min(b.y0, b.y1), yb = Math.max(b.y0, b.y1);
    const x0 = xl <= c.m.l + edge ? -Infinity : c.ix(xl), x1 = xr >= c.W - c.m.r - edge ? Infinity : c.ix(xr);
    const y1 = yt <= c.m.t + edge ? Infinity : c.iy(yt), y0 = yb >= c.H - c.m.b - edge ? -Infinity : c.iy(yb);
    const X = S.x, Y = S.y;
    setSel({ kind: "box", X, Y, x0, x1, y0, y1, text: `${short(X)} ${rangeText(x0, x1, fmt(X))} · ${short(Y)} ${rangeText(y0, y1, fmt(Y))}`,
      test: r => { const a = val(r, X), b2 = val(r, Y); return a != null && b2 != null && a >= x0 && a <= x1 && b2 >= y0 && b2 <= y1; } });
  });
  svg.addEventListener("pointercancel", () => { BRUSH = null; draw(); });
  svg.addEventListener("mouseleave", () => { tip.hidden = true; hov(null); if (opts.onPointHover) opts.onPointHover(null); });
  svg.addEventListener("click", e => {
    if (NOCLICK) { NOCLICK = false; return; }
    if (S.chart === "hist") {
      const t = e.target.closest(".ch-bin"); if (!t || opts.selectable === false) return;
      const b = svg._bins[+t.dataset.i], K = S.hist;
      const same = T.sel && T.sel.kind === "bin" && T.sel.key === K && T.sel.lo === b.lo && T.sel.hi === b.hi;
      return setSel(same || !b.n ? null : { kind: "bin", key: K, lo: b.lo, hi: b.hi, text: `${short(K)}: ${b.text}`,
        test: r => { const v = val(r, K); return v != null && v >= b.lo && v < b.hi; } });
    }
    const p = nearest(e);
    if (p && opts.onPointClick) opts.onPointClick(p.r, e);
  });

  /* ---------- copy as image: the title, legend, chart and note, as a PNG ---------- */
  const copyBtn = $(".ch-copy");
  copyBtn.addEventListener("click", async () => {
    const ok = await copyImage();
    if (!ok) return;
    copyBtn.innerHTML = ICON_DONE; copyBtn.classList.add("done");
    clearTimeout(copyBtn._t);
    copyBtn._t = setTimeout(() => { copyBtn.innerHTML = ICON_COPY; copyBtn.classList.remove("done"); }, 1200);
  });
  /* the chart as standalone SVG: CSS variables resolved, text styled inline */
  function imageSvg() {
    const probe = document.createElement("span");
    el.appendChild(probe);
    const cache = {};
    const resolve = name => {
      if (!(name in cache)) { probe.style.color = `var(${name})`; cache[name] = getComputedStyle(probe).color; }
      return cache[name];
    };
    const fix = s => s.replace(/var\((--[\w-]+)\)/g, (_, n) => resolve(n));
    const W = svg.clientWidth || 600, H = parseFloat(svg.style.height) || 320, font = getComputedStyle(el).fontFamily;
    const legend = [...el.querySelectorAll(".ch-legend span")].map(sp => ({ text: sp.textContent, color: getComputedStyle(sp.querySelector("i")).backgroundColor }));
    const note = $(".ch-note").textContent, titleText = $(".ch-title").textContent;
    const top = 34 + (legend.length ? 24 : 0), bottom = note ? 26 : 8;
    const meas = document.createElement("canvas").getContext("2d");
    meas.font = `13px ${font}`;
    let lx = 16, lg = "";
    for (const l of legend) {
      lg += `<circle cx="${lx + 5}" cy="${top - 14}" r="5" fill="${l.color}"/><text x="${lx + 16}" y="${top - 10}" font-size="13" fill="${resolve("--ch-ink")}">${esc(l.text)}</text>`;
      lx += 32 + meas.measureText(l.text).width;
    }
    const body = svg.innerHTML.replace(/<rect class="ch-(bin|vg|brush)"[^>]*\/>/g, "").replace(/<circle class="ch-hov"[^>]*\/>/g, "");
    const out = `<svg xmlns="http://www.w3.org/2000/svg" width="${W + 16}" height="${top + H + bottom}" viewBox="0 0 ${W + 16} ${top + H + bottom}">`
      + `<rect width="100%" height="100%" fill="${resolve("--ch-surface")}"/>`
      + `<style>text{font-family:${esc(font).replace(/&quot;/g, "'")};font-size:13px;fill:${resolve("--ch-ink-2")};font-variant-numeric:tabular-nums}</style>`
      + `<text x="16" y="24" font-size="17" font-weight="700" fill="${resolve("--ch-ink")}" style="font-size:17px;fill:${resolve("--ch-ink")}">${esc(titleText)}</text>${lg}`
      + `<g transform="translate(8 ${top})">${fix(body)}</g>`
      + (note ? `<text x="16" y="${top + H + 18}">${esc(note)}</text>` : "") + `</svg>`;
    probe.remove();
    return { svg: out, w: W + 16, h: top + H + bottom };
  }
  function imageBlob(scale = 2) {
    const { svg: s, w, h } = imageSvg();
    return new Promise((res, rej) => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement("canvas");
        c.width = w * scale; c.height = h * scale;
        const g = c.getContext("2d");
        g.scale(scale, scale); g.drawImage(img, 0, 0);
        c.toBlob(b => b ? res(b) : rej(new Error("no image")), "image/png");
      };
      img.onerror = () => rej(new Error("svg failed to load"));
      img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(s);
    });
  }
  /* copies the PNG; where the clipboard refuses images, saves it instead (opts.save, else a plain download) */
  async function copyImage() {
    const blob = imageBlob();
    try {
      if (!navigator.clipboard || typeof ClipboardItem === "undefined") throw new Error("no image clipboard");
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);   // a promise keeps Safari's user-gesture check happy
      return true;
    } catch (e) {
      try {
        const name = (opts.fileName || "chart") + ".png";
        // the page's own save (e.g. a host's download API) first; null or undefined means "use a plain download"
        if (opts.save) { const r = await opts.save(await blob, name); if (r != null) return !!r; }
        const a = document.createElement("a");
        a.href = URL.createObjectURL(await blob);
        a.download = name;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 4000);
        return true;
      } catch (e2) { return false; }
    }
  }

  const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => draw()) : null;
  if (ro) ro.observe(box);
  buildMenus();
  draw();
  return {
    el,
    extra: $(".ch-extra"),
    setRows(rows) { T.rows = rows || []; draw(); },
    setData(rows) { T.data = rows || []; T.sel = null; buildMenus(); },
    selection: () => T.sel,
    clearSelection() { if (T.sel) setSel(null); },
    settings: () => Object.assign({}, S),
    set(changes) { Object.assign(S, changes); save(); buildMenus(); if (T.sel) setSel(null); else draw(); },
    copyImage, imageBlob, imageSvg: () => imageSvg().svg,
    redraw: draw,
    destroy() { if (ro) ro.disconnect(); el.innerHTML = ""; el.classList.remove("ch"); },
  };
}

return { create, quantile, niceStep, tickFmt, span, axis, histBins, rangeText, jit, kde, categories, menus, PALETTE, MAX_GROUPS };
});
