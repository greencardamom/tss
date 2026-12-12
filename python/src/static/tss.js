/* TSS dashboard. Data-driven from the read API (/catalog, /grid). All display
 * text comes from window.TSS.i18n via t(); numbers via the locale's formatter.
 * Vanilla JS, no build step. uPlot (vendored) draws the charts. */
(function () {
  "use strict";
  var TSS = window.TSS, I = TSS.i18n || {};
  // wikinames.json (dbname -> "English Wikipedia") sits next to this script;
  // built by scripts/build_wikinames.py. Loaded on first use.
  var WIKINAMES_URL = (document.currentScript && document.currentScript.src || "")
    .replace(/tss\.js(\?.*)?$/, "wikinames.json");
  var wikiNames = null, wikiNamesP = null;
  function loadWikiNames() {
    if (!wikiNamesP) wikiNamesP = fetch(WIKINAMES_URL)
      .then(function (r) { return r.ok ? r.json() : {}; })
      .catch(function () { return {}; })
      .then(function (m) { wikiNames = m; return m; });
    return wikiNamesP;
  }
  var nf = new Intl.NumberFormat(TSS.lang || "en");

  function t(key, fallback) {
    return (I[key] != null) ? I[key] : (fallback != null ? fallback : key);
  }
  function fmt(v) { return (v == null) ? "" : nf.format(v); }
  function abbrev(n) {                    // compact axis ticks: 600k, 1.5M, 2B
    if (n == null) return "";
    var a = Math.abs(n);
    if (a >= 1e9) return +(n / 1e9).toFixed(1) + "B";
    if (a >= 1e6) return +(n / 1e6).toFixed(1) + "M";
    if (a >= 1e3) return +(n / 1e3).toFixed(0) + "k";
    return "" + n;
  }
  function el(tag, attrs) {
    var e = document.createElement(tag), a = attrs || {};
    for (var k in a) {
      if (k === "text") e.textContent = a[k];
      else if (k === "html") e.innerHTML = a[k];
      else if (k === "on") for (var ev in a[k]) e.addEventListener(ev, a[k][ev]);
      else if (a[k] != null) e.setAttribute(k, a[k]);
    }
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c == null) continue;
      e.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
    }
    return e;
  }
  // API calls: at most API_MAX_INFLIGHT at a time, and a 503 is retried. The
  // server runs at most 2 heavy reads at once (SCOPE-SECURITY C10) and answers 503 +
  // Retry-After when they are busy; a view can ask for 50+ /grid calls at once.
  var API_MAX_INFLIGHT = 2, API_MAX_RETRIES = 6, apiInflight = 0, apiWaiting = [];
  function apiSlot() {
    return new Promise(function (resolve) {
      if (apiInflight < API_MAX_INFLIGHT) { apiInflight++; resolve(); }
      else apiWaiting.push(resolve);
    });
  }
  function apiDone() {
    var next = apiWaiting.shift();
    if (next) next(); else apiInflight--;
  }
  function api(path, tries) {
    tries = tries || 0;
    return apiSlot().then(function () {
      return fetch(TSS.apiBase + path).then(
        function (r) { apiDone(); return r; },
        function (e) { apiDone(); throw e; });
    }).then(function (r) {
      if (r.status === 503 && tries < API_MAX_RETRIES) {
        // Retry-After, stretched by up to 2x at random so retries do not arrive together.
        var secs = parseFloat(r.headers.get("Retry-After")) || 1;
        return new Promise(function (resolve) {
          setTimeout(resolve, secs * 1000 * (1 + Math.random()));
        }).then(function () { return api(path, tries + 1); });
      }
      if (!r.ok) throw new Error(path + " -> " + r.status);
      return r.json();
    });
  }
  function groupLabel(g) { return t(g.label_key, g.id); }
  function metLabel(srcSlug, m) {
    return t("metric." + srcSlug + "." + m.slug, m.label || m.slug);
  }
  // Forgiving wiki match: sources name wikis differently (eventstreams "en",
  // arcstat "en.wikipedia.org", numberofurl "en.wikipedia", iabotapi "enwiki").
  // "en" matches all of those; an exact name also matches.
  function wikiMatch(entity, w) {
    var e = entity.toLowerCase(), q = w.toLowerCase();
    return e === q || e === q + "wiki" || e.indexOf(q + ".") === 0;
  }

  // CATALOG = pulldown GROUPS from /catalog: {id, house, source, label_key, metrics}.
  var CATALOG = [];
  // offset = how many periods back from now (0 = current month/year). For day grain
  // it shifts months, for month grain it shifts years; year grain ignores it.
  var state = { house: "activity", group: null, metrics: [], grain: "year",
                display: "grid", wiki: "", summary: false, offset: 0,
                // daily-heatmap questions (analysis.json "view":"daily_heatmap"):
                // from/to (YYYY-MM-DD; "" = default last-N-days window), stacked bars,
                // tab (total|<metric>|data), hsort (heatmap rank sort: a day
                // "YYYY-MM-DD", "total", or "" = the default, Total), hdir
                // (1 asc, -1 desc; default -1 = highest first), hall
                // (show every wiki instead of the top N).
                from: "", to: "", stacked: true, tab: "total",
                hsort: "", hdir: -1, hall: false,
                // hname: name sort on top of the rank sort: "az", "za" or "" (off)
                hname: "",
                // dwiki: the wiki picked in the WIKI control (dbname, "" = none);
                // dall: Show All Wikis (true = all wikis combined, else just dwiki)
                dwiki: "", dall: true };

  // --- URL permalinks ------------------------------------------------------
  function readUrl() {
    var p = new URLSearchParams(location.search);
    if (p.get("house")) state.house = p.get("house");
    if (p.get("group")) state.group = p.get("group");
    if (p.get("metrics")) state.metrics = p.get("metrics").split(",").filter(Boolean);
    if (p.get("grain")) state.grain = p.get("grain");
    if (p.get("display")) state.display = p.get("display");
    if (p.get("wiki")) state.wiki = p.get("wiki");
    if (p.get("summary")) state.summary = p.get("summary") === "1";
    if (p.get("offset")) state.offset = parseInt(p.get("offset"), 10) || 0;
    if (p.get("from")) state.from = p.get("from");
    if (p.get("to")) state.to = p.get("to");
    if (p.get("stacked")) state.stacked = p.get("stacked") !== "0";
    if (p.get("tab")) state.tab = p.get("tab");
    if (p.get("hsort")) state.hsort = p.get("hsort");
    if (p.get("hdir")) state.hdir = p.get("hdir") === "-1" ? -1 : 1;
    if (p.get("hname") === "az" || p.get("hname") === "za") state.hname = p.get("hname");
    if (state.hsort === "name") {             // old links: hsort=name was the name sort
      state.hname = state.hdir === 1 ? "az" : "za";
      state.hsort = ""; state.hdir = -1;
    }
    if (p.get("hall")) state.hall = p.get("hall") === "1";
    // dwiki is a wiki dbname; anything else is ignored (it is put into HTML)
    if (/^[a-z0-9_]+$/.test(p.get("dwiki") || "")) state.dwiki = p.get("dwiki");
    if (p.get("dall")) state.dall = p.get("dall") !== "0";
  }
  function writeUrl() {
    var p = new URLSearchParams();
    p.set("house", state.house);
    if (state.group) p.set("group", state.group);
    if (state.metrics.length) p.set("metrics", state.metrics.join(","));
    var cg = curGroup();
    var dh = cg && cg.analysis && cg.analysis.view === "daily_heatmap";
    // daily-heatmap questions have their own date range and no display choice,
    // so the shared grain/display aren't part of their URL
    if (!dh) { p.set("grain", state.grain); p.set("display", state.display); }
    if (state.wiki) p.set("wiki", state.wiki);
    if (state.summary) p.set("summary", "1");
    if (state.offset) p.set("offset", state.offset);
    if (dh) {
      if (state.from) p.set("from", state.from);
      if (state.to) p.set("to", state.to);
      if (!state.stacked) p.set("stacked", "0");
      if (state.tab !== "total") p.set("tab", state.tab);
      if (state.hsort) p.set("hsort", state.hsort);
      if (state.hdir !== -1) p.set("hdir", "1");
      if (state.hname) p.set("hname", state.hname);
      if (state.hall) p.set("hall", "1");
      if (state.dwiki) p.set("dwiki", state.dwiki);
      if (!state.dall) p.set("dall", "0");
    }
    if (TSS.lang && TSS.lang !== "en") p.set("lang", TSS.lang);
    history.replaceState(null, "", location.pathname + "?" + p.toString());
  }

  function groupsIn(house) {
    return CATALOG.filter(function (g) { return g.house === house; });
  }
  function curGroup() {
    return CATALOG.filter(function (g) { return g.id === state.group; })[0];
  }

  // --- control panel -------------------------------------------------------
  function radioGroup(name, value, opts, onchange) {
    var wrap = el("span", { "class": "radios" });
    opts.forEach(function (o) {
      var id = name + "-" + o.v;
      var inp = el("input", { type: "radio", name: name, id: id, value: o.v });
      if (o.v === value) inp.checked = true;
      inp.addEventListener("change", function () { if (inp.checked) onchange(o.v); });
      wrap.appendChild(inp);
      wrap.appendChild(el("label", { "for": id, text: o.label }));
    });
    return wrap;
  }
  function field(labelKey, control) {
    return el("div", { "class": "field" },
      el("label", { "class": "flabel", text: t(labelKey) }), control);
  }

  function renderControls() {
    var f = document.getElementById("controls");
    f.innerHTML = "";

    // House
    f.appendChild(field("ui.house", radioGroup("house", state.house, [
      { v: "activity", label: t("ui.house.activity") },
      { v: "inventory", label: t("ui.house.inventory") },
      { v: "analysis", label: t("ui.house.analysis") }
    ], function (v) {
      state.house = v; state.group = null; state.metrics = []; state.offset = 0; renderControls();
    })));

    // Dataset (group) within house  (Analysis house: the list is curated questions)
    var groups = groupsIn(state.house);
    var have = groups.some(function (g) { return g.id === state.group; });
    if ((!state.group || !have) && groups.length) {
      var prefer = state.house === "activity" ? "iabotapi"
                 : state.house === "inventory" ? "arcstat_links" : null;
      var p = prefer && groups.filter(function (g) { return g.id === prefer; })[0];
      state.group = (p || groups[0]).id;
    }
    var dsel = el("select", { on: { change: function (e) {
      state.group = e.target.value; state.metrics = []; renderControls();
    } } });
    groups.forEach(function (g) {
      var o = el("option", { value: g.id, text: groupLabel(g) });
      if (g.id === state.group) o.selected = true;
      dsel.appendChild(o);
    });
    f.appendChild(field(state.house === "analysis" ? "ui.question" : "ui.source", dsel));

    if (state.house === "analysis") {        // analysis: just pick a question + Go
      var aq = curGroup() && curGroup().analysis;
      if (aq && aq.view === "daily_heatmap") renderDailyControls(f, aq);
      f.appendChild(el("button", { "class": "go", on: { click: run } }, t("ui.go")));
      return;
    }

    // Tables (metrics) — multi-select
    var grp = curGroup();
    var mets = grp ? grp.metrics : [];
    var allSlugs = mets.map(function (m) { return m.slug; });
    // Always render in GROUP order: keep the current selection but reorder it to the
    // group's metric order (a stale ?metrics= permalink can be out of order). Fall
    // back to all metrics if the selection doesn't match this group.
    var sel = state.metrics.length
      ? allSlugs.filter(function (s) { return state.metrics.indexOf(s) >= 0; })
      : allSlugs.slice();
    state.metrics = sel.length ? sel : allSlugs.slice();
    if (mets.length > 1) {               // one-metric groups (e.g. each eventstreams table) need no TABLES picker
      var box = el("div", { "class": "checks" });
      mets.forEach(function (m) {
        var id = "m-" + m.slug;
        var inp = el("input", { type: "checkbox", id: id, value: m.slug });
        if (state.metrics.indexOf(m.slug) >= 0) inp.checked = true;
        inp.addEventListener("change", function () {
          state.metrics = Array.prototype.map.call(
            box.querySelectorAll("input:checked"), function (x) { return x.value; });
        });
        box.appendChild(el("span", { "class": "chk" }, inp,
          el("label", { "for": id, text: metLabel(grp ? grp.source : "", m) })));
      });
      f.appendChild(el("div", { "class": "field tables" },
        el("label", { "class": "flabel", text: t("ui.tables") }), box));
    }

    // Grain
    f.appendChild(field("ui.grain", radioGroup("grain", state.grain, [
      { v: "day", label: t("ui.grain.day") },
      { v: "month", label: t("ui.grain.month") },
      { v: "year", label: t("ui.grain.year") }
    ], function (v) { state.grain = v; state.offset = 0; renderControls(); })));

    // Period navigator: day -> pick month, month -> pick year, year -> all history.
    var pr = periodRange(state.grain, state.offset);
    var nav = el("span", { "class": "pnav" });
    if (state.grain === "year") {
      nav.appendChild(el("span", { "class": "plabel", text: pr.label }));
    } else {
      nav.appendChild(el("button", { type: "button", "class": "navbtn",
        on: { click: function () { state.offset -= 1; renderControls(); run(); } } }, "◀"));
      nav.appendChild(el("span", { "class": "plabel", text: pr.label }));
      var nextb = el("button", { type: "button", "class": "navbtn",
        on: { click: function () {
          if (state.offset < 0) { state.offset += 1; renderControls(); run(); }
        } } }, "▶");
      if (state.offset >= 0) nextb.disabled = true;   // never into the future
      nav.appendChild(nextb);
    }
    f.appendChild(field("ui.showing", nav));

    // Display
    f.appendChild(field("ui.display", radioGroup("display", state.display, [
      { v: "grid", label: t("ui.display.grid") },
      { v: "trend", label: t("ui.display.trend") },
      { v: "ranking", label: t("ui.display.ranking") }
    ], function (v) { state.display = v; })));

    // Wiki filter + summary
    var wikiInp = el("input", { type: "text", value: state.wiki,
      placeholder: t("ui.wiki.placeholder"), size: 22 });
    wikiInp.addEventListener("input", function () { state.wiki = wikiInp.value.trim(); });
    f.appendChild(field("ui.wiki", wikiInp));

    var sumInp = el("input", { type: "checkbox", id: "summary" });
    if (state.summary) sumInp.checked = true;
    sumInp.addEventListener("change", function () { state.summary = sumInp.checked; });
    f.appendChild(el("div", { "class": "field" },
      el("span", { "class": "chk" }, sumInp,
        el("label", { "for": "summary", text: t("ui.summary") }))));

    f.appendChild(el("button", { "class": "go", on: { click: run } }, t("ui.go")));
  }

  // --- date range defaults per grain ---------------------------------------
  // Each grain is scoped to its current CONTAINING period, so the Total column is
  // meaningful (not an arbitrary rolling-window sum):
  //   day   -> this calendar month  (Total = month-to-date)
  //   month -> this calendar year   (Total = year-to-date)
  //   year  -> all history          (Total = all-time)
  // offset shifts the window back: day grain -> by months, month grain -> by years
  // (0 = current). Returns {from, to, label} where label names the period shown.
  function periodRange(grain, offset) {
    var n = new Date();
    var iso = function (d) { return d.toISOString().slice(0, 10); };
    var loc = TSS.lang || "en";
    if (grain === "day") {                    // one calendar month
      var y = n.getUTCFullYear(), m = n.getUTCMonth() + (offset || 0);
      var from = new Date(Date.UTC(y, m, 1)), to = new Date(Date.UTC(y, m + 1, 0));
      return { from: iso(from), to: iso(to),
               label: from.toLocaleString(loc, { month: "long", year: "numeric",
                                                  timeZone: "UTC" }) };
    }
    if (grain === "month") {                  // one calendar year
      var yr = n.getUTCFullYear() + (offset || 0);
      return { from: yr + "-01-01", to: yr + "-12-31", label: String(yr) };
    }
    return { from: null, to: null, label: t("ui.all_time", "All history") };  // year
  }

  // Buckets are UTC dates (a month is stored as YYYY-MM-01T00:00Z). uPlot shows
  // the browser's LOCAL time by default, so west of UTC every point read as the
  // last day of the previous month (October showed as 9-30). Show UTC instead.
  function utcDate(ts) { return uPlot.tzDate(new Date(ts * 1e3), "Etc/UTC"); }
  // A point is a whole PERIOD (stored at its first day), not a moment: label it as
  // the period - "Oct 2026", "2026" - so 10-01 is not read as "the value as of
  // Oct 1". Daily points keep their date. Used for the hover/legend x value.
  function periodText(ts, grain) {
    if (ts == null) return "--";
    var d = new Date(ts * 1e3), loc = TSS.lang || "en";
    if (grain === "year") return String(d.getUTCFullYear());
    if (grain === "month") return d.toLocaleString(loc, { month: "short", year: "numeric", timeZone: "UTC" });
    return d.toISOString().slice(0, 10);
  }

  // --- run -----------------------------------------------------------------
  function run() {
    writeUrl();
    var result = document.getElementById("result");
    result.innerHTML = "";
    var status = document.getElementById("status");
    var grp = curGroup();
    if (!grp) { status.textContent = ""; return; }
    if (grp.house === "analysis") {          // curated cross-dataset question
      status.textContent = t("ui.loading");
      if (grp.analysis && grp.analysis.view === "daily_heatmap")
        renderDailyHeatmap(result, grp.analysis, status);
      else renderAnalysis(result, grp.analysis, status);
      return;
    }
    if (!state.metrics.length) { status.textContent = ""; return; }
    status.textContent = t("ui.loading");

    var rg = periodRange(state.grain, state.offset);
    var qs = "&grain=" + state.grain +
      (rg.from ? "&from=" + rg.from : "") + (rg.to ? "&to=" + rg.to : "");

    var jobs = state.metrics.map(function (slug) {
      return api("/grid?source=" + encodeURIComponent(grp.source) +
        "&metric=" + encodeURIComponent(slug) + qs);
    });
    Promise.all(jobs).then(function (grids) {
      status.textContent = "";
      // top-of-results description: group-specific if defined, else source-level
      var srcDesc = t("desc.group." + grp.id, t("desc." + grp.source, ""));
      if (srcDesc) result.appendChild(el("div", { "class": "caption source-caption", html: srcDesc }));
      grids.forEach(function (g) {
        var block = el("div", { "class": "block" });
        var head = el("h2", {}, el("span", { text:
          t("metric." + g.source + "." + g.metric, g.label || g.metric) }));
        block.appendChild(head);
        // per-table caption (trusted HTML) — between the title and the table
        var desc = t("desc." + g.source + "." + g.metric, "");
        if (desc) block.appendChild(el("div", { "class": "caption", html: desc }));
        var host = el("div", {});
        block.appendChild(host);
        if (state.display === "trend") renderTrend(host, g);
        else if (state.display === "ranking") renderRanking(host, g);
        else renderGrid(host, g, head);     // head: where the Show all/Collapse btn sits
        result.appendChild(block);
      });
    }).catch(function (e) { status.textContent = "" + e; });
  }

  // --- grid ----------------------------------------------------------------
  function bucketLabel(b, grain) {
    if (grain === "year") return b.slice(0, 4);
    if (grain === "month") return b.slice(0, 7);
    return b;
  }
  function rowTotal(vals) {
    var s = 0, any = false;
    vals.forEach(function (v) { if (v != null) { s += v; any = true; } });
    return any ? s : null;
  }
  function lastVal(vals) {
    for (var i = vals.length - 1; i >= 0; i--) if (vals[i] != null) return vals[i];
    return null;
  }
  function cell(v) {
    if (v == null) return el("td", { "class": "num nodata", title: t("ui.no_data") }, "·");
    return el("td", { "class": "num" }, fmt(v));
  }
  function dataRow(name, vals, isGauge, order) {
    var tr = el("tr");
    tr.appendChild(el("th", { "class": "site", text: name }));
    tr.appendChild(el("td", { "class": "num total" },   // total/latest FIRST
      fmt(isGauge ? lastVal(vals) : rowTotal(vals))));
    order.forEach(function (i) { tr.appendChild(cell(vals[i])); });
    return tr;
  }
  function applySort(g) {
    if (!g._sort) return;
    var c = g._sort.col, d = g._sort.dir;
    g.rows.sort(function (a, b) {
      var av = a.values[c], bv = b.values[c];
      av = (av == null) ? -Infinity : av; bv = (bv == null) ? -Infinity : bv;
      return (av - bv) * d;
    });
  }
  function renderGrid(host, g, head) {
    host.innerHTML = "";
    if (head) {                            // drop a stale expand/collapse btn (re-render)
      var ob = head.querySelector("button.expand");
      if (ob) ob.remove();
    }
    var isGauge = g.value_type === "gauge";
    // _nofilter: a grid built by an Analysis card, which has no wiki filter of its own
    var filtering = !g._nofilter && !!state.wiki;
    var rows = filtering
      ? g.rows.filter(function (r) { return wikiMatch(r.entity, state.wiki); })
      : ((state.summary && !g._nofilter) ? [] : g.rows);

    if (filtering && rows.length === 0) {
      host.appendChild(el("div", { "class": "muted", text: t("ui.no_wiki_match") + " " + state.wiki }));
      return;
    }

    // Column order: Total/Latest first, then periods NEWEST -> oldest.
    var order = g.buckets.map(function (_b, i) { return i; }).reverse();
    var table = el("table", { "class": "grid" });
    var hr = el("tr");
    hr.appendChild(el("th", { "class": "site", text: t("ui.site") }));
    hr.appendChild(el("th", { "class": "num total",
      text: isGauge ? t("ui.latest", "Latest") : t("ui.total") }));
    order.forEach(function (i) {
      hr.appendChild(el("th", { "class": "num sortable",
        on: { click: function () {
          g._sort = { col: i, dir: (g._sort && g._sort.col === i && g._sort.dir === -1) ? 1 : -1 };
          applySort(g); renderGrid(host, g, head);
        } }, text: bucketLabel(g.buckets[i], g.grain) }));
    });
    table.appendChild(el("thead", {}, hr));

    var LIMIT = 6;                         // collapse long tables to this many rows
    var longTable = rows.length > LIMIT;
    var expanded = !!g._expanded;
    var shown = (longTable && !expanded) ? rows.slice(0, LIMIT) : rows;

    var tb = el("tbody");
    function grandRow() {                  // the blue "All combined" total row
      var gr = dataRow(t("ui.combined"), g.all, isGauge, order);
      gr.className = "grand";
      return gr;
    }
    var collapsed = longTable && !expanded;
    var showGrand = g.all && !filtering;   // only when not filtered to a single wiki
    if (showGrand && longTable) tb.appendChild(grandRow());   // TOP on long tables
    shown.forEach(function (r) { tb.appendChild(dataRow(r.entity, r.values, isGauge, order)); });
    if (showGrand && !collapsed) tb.appendChild(grandRow());  // BOTTOM only when not collapsed
                                                              // (short table, or expanded)
    table.appendChild(tb);

    if (isGauge && g.metric.indexOf("uniq") === 0)
      host.appendChild(el("div", { "class": "caveat", text: t("ui.uniq_caveat") }));
    host.appendChild(el("div", { "class": "tablewrap" }, table));
    if (longTable) {
      var btn = el("button", { "class": "expand", on: { click: function () {
        g._expanded = !expanded; renderGrid(host, g, head);
      } } }, expanded
        ? t("ui.collapse")
        : t("ui.expand") + " (" + fmt(rows.length) + ")");
      (head || host).appendChild(btn);     // sits next to the table title
    }
  }

  // --- charts --------------------------------------------------------------
  var PALETTE = ["#3366cc", "#dc3912", "#109618", "#ff9900", "#990099",
                 "#0099c6", "#dd4477", "#66aa00", "#b82e2e", "#316395"];

  // Rank rows by total (flow) / latest reading (gauge); drop empties; top n.
  function topRows(rows, valueType, n) {
    var agg = (valueType === "gauge") ? lastVal : rowTotal;
    return rows.map(function (r) {
        return { entity: r.entity, values: r.values, v: agg(r.values) };
      })
      .filter(function (r) { return r.v != null; })
      .sort(function (a, b) { return (b.v || 0) - (a.v || 0); })
      .slice(0, n);
  }

  // #1 Trend: a line per series over time — top-N wikis, or the one filtered
  // wiki, or the combined total (summary-only). Chronological x.
  function renderTrend(host, g) {
    var xs = g.buckets.map(function (b) { return Date.parse(b + "T00:00:00Z") / 1000; });
    var lines = [];
    if (state.wiki) {
      var r = g.rows.filter(function (x) { return wikiMatch(x.entity, state.wiki); })[0];
      if (r) lines.push({ label: r.entity, values: r.values });
    } else if (state.summary && g.all) {
      lines.push({ label: t("ui.combined"), values: g.all });
    } else {
      topRows(g.rows, g.value_type, 8).forEach(function (r) {
        lines.push({ label: r.entity, values: r.values });
      });
    }
    if (!lines.length && g.all) lines.push({ label: t("ui.combined"), values: g.all });

    var data = [xs].concat(lines.map(function (l) { return l.values; }));
    var series = [{ value: function (u, v) { return periodText(v, state.grain); } }].concat(lines.map(function (l, i) {
      return { label: l.label, stroke: PALETTE[i % PALETTE.length], width: 1.6,
               points: { show: true, size: 4 } };
    }));
    var w = host.clientWidth || (host.parentNode && host.parentNode.clientWidth) || 800;
    var u = new uPlot({ width: w, height: 340, scales: { x: { time: true } }, tzDate: utcDate,
                       series: series,
                       axes: [ {}, { size: 60,   // wider gutter; abbreviated ticks (no clipping)
                                     values: function (u, vals) { return vals.map(abbrev); } } ] },
                      data, host);
    window.addEventListener("resize", function () {
      u.setSize({ width: host.clientWidth || w, height: 340 });
    });
  }

  // #2 Ranking: top-N wikis for the shown period as horizontal bars (leaderboard).
  function renderRanking(host, g) {
    var base = state.wiki
      ? g.rows.filter(function (r) { return wikiMatch(r.entity, state.wiki); })
      : g.rows;
    var top = topRows(base, g.value_type, 20);
    if (!top.length) {
      host.appendChild(el("div", { "class": "muted", text: t("ui.no_data") }));
      return;
    }
    var max = top[0].v || 1;
    var wrap = el("div", { "class": "ranking" });
    top.forEach(function (r, i) {
      var pct = Math.max(1, (r.v / max) * 100);
      wrap.appendChild(el("div", { "class": "rankrow" },
        el("span", { "class": "rankname", title: r.entity, text: r.entity }),
        el("span", { "class": "rankbar" }, el("span", { "class": "rankfill",
          style: "width:" + pct + "%;background:" + PALETTE[i % PALETTE.length] })),
        el("span", { "class": "rankval", text: fmt(r.v) })));
    });
    host.appendChild(wrap);
  }

  // --- Analysis: a curated question, its series shown side-by-side -----------
  function renderAnalysis(result, q, status, sub) {
    if (!q) { status.textContent = ""; return Promise.resolve({}); }
    // A question with "sections": one heading, then one card (table + graph) per
    // section, in order. Each section gets its own host div up front, so the
    // cards keep their order whichever fetch finishes first.
    if (q.sections) {
      var head = el("div", { "class": "block" });
      head.appendChild(el("h2", {}, el("span", { text: t(q.q, q.id) })));
      var qnote = t(q.note || "", "");
      if (qnote) head.appendChild(el("div", { "class": "caption", html: qnote }));
      result.appendChild(head);
      // Optional summary box ("summary": {title, rows: [{label, section}]}): one row
      // per named section = that section's own total (its All combined row, or its
      // single series), then All combined = the rows added up. Same markup and
      // number formatting as the section boxes; "This year" is the same calendar
      // year (current part-month included).
      var sumHost = q.summary ? el("div", { "class": "tablewrap" }) : null;
      if (sumHost) head.appendChild(sumHost);
      var totals = {};
      var pending = q.sections.map(function (sec) {
        var shost = el("div", {});
        result.appendChild(shost);
        return renderAnalysis(shost, sec, status, true)
          .then(function (tot) { totals[sec.id] = tot; });
      });
      if (sumHost) Promise.all(pending).then(function () {
        var cur = String(new Date().getUTCFullYear());
        var table = el("table", { "class": "grid" });
        var hr = el("tr");
        hr.appendChild(el("th", { "class": "site", text: t(q.summary.title, "") }));
        hr.appendChild(el("th", { "class": "num", text: t("ui.this_year") + " (" + cur + ")" }));
        hr.appendChild(el("th", { "class": "num total", text: t("ui.alltime") }));
        table.appendChild(el("thead", {}, hr));
        var tb = el("tbody"), sc = 0, sa = 0, anyc = false, anya = false;
        q.summary.rows.forEach(function (r) {
          var tot = totals[r.section] || {};
          var tr = el("tr");
          tr.appendChild(el("th", { "class": "site", text: t(r.label, r.section) }));
          tr.appendChild(cell(tot.cur != null ? tot.cur : null));
          tr.appendChild(el("td", { "class": "num total" }, fmt(tot.all != null ? tot.all : null)));
          tb.appendChild(tr);
          if (tot.cur != null) { sc += tot.cur; anyc = true; }
          if (tot.all != null) { sa += tot.all; anya = true; }
        });
        var gtr = el("tr", { "class": "grand" });
        gtr.appendChild(el("th", { "class": "site", text: t("ui.combined") }));
        gtr.appendChild(cell(anyc ? sc : null));
        gtr.appendChild(el("td", { "class": "num total" }, fmt(anya ? sa : null)));
        tb.appendChild(gtr);
        table.appendChild(tb);
        sumHost.appendChild(table);
      });
      return Promise.all(pending);
    }
    if (q.view === "share_bars") return renderShareBars(result, q, status, sub);
    // MONTHLY grain so the chart gets 12 points a year instead of 1 and the
    // current year is visible while it happens -- but only where that is also
    // CORRECT. A question whose series are all plain flows (work done per period)
    // sums cleanly by month. Ratio and delta series ride on gauge sources, where
    // a bucket is the sum of each wiki's *last reading*: the running month is
    // still half-collected across ~850 wikis, so its total dips and any
    // month-over-month arithmetic on it is nonsense. Those questions stay yearly,
    // exactly as before.
    var monthly = q.series.every(function (s) { return !s.op; });
    var KL = monthly ? 7 : 4;               // bucket key length: YYYY-MM vs YYYY
    // No `to`: an end date must be computed or omitted, never hard-coded, or the
    // view silently truncates the moment the year rolls over.
    var qs = "&entity=_all&grain=" + (monthly ? "month" : "year") + "&from=2015-01-01";
    var pct = (q.unit === "percent");   // ratio cards render as % (level), not sums
    var jobs = [];
    function fetchPart(p, label, role) {
      jobs.push(api("/series?source=" + encodeURIComponent(p[0]) +
        "&metric=" + encodeURIComponent(p[1]) + qs)
        .then(function (d) { d.__label = label; d.__role = role; return d; }));
    }
    q.series.forEach(function (s) {
      if (s.op === "ratio") {
        (s.num || []).forEach(function (p) { fetchPart(p, s.label, "num"); });
        (s.den || []).forEach(function (p) { fetchPart(p, s.label, "den"); });
      } else {
        (s.parts || []).forEach(function (p) { fetchPart(p, s.label, "sum"); });
      }
    });
    return Promise.all(jobs).then(function (ds) {
      status.textContent = "";
      var num = {}, den = {}, sum = {}, keyset = {};
      q.series.forEach(function (s) { num[s.label] = {}; den[s.label] = {}; sum[s.label] = {}; });
      ds.forEach(function (d) {
        (d.points || []).forEach(function (pt) {
          var k = pt.bucket.slice(0, KL); keyset[k] = 1;   // "YYYY-MM" or "YYYY"
          var bag = d.__role === "num" ? num : d.__role === "den" ? den : sum;
          bag[d.__label][k] = (bag[d.__label][k] || 0) + pt.value;
        });
      });
      var keys = Object.keys(keyset).sort();
      var cur = String(new Date().getUTCFullYear());

      // per[label][k]: value to plot (ratio % for ratio series, summed flow otherwise).
      // cnt[label][k]: the raw numerator behind a ratio (shown in the Count column).
      var per = {}, cnt = {};
      q.series.forEach(function (s) {
        per[s.label] = {}; cnt[s.label] = {};
        if (s.op === "delta") {
          // year-over-year change of a gauge: this year's level minus the
          // previous year that has data (first data-year has no delta).
          var sm = sum[s.label];
          var ks = keys.filter(function (k) { return k in sm; });
          ks.forEach(function (k, i) { if (i > 0) per[s.label][k] = sm[k] - sm[ks[i - 1]]; });
        } else {
          keys.forEach(function (k) {
            if (s.op === "ratio") {
              var dv = den[s.label][k];
              if (dv) {
                var nv = (num[s.label][k] || 0) + (s.num_const || 0);
                per[s.label][k] = nv / dv * (s.scale || 100);
                cnt[s.label][k] = nv;
              }
            } else if (k in sum[s.label]) {
              per[s.label][k] = sum[s.label][k];
            }
          });
        }
      });
      function latest(m) {                 // most recent bucket that has a value
        for (var i = keys.length - 1; i >= 0; i--) if (m[keys[i]] != null) return keys[i];
        return null;
      }
      // The table's columns are calendar years. On a monthly question the values
      // fold back up (flows sum cleanly); on a yearly one the keys are already
      // years and this is a pass-through.
      function byYear(m) {
        var out = {};
        for (var k in m) { var y = k.slice(0, 4); out[y] = (out[y] || 0) + m[k]; }
        return out;
      }

      // Opt-in combined total ("combined": true), shown as a table row and a
      // trend line. Only the plain flow series are summed — ratio/delta series
      // are not additive, so they stay out of it. comb stays null when off.
      var flows = pct ? [] : q.series.filter(function (s) { return !s.op; });
      var comb = null;
      if (q.combined && flows.length > 1) {
        comb = {};
        flows.forEach(function (s) {
          for (var m2 in per[s.label]) comb[m2] = (comb[m2] || 0) + per[s.label][m2];
        });
      }

      var block = el("div", { "class": "block" });
      block.appendChild(el(sub ? "h3" : "h2", {}, el("span", { text: t(sub ? q.title : q.q, q.id) })));
      var note = t(q.note, "");
      if (note) block.appendChild(el("div", { "class": "caption", html: note }));

      // side-by-side summary table. percent cards: series | latest % | count.
      // flow cards: series | this year | all time.
      var table = el("table", { "class": "grid" });
      var hr = el("tr");
      hr.appendChild(el("th", { "class": "site", text: t("ui.tool") }));
      hr.appendChild(el("th", { "class": "num", text: pct ? t("ui.latest")
                                                          : t("ui.this_year") + " (" + cur + ")" }));
      hr.appendChild(el("th", { "class": "num total", text: pct ? t("ui.count") : t("ui.alltime") }));
      table.appendChild(el("thead", {}, hr));
      var tb = el("tbody");
      q.series.forEach(function (s) {
        var tr = el("tr");
        tr.appendChild(el("th", { "class": "site", text: s.label }));
        if (pct) {
          var ly = latest(per[s.label]);
          tr.appendChild(el("td", { "class": "num",
            text: ly != null ? (Math.round(per[s.label][ly] * 10) / 10) + "%" : "·" }));
          tr.appendChild(el("td", { "class": "num total" },
            fmt(ly != null && cnt[s.label][ly] != null ? Math.round(cnt[s.label][ly]) : null)));
        } else {
          // Yearly, and deliberately INCLUDING the current part-month, so the
          // all-time figure stays a live running total.
          var m = byYear(per[s.label]), allt = 0, any = false;
          for (var y in m) { allt += m[y]; any = true; }
          tr.appendChild(cell(m[cur] != null ? m[cur] : null));
          tr.appendChild(el("td", { "class": "num total" }, fmt(any ? allt : null)));
        }
        tb.appendChild(tr);
      });
      if (comb) {
        var cby = byYear(comb), callt = 0, cany = false;
        for (var cy in cby) { callt += cby[cy]; cany = true; }
        var gtr = el("tr", { "class": "grand" });
        gtr.appendChild(el("th", { "class": "site", text: t("ui.combined") }));
        gtr.appendChild(cell(cby[cur] != null ? cby[cur] : null));
        gtr.appendChild(el("td", { "class": "num total" }, fmt(cany ? callt : null)));
        tb.appendChild(gtr);
      }
      table.appendChild(tb);
      block.appendChild(el("div", { "class": "tablewrap" }, table));

      // trend: one line per series over time, plus a dashed combined line last
      // (dashed + neutral so it reads as a derived total, not another tool).
      var host = el("div", {});
      block.appendChild(host);
      // Monthly questions stop at the last COMPLETE month: the running month is
      // still filling, so plotting it would drag the right-hand edge down every
      // month. Yearly questions keep every bucket, as before.
      var xk = keys;
      if (monthly) {
        var n2 = new Date();
        var cutoff = new Date(Date.UTC(n2.getUTCFullYear(), n2.getUTCMonth() - 1, 1))
                       .toISOString().slice(0, 7);
        xk = keys.filter(function (k) { return k <= cutoff; });
      }
      var xs = xk.map(function (k) {
        return Date.parse(k + (monthly ? "-01" : "-01-01") + "T00:00:00Z") / 1000;
      });
      var data = [xs], series = [{ value: function (u, v) { return periodText(v, monthly ? "month" : "year"); } }];
      // On a monthly line, a gap INSIDE a series' active span means the tool
      // simply did not run that month, so it plots as 0 and the line stays
      // unbroken. Gaps before it started (or after it stopped) stay null — that
      // is absence of data, not a month of no work.
      function line(m) {
        var first = null, last = null;
        xk.forEach(function (k) { if (m[k] != null) { if (first == null) first = k; last = k; } });
        return xk.map(function (k) {
          if (m[k] != null) return m[k];
          return (monthly && first != null && k > first && k < last) ? 0 : null;
        });
      }
      // Points off on monthly: ~120 dots on an 800px canvas smear into a blob.
      var pt = { show: !monthly, size: 4 };
      q.series.forEach(function (s, i) {
        data.push(line(per[s.label]));
        series.push({ label: s.label, stroke: PALETTE[i % PALETTE.length], width: 1.8,
                      points: pt });
      });
      if (comb) {
        data.push(line(comb));
        series.push({ label: t("ui.combined"), stroke: "#555", width: 2.2, dash: [6, 3],
                      points: pt });
      }
      var w = host.clientWidth || result.clientWidth || 800;
      var u = new uPlot({ width: w, height: 300, scales: { x: { time: true } }, tzDate: utcDate, series: series,
                          axes: [ {}, { size: 60, values: function (u, v) {
                            return v.map(pct ? function (x) { return x + "%"; } : abbrev); } } ] },
                        data, host);
      window.addEventListener("resize", function () {
        u.setSize({ width: host.clientWidth || w, height: 300 });
      });
      result.appendChild(block);
      // This card's totals, for a question-level summary box: its All combined
      // row if it has one, else its plain flow series added up.
      var tsum = comb;
      if (!tsum) {
        tsum = {};
        flows.forEach(function (s) {
          for (var k in per[s.label]) tsum[k] = (tsum[k] || 0) + per[s.label][k];
        });
      }
      var tby = byYear(tsum), tall = 0, tany = false;
      for (var ty in tby) { tall += tby[ty]; tany = true; }
      return { cur: tby[cur] != null ? tby[cur] : null, all: tany ? tall : null };
    }).catch(function (e) { status.textContent = "" + e; return {}; });
  }

  // --- Analysis: daily stacked bars joined to a wiki x day heatmap ------------
  // A question or section with "view":"share_bars" (analysis.json): one 100%
  // stacked bar per year. q.groups = [{label, metrics}] of one q.source; a group's
  // value is the sum of its metrics and each bar shows every group's share of the
  // groups' total. Gauge data, so a year uses ONE snapshot: the latest month in
  // that year in which EVERY listed metric has a value (two halves of a snapshot
  // that landed in different months are never mixed). A year with no such month
  // is left out, not drawn as 0. Groups stack bottom -> top in question order,
  // coloured with DH_SHADES in that order (no source-specific code here).
  var SB_DARK = { 0: 1, 1: 1, 4: 1 };      // DH_SHADES indexes that take white text
  function renderShareBars(result, q, status, sub) {
    var mets = [];
    q.groups.forEach(function (g) {
      g.metrics.forEach(function (m) { if (mets.indexOf(m) < 0) mets.push(m); });
    });
    var qs = "&entity=_all&grain=month&from=2000-01-01";
    var pf = new Intl.NumberFormat(TSS.lang || "en",
      { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    return Promise.all(mets.map(function (m) {
      return api("/series?source=" + encodeURIComponent(q.source) +
                 "&metric=" + encodeURIComponent(m) + qs);
    })).then(function (ds) {
      status.textContent = "";
      var V = {}, months = {};               // V[metric]["YYYY-MM"] = value
      ds.forEach(function (d, i) {
        var o = V[mets[i]] = {};
        (d.points || []).forEach(function (p) {
          if (p.value != null) { o[p.bucket.slice(0, 7)] = p.value; months[p.bucket.slice(0, 7)] = 1; }
        });
      });
      var pick = {};                          // year -> its snapshot month (later wins)
      Object.keys(months).sort().forEach(function (k) {
        if (mets.every(function (m) { return V[m][k] != null; })) pick[k.slice(0, 4)] = k;
      });
      var bars = Object.keys(pick).sort().map(function (y) {
        var k = pick[y];
        var vals = q.groups.map(function (g) {
          return g.metrics.reduce(function (a, m) { return a + V[m][k]; }, 0);
        });
        return { year: y, month: k, vals: vals,
                 total: vals.reduce(function (a, b) { return a + b; }, 0) };
      });

      var block = el("div", { "class": "block dh sb" });
      block.appendChild(el(sub ? "h3" : "h2", {}, el("span", { text: t(sub ? q.title : q.q, q.id) })));
      var note = t(q.note || "", "");
      if (note) block.appendChild(el("div", { "class": "caption", html: note }));
      result.appendChild(block);
      if (!bars.length) { block.appendChild(el("div", { "class": "muted", text: t("ui.no_data") })); return {}; }

      function shade(i) { return DH_SHADES[i % DH_SHADES.length]; }
      var leg = el("div", { "class": "dhlegend" });
      q.groups.slice().reverse().forEach(function (g, ri) {   // top of the stack first
        var i = q.groups.length - 1 - ri;
        leg.appendChild(el("span", { "class": "sw" },
          el("i", { style: "background:" + shade(i) }), t(g.label, g.label)));
      });
      block.appendChild(leg);

      var cols = "var(--dhlab) repeat(" + bars.length + ", minmax(0, 1fr))";
      function row(cls) {
        var r = el("div", { "class": "dhrow " + cls });
        r.style.gridTemplateColumns = cols;
        return r;
      }
      var br = row("dhbars");
      var axis = el("div", { "class": "dhaxis" });
      var grid = el("div", { "class": "dhgridlines" });
      grid.style.gridColumn = "2 / -1";
      for (var v = 0; v <= 100; v += 25) {
        axis.appendChild(el("span", { style: "bottom:" + v + "%", text: v + "%" }));
        grid.appendChild(el("i", { style: "bottom:" + v + "%" }));
      }
      br.appendChild(axis);
      br.appendChild(grid);
      var yr = row("sbyears");
      yr.appendChild(el("div", {}));
      bars.forEach(function (b, bi) {
        var bar = el("div", { "class": "dhbar" });
        bar.style.gridColumn = String(bi + 2);
        var tip = [[t("ui.sb.snapshot"), new Date(b.month + "-01T00:00:00Z").toLocaleDateString(
                      TSS.lang || "en", { year: "numeric", month: "short", timeZone: "UTC" })]];
        b.vals.forEach(function (val, i) {   // bottom -> top
          var p = b.total ? val / b.total * 100 : 0;
          var seg = el("i", { style: "height:" + p + "%;background:" + shade(i) +
                                     ";color:" + (SB_DARK[i % DH_SHADES.length] ? "#fff" : "#202122") },
                       p >= 5 ? pf.format(p) + "%" : null);
          bar.appendChild(seg);
        });
        q.groups.slice().reverse().forEach(function (g, ri) {
          var i = q.groups.length - 1 - ri;
          tip.push([t(g.label, g.label), pf.format(b.total ? b.vals[i] / b.total * 100 : 0) +
                    "%  (" + fmt(b.vals[i]) + ")"]);
        });
        tip.push([t("ui.sb.total"), fmt(b.total)]);
        dhTipBind(bar, function () { return tip; });
        br.appendChild(bar);
        var yl = el("div", { "class": "sbyear", text: b.year });
        yl.style.gridColumn = String(bi + 2);
        yr.appendChild(yl);
      });
      block.appendChild(br);
      block.appendChild(yr);
      return {};
    });
  }

  // A question with "view":"daily_heatmap" (analysis.json). One source's flow
  // metrics, day grain, from /grid (one call per metric): the combined `all` row
  // drives the bars, the per-wiki rows drive the heatmap. Bars and heatmap share
  // one CSS grid column template, so every heatmap column sits exactly under its
  // bar at any width. Metric colours go dark -> light in the question's metric
  // order (no source-specific code here).
  var DH_SHADES = ["#0b5cbf", "#3a8ee6", "#7cb3ef", "#bcd7f6", "#08306b", "#9ecae1"];
  // Heat ramp (fraction of the log scale -> colour). Mid blue sits at 0.75
  // (1,000 on a 0-10,000 scale) so typical wiki-days stay light.
  var DH_HEAT = [[0, [232, 241, 252]], [0.45, [170, 204, 240]], [0.75, [74, 144, 226]], [1, [8, 48, 107]]];

  function isoDay(d) { return d.toISOString().slice(0, 10); }
  function addDays(iso, n) {
    var d = new Date(iso + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() + n);
    return isoDay(d);
  }
  function dayCount(a, b) {                // inclusive number of days a..b
    return Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 864e5) + 1;
  }
  function validDay(s) {
    return /^\d{4}-\d{2}-\d{2}$/.test(s || "") && !isNaN(Date.parse(s + "T00:00:00Z"));
  }
  function dhShade(q, slug) { return DH_SHADES[q.metrics.indexOf(slug) % DH_SHADES.length]; }
  function dhMetrics(q) {                  // every link type, in question order
    return q.metrics.slice();
  }
  // The window shown: default = the last N complete days (computed, never
  // hard-coded); never past today; From after To is swapped; longer than
  // max_days keeps the max_days ending on To (capped=true -> a notice).
  function dhRange(q) {
    var today = isoDay(new Date());
    var defTo = addDays(today, -1);
    var to = validDay(state.to) ? state.to : defTo;
    if (to > today) to = today;
    var from = validDay(state.from) ? state.from : addDays(to, -((q.default_days || 30) - 1));
    if (from > to) { var x = from; from = to; to = x; }
    var max = q.max_days || 90, capped = false;
    if (dayCount(from, to) > max) { from = addDays(to, -(max - 1)); capped = true; }
    return { from: from, to: to, capped: capped, max: max };
  }
  function dhDayLabel(d) {
    return new Date(d + "T00:00:00Z").toLocaleDateString(TSS.lang || "en",
      { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "UTC" });
  }
  // Dotted-outline sort triangles: the rank sort the name sort will return to.
  var DH_TRI_DOWN = '<svg width="13" height="10" viewBox="0 0 13 10" aria-hidden="true"><path d="M1 1h11L6.5 9z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-dasharray="0.01 2.1"/></svg>';
  var DH_TRI_UP = '<svg width="13" height="10" viewBox="0 0 13 10" aria-hidden="true"><path d="M1 9h11L6.5 1z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-dasharray="0.01 2.1"/></svg>';
  // Tooltip Wiki lines: the code, then (if known) the full name under it in
  // the value column, so the two line up on the left.
  function dhTipWiki(code) {
    var n = wikiNames && wikiNames[code];
    return [[t("ui.site"), code]].concat(n && n !== code ? [["", n, "sub"]] : []);
  }
  // Tooltip date, e.g. "Nov 05, 2026".
  function dhTipDay(d) {
    return new Date(d + "T00:00:00Z").toLocaleDateString(TSS.lang || "en",
      { year: "numeric", month: "short", day: "2-digit", timeZone: "UTC" });
  }
  // One shared tooltip for the Link Edits card, in two styles:
  //  - data (bars, heatmap cells): a light card of label/value rows;
  //  - info (sort row, tabs, controls, buttons): a line of light text on dark.
  // Shown after a short delay (the native title tooltip waits ~1 s).
  // getRows(target) returns the rows for the element under the pointer, or null.
  // Moving between elements while the card is up updates it at once.
  var dhTipEl = null, dhTipTimer = null, dhTipKey = null;
  function dhTipHide() {
    clearTimeout(dhTipTimer); dhTipKey = null;
    if (dhTipEl) dhTipEl.style.display = "none";
  }
  window.addEventListener("scroll", dhTipHide, { passive: true });
  function dhTipBind(node, getRows, delay, info) {
    function place(ev) {
      var r = dhTipEl.getBoundingClientRect(), pad = 14;
      var x = ev.clientX + pad, y = ev.clientY + pad;
      if (x + r.width > window.innerWidth - 8) x = ev.clientX - pad - r.width;
      if (y + r.height > window.innerHeight - 8) y = ev.clientY - pad - r.height;
      dhTipEl.style.left = Math.max(8, x) + "px";
      dhTipEl.style.top = Math.max(8, y) + "px";
    }
    function show(rows, ev) {
      if (!dhTipEl) { dhTipEl = el("div", { "class": "dhtip", role: "tooltip" }); document.body.appendChild(dhTipEl); }
      dhTipEl.textContent = "";
      dhTipEl.className = "dhtip" + (info ? " info" : "");
      rows.forEach(function (rw) {
        if (rw.length === 0) { dhTipEl.appendChild(el("span", { "class": "sep" })); return; }   // [] = hairline
        if (rw.length === 1) { dhTipEl.appendChild(el("span", { "class": "h", text: rw[0] })); return; }
        dhTipEl.appendChild(el("span", { "class": "k", text: rw[0] }));
        dhTipEl.appendChild(el("span", { "class": "v" + (rw[2] ? " " + rw[2] : ""), text: rw[1] }));   // rw[2]: extra class
      });
      dhTipEl.style.display = "grid";
      place(ev);
    }
    node.addEventListener("mousemove", function (ev) {
      if (ev.dhTipDone) return;            // an inner element's tooltip already handled it
      var rows = getRows(ev.target);
      if (!rows) { dhTipHide(); return; }
      ev.dhTipDone = true;
      var key = rows.map(function (rw) { return rw.join("\u0001"); }).join("\u0002");
      var up = dhTipEl && dhTipEl.style.display === "grid";
      if (key === dhTipKey) { if (up) place(ev); return; }
      dhTipKey = key; clearTimeout(dhTipTimer);
      if (up) show(rows, ev);
      else dhTipTimer = setTimeout(function () { show(rows, ev); }, delay || 80);
    });
    node.addEventListener("mouseleave", dhTipHide);
  }
  // Informational hint (one line of text) on a control; text may be a function.
  function dhHint(node, text) {
    dhTipBind(node, function () {
      var s = typeof text === "function" ? text() : text;
      return s ? [[s]] : null;
    }, 200, true);
    return node;
  }
  // A small copy-to-clipboard icon button; getText() builds the text at click time.
  var DH_COPY_SVG = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">' +
    '<rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5V4A1.5 1.5 0 0 0 9 2.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5"/></svg>';
  var DH_OK_SVG = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M3 8.5l3.2 3.2L13 5"/></svg>';
  function dhCopyBtn(getText, tipKey) {
    var done = false, tip = t(tipKey) + "\n" + t("ui.dh.copy_how");
    var b = el("button", { type: "button", "class": "dhcopy", "aria-label": t(tipKey), html: DH_COPY_SVG });
    function ok() {
      done = true; b.innerHTML = DH_OK_SVG; b.classList.add("ok"); dhTipHide();
      setTimeout(function () { done = false; b.innerHTML = DH_COPY_SVG; b.classList.remove("ok"); }, 1500);
    }
    b.addEventListener("click", function () {
      var text = getText();
      if (navigator.clipboard && window.isSecureContext) {
        navigator.clipboard.writeText(text).then(ok, function () { fallback(text); });
      } else fallback(text);
    });
    function fallback(text) {
      var ta = el("textarea", { style: "position:fixed;top:-1000px;opacity:0" });
      ta.value = text; document.body.appendChild(ta); ta.select();
      try { if (document.execCommand("copy")) ok(); } catch (e) { /* nothing to copy into */ }
      ta.remove();
    }
    return dhHint(b, function () { return done ? t("ui.dh.copied") : tip; });
  }
  function dhTsv(rows) {
    return rows.map(function (r) {
      return r.map(function (v) { return v == null ? "" : String(v).replace(/[\t\n]/g, " "); }).join("\t");
    }).join("\n") + "\n";
  }
  function niceStep(max, target) {
    var raw = max / target, p = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / p;
    return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
  }
  function heatColor(v, top) {             // log scale 0..top onto DH_HEAT
    var f = Math.min(1, Math.log10(v + 1) / Math.log10(top + 1)), i = 1;
    while (i < DH_HEAT.length - 1 && f > DH_HEAT[i][0]) i++;
    var a = DH_HEAT[i - 1], b = DH_HEAT[i], k = (f - a[0]) / (b[0] - a[0]);
    return "rgb(" + [0, 1, 2].map(function (j) {
      return Math.round(a[1][j] + (b[1][j] - a[1][j]) * k);
    }).join(",") + ")";
  }

  // WIKI picker text for a dbname: "English Wikipedia (enwiki)", or just the
  // dbname when there's no name for it. dhWikiCode reads one back: the "(code)"
  // at the end, a bare dbname, or an exact full name (any case).
  function dhWikiOption(c) {
    var n = wikiNames && wikiNames[c];
    return n ? n + " (" + c + ")" : c;
  }
  function dhWikiCode(text, codes) {
    var s = (text || "").trim(), lo = s.toLowerCase();
    if (!s) return "";
    var m = s.match(/\(([^()]+)\)\s*$/);
    if (m && codes.indexOf(m[1]) >= 0) return m[1];
    if (codes.indexOf(lo) >= 0) return lo;
    for (var i = 0; i < codes.length; i++) {
      var n = wikiNames && wikiNames[codes[i]];
      if (n && n.toLowerCase() === lo) return codes[i];
    }
    return "";
  }

  function renderDailyControls(f, q) {
    var rg = dhRange(q), today = isoDay(new Date());
    // Editing either date pins BOTH to what the inputs show, so the range is
    // exactly From..To (an unpinned From would otherwise follow To back N days),
    // and the Last N days preset is no longer the active choice.
    var inputs = {};
    function dateInput(val, key) {
      var inp = el("input", { type: "date", value: val, max: today });
      inp.addEventListener("change", function () {
        state.from = inputs.from.value || rg.from;
        state.to = inputs.to.value || rg.to;
        lastN.classList.remove("on");
      });
      inputs[key] = inp;
      return inp;
    }
    var isDefault = !state.from && !state.to;
    var lastN = el("button", { type: "button", "class": "preset" + (isDefault ? " on" : ""),
      on: { click: function () { state.from = ""; state.to = ""; renderControls(); run(); } } },
      t("ui.dh.lastn").replace("%d", q.default_days || 30));
    // DATE RANGE, not PERIOD: this view is always daily and doesn't touch the
    // shared Daily/Monthly/Yearly grain used by the activity and inventory pages
    f.appendChild(field("ui.dh.daterange", el("div", { "class": "dhperiod" },
      el("span", { "class": "dhrange" },
        el("span", { "class": "muted", text: t("ui.dh.from") }), dateInput(rg.from, "from"),
        el("span", { "class": "muted", text: t("ui.dh.to") }), dateInput(rg.to, "to"),
        lastN))));

    // WIKI: a type-ahead picker (wiki names and dbnames) plus Show All Wikis.
    // Picking a wiki shows just that wiki and unticks the box; ticking the box
    // goes back to all wikis combined (the picked wiki is kept for unticking).
    var dl = el("datalist", { id: "dhwikilist" });
    var winp = el("input", { type: "text", "class": "dhwikipick", list: "dhwikilist",
      placeholder: t("ui.dh.pick_wiki"), autocomplete: "off",
      value: state.dwiki ? dhWikiOption(state.dwiki) : "" });
    var codes = [];
    Promise.all([api("/sources/" + encodeURIComponent(q.source) + "/entities"), loadWikiNames()])
      .then(function (res) {
        codes = (res[0] || []).filter(Boolean);
        if (state.dwiki) winp.value = dhWikiOption(state.dwiki);
        codes.map(function (c) { return dhWikiOption(c); })
          .sort(function (a, b) { return a.localeCompare(b); })
          .forEach(function (v) { dl.appendChild(el("option", { value: v })); });
      }).catch(function () {});
    function pickWiki() {
      var c = dhWikiCode(winp.value, codes);
      if (!c) { winp.value = state.dwiki ? dhWikiOption(state.dwiki) : ""; return; }
      winp.value = dhWikiOption(c);
      if (c === state.dwiki && !state.dall) return;
      state.dwiki = c; state.dall = false; allchk.checked = false;
      run();
    }
    winp.addEventListener("change", pickWiki);
    winp.addEventListener("keydown", function (ev) { if (ev.key === "Enter") { ev.preventDefault(); pickWiki(); } });
    winp.addEventListener("focus", function () { winp.select(); });
    var allchk = el("input", { type: "checkbox", id: "dhallwikis" });
    allchk.checked = state.dall || !state.dwiki;
    allchk.addEventListener("change", function () {
      if (!allchk.checked && !state.dwiki) {        // nothing picked yet: pick first
        winp.focus(); return;
      }
      state.dall = allchk.checked;
      run();
    });
    f.appendChild(field("ui.wiki", el("div", { "class": "dhwiki-ctl" },
      winp, dl,
      dhHint(el("span", { "class": "chk" }, allchk,
        el("label", { "for": "dhallwikis", text: t("ui.dh.all_wikis") })), t("ui.dh.tip.all_wikis")))));

    // Stacking only means something on the Total tab (one segment per link
    // type); a single-type tab has one series, so the box greys out there.
    var stk = el("input", { type: "checkbox", id: "dhstacked" });
    stk.checked = state.stacked;
    if (state.tab !== "total" && state.tab !== "data") stk.disabled = true;
    stk.addEventListener("change", function () { state.stacked = stk.checked; });
    f.appendChild(field("ui.display", el("span", { "class": "radios" },
      // one chart type only, so a plain label instead of a lone radio button
      el("em", { "class": "dhkind", text: t("ui.dh.bar") }),
      dhHint(el("span", { "class": "chk" }, stk,
        el("label", { "for": "dhstacked", text: t("ui.dh.stacked") })),
        t(stk.disabled ? "ui.dh.tip.stacked_off" : "ui.dh.tip.stacked")))));

  }

  function renderDailyHeatmap(result, q, status) {
    var rg = dhRange(q), mets = dhMetrics(q);
    var days = [], pos = {};
    for (var d = rg.from; d <= rg.to; d = addDays(d, 1)) { pos[d] = days.length; days.push(d); }
    var qs = "&grain=day&from=" + rg.from + "&to=" + rg.to;
    Promise.all(mets.map(function (m) {
      return api("/grid?source=" + encodeURIComponent(q.source) +
                 "&metric=" + encodeURIComponent(m) + qs);
    })).then(function (grids) {
      status.textContent = "";
      // /grid OMITS days with no data, so put every metric on the full calendar:
      // a missing day stays null (a gap), never 0.
      var M = {};
      grids.forEach(function (g, gi) {
        var idx = g.buckets.map(function (b) { return pos[b.slice(0, 10)]; });
        function align(vals) {
          var out = days.map(function () { return null; });
          (vals || []).forEach(function (v, i) {
            if (idx[i] != null && v != null) out[idx[i]] = v;
          });
          return out;
        }
        var rows = {};
        g.rows.forEach(function (r) { rows[r.entity] = align(r.values); });
        M[mets[gi]] = { all: align(g.all), rows: rows };
      });
      function sumOf(arrays) {             // per day; null only if every input is null
        return days.map(function (_d, i) {
          var s = null;
          arrays.forEach(function (a) { if (a && a[i] != null) s = (s || 0) + a[i]; });
          return s;
        });
      }
      // One wiki (Show All Wikis unticked): the bars, bar tooltips and daily
      // totals use that wiki's row instead of the all-wikis row.
      var one = (!state.dall && state.dwiki) ? state.dwiki : null;
      var none = days.map(function () { return null; });
      function comb(m) { return one ? (M[m].rows[one] || none) : M[m].all; }
      function oneName() { return (wikiNames && wikiNames[one]) || one; }
      var block = el("div", { "class": "block dh" });
      result.appendChild(block);

      // Redraw in place: sorting, tabs and Show all rebuild the card, which would
      // briefly empty it and let the page jump. Hold its height and the scroll
      // position while rebuilding, then let the height follow the new content.
      loadWikiNames();
      function draw() {
        var sx = window.scrollX, sy = window.scrollY;
        dhTipHide();
        block.style.minHeight = block.offsetHeight + "px";
        drawCard();
        block.style.minHeight = "";
        window.scrollTo(sx, sy);
      }
      function drawCard() {
        if (state.tab !== "total" && state.tab !== "data" && mets.indexOf(state.tab) < 0)
          state.tab = "total";
        writeUrl();
        block.innerHTML = "";
        var title = t(q.title, t(q.q, q.id));
        title = t("ui.dh.title_for", "%s for %w").replace("%s", title)
          .replace("%w", one ? oneName() : t("ui.dh.all_wikis_name", "All Wikis"));
        block.appendChild(el("h2", {}, el("span", { text: title })));
        // one wiki shown: the note's ".one" variant if there is one (%w = its
        // name, %c = its code); both are escaped, as the note is set as HTML
        var esc = function (s) { return String(s).replace(/[&<>"']/g, function (c) { return "&#" + c.charCodeAt(0) + ";"; }); };
        var note = one ? t(q.note + ".one", t(q.note, ""))
                           .replace(/%w/g, function () { return esc(oneName()); })
                           .replace(/%c/g, function () { return esc(one); })
                       : t(q.note, "");
        if (note) block.appendChild(el("div", { "class": "caption", html: note }));
        if (rg.capped)
          block.appendChild(el("div", { "class": "caveat",
            text: t("ui.dh.capped").replace(/%d/g, rg.max) }));

        // tabs: Total, one per link type, Data
        var tabs = el("div", { "class": "dhtabs" });
        [{ v: "total", label: t("ui.dh.tab.total") }]
          .concat(mets.map(function (m) { return { v: m, label: metLabel(q.source, { slug: m }) }; }))
          .concat([{ v: "data", label: t("ui.dh.tab.data") }])
          .forEach(function (o) {
            tabs.appendChild(dhHint(el("button", { type: "button",
              "class": "dhtab" + (state.tab === o.v ? " on" : ""),
              on: { click: function () {
                state.tab = o.v; renderControls(); draw();
              } } }, o.label),
              o.v === "total" || o.v === "data" ? t("ui.dh.tip." + o.v)
                : t("ui.dh.tip.metric." + o.v, t("ui.dh.tip.metric").replace("%s", o.label))));
          });
        block.appendChild(tabs);

        // what's on screen: Total = every link type; a link-type tab = just that one
        var shown = (state.tab === "total" || state.tab === "data") ? mets : [state.tab];
        var ents = {};
        shown.forEach(function (m) { Object.keys(M[m].rows).forEach(function (e) { ents[e] = 1; }); });
        var heat = Object.keys(ents).map(function (e) {
          return { entity: e, values: sumOf(shown.map(function (m) { return M[m].rows[e]; })) };
        });
        if (state.tab === "data") { drawData(heat); return; }
        drawChart(shown, heat);
      }

      // --- the joined bar chart + heatmap ---
      function drawChart(shown, heat) {
        var stacked = state.tab === "total" && state.stacked && shown.length > 1;
        // bar layers, bottom -> top: the lightest table at the bottom, so the
        // darkest (first in the question) sits on top, as in the design.
        var layers = stacked
          ? shown.slice().reverse().map(function (m) {
              return { label: metLabel(q.source, { slug: m }), color: dhShade(q, m), vals: comb(m) };
            })
          : [{ label: state.tab === "total" ? t("ui.dh.tab.total") : metLabel(q.source, { slug: shown[0] }),
               color: state.tab === "total" ? DH_SHADES[0] : dhShade(q, shown[0]),
               vals: sumOf(shown.map(function (m) { return comb(m); })) }];
        var totals = sumOf(layers.map(function (l) { return l.vals; }));

        // legend (what the bar colours mean)
        var leg = el("div", { "class": "dhlegend" },
          el("span", { "class": "muted", text: t("ui.dh.legend") }));
        layers.slice().reverse().forEach(function (l) {
          leg.appendChild(el("span", { "class": "sw" },
            el("i", { style: "background:" + l.color }), l.label));
        });
        block.appendChild(leg);

        var n = days.length;
        // label column, one column per day, then the Total column (date-range
        // total per wiki; empty in the date and bar rows so the days stay aligned)
        var cols = "var(--dhlab) repeat(" + n + ", minmax(0, 1fr)) var(--dhtot)";
        function row(cls) {
          var r = el("div", { "class": "dhrow " + cls });
          r.style.gridTemplateColumns = cols;
          return r;
        }
        var wrap = el("div", { "class": "dhwrap" });
        var main = el("div", { "class": "dhmain" });
        wrap.appendChild(main);
        block.appendChild(wrap);

        // 1. angled date labels ABOVE the bars, thinned to every k-th day when
        // columns are too narrow for each to have its own (~16px at 45°).
        var labW = parseFloat(getComputedStyle(block).getPropertyValue("--dhlab")) || 130;
        var totW = parseFloat(getComputedStyle(block).getPropertyValue("--dhtot")) || 64;
        var colW = ((main.clientWidth || 800) - labW - totW) / n;
        var every = Math.max(1, Math.ceil(16 / Math.max(colW, 1)));
        var dr = row("dhdates");
        dr.appendChild(el("div", {}));
        days.forEach(function (dd, i) {
          dr.appendChild(el("div", { "class": "dhdate" },
            (i % every === 0) ? el("span", { text: dhDayLabel(dd) }) : null));
        });
        main.appendChild(dr);

        // 2. bars, y axis in the label column, gridlines behind
        var max = 0;
        totals.forEach(function (v) { if (v != null && v > max) max = v; });
        var step = max > 0 ? niceStep(max, 4) : 1, top = max > 0 ? Math.ceil(max / step) * step : 1;
        var br = row("dhbars");
        var axis = el("div", { "class": "dhaxis" });
        var grid = el("div", { "class": "dhgridlines" });
        grid.style.gridColumn = "2 / span " + n;
        for (var v = 0; v <= top + step / 2; v += step) {
          var pct = (v / top * 100) + "%";
          axis.appendChild(el("span", { style: "bottom:" + pct, text: abbrev(v) }));
          grid.appendChild(el("i", { style: "bottom:" + pct }));
        }
        br.appendChild(axis);
        br.appendChild(grid);
        days.forEach(function (dd, i) {
          var bar = el("div", { "class": "dhbar" });
          bar.style.gridColumn = String(i + 2);
          layers.forEach(function (l) {      // bottom -> top
            var val = l.vals[i];
            if (val != null && val > 0) bar.appendChild(el("i", { style: "height:" +
              (val / top * 100) + "%;background:" + l.color }));
          });
          // Tooltip rows: Wiki (one wiki: its code and name, as in the heatmap
          // tooltip; else "All Wikis"), Day,
          // the bar's total, then each link type in legend order (on the Total
          // tab, stacked or not).
          var tip = (one ? dhTipWiki(one) : [[t("ui.site"), t("ui.dh.all_wikis_name", "All Wikis")]]).concat([[t("ui.dh.day"), dhTipDay(dd)],
                     [state.tab === "total" ? t("ui.dh.tab.total") : layers[0].label,
                      totals[i] == null ? t("ui.no_data") : fmt(totals[i])]]);
          if (state.tab === "total" && shown.length > 1) tip.push([]);
          if (state.tab === "total" && shown.length > 1) shown.forEach(function (m) {
            var v = comb(m)[i];
            tip.push([metLabel(q.source, { slug: m }), v == null ? "·" : fmt(v)]);
          });
          dhTipBind(bar, function () { return tip; });
          br.appendChild(bar);
        });
        main.appendChild(br);

        // 3. Row order. Two layers:
        //  - the RANK sort (a day, or Total; state.hsort/hdir) always picks which
        //    wikis are shown: with the top-N limit on, the top N that day (or
        //    over the range) when highest first, or the lowest N when lowest
        //    first (wikis with no data come after every wiki with a value, so
        //    they only fill in when fewer than N have one);
        //  - the NAME sort (state.hname: "az", "za" or "" = off) only reorders
        //    the rows shown. Off, rows follow the rank sort.
        // Default rank sort ("", or a day outside the range): Total, i.e. each
        // wiki's total for the dates shown, highest first.
        var sk = state.hsort || "total";
        if (sk !== "total" && pos[sk] == null) { state.hsort = ""; state.hdir = -1; sk = "total"; }
        var byTot = sk === "total";
        var col = byTot ? null : pos[sk];
        var N = q.top_n || 25;
        function key(r) { return byTot ? rowTotal(r.values) : r.values[col]; }
        var lowest = state.hdir === 1;
        function byRank(a, b) {
          var av = key(a), bv = key(b);
          if (lowest) {
            if (av == null || bv == null) return (av == null) - (bv == null) || (a.entity < b.entity ? -1 : 1);
            return (av - bv) || (a.entity < b.entity ? -1 : 1);
          }
          return ((bv == null ? -1 : bv) - (av == null ? -1 : av)) || (a.entity < b.entity ? -1 : 1);
        }
        var pick = heat.slice().sort(byRank);
        var limited = !state.hall && pick.length > N;
        var rows = limited ? pick.slice(0, N) : pick;
        if (one && limited && !rows.some(function (r) { return r.entity === one; }))
          rows = rows.concat(pick.filter(function (r) { return r.entity === one; }));
        var hname = state.hname;
        rows.sort(hname
          ? function (a, b) { return (a.entity < b.entity ? -1 : 1) * (hname === "za" ? -1 : 1); }
          : byRank);
        // With every wiki shown and the name sort on, the rank sort has no
        // effect for now: its marker is a dotted outline, showing the order the
        // name sort's third click ("none") returns to.
        var rankIdle = !!hname && !limited;
        var rankName = byTot ? t("ui.dh.tip.by_total") : dhTipDay(sk);

        // 4. the sort row: Wiki (A->Z, Z->A, off) + one cell per day + Total.
        // Clicking a day or Total makes it the rank sort and turns the name sort
        // off; clicking the current one again (name sort off) flips direction.
        function rankClick(key2) {
          return function () {
            if (key2 !== sk) state.hdir = -1;              // a new rank sort: highest first
            else if (!state.hname) state.hdir = -state.hdir;  // same one again: flip
            state.hname = "";
            state.hsort = key2 === "total" ? "" : key2;   // "" = the default (Total)
            draw();
          };
        }
        function marker(dir) {
          if (rankIdle) return el("span", { "class": "tri idle", html: dir === -1 ? DH_TRI_DOWN : DH_TRI_UP });
          return el("span", { "class": "tri", text: dir === -1 ? "▼" : "▲" });
        }
        var sr = row("dhsort");
        sr.appendChild(dhHint(el("button", { type: "button",
          "class": "dhname" + (hname ? " on" : ""),
          on: { click: function () {
            state.hname = hname === "" ? "az" : hname === "az" ? "za" : "";
            draw();
          } } }, t("ui.site") + (hname === "az" ? " ▲" : hname === "za" ? " ▼" : "")),
          hname === "" ? t("ui.dh.tip.name_az") : hname === "az" ? t("ui.dh.tip.name_za")
            : t("ui.dh.tip.name_off").replace("%s", rankName)));
        days.forEach(function (dd, i) {
          var on = col === i;
          sr.appendChild(dhHint(el("button", { type: "button",
            "class": "dhsortcell" + (on ? " on" + (rankIdle ? " idle" : "") : ""),
            on: { click: rankClick(dd) } }, on ? marker(state.hdir) : null),
            t(on && (hname ? state.hdir === 1 : state.hdir === -1) ? "ui.dh.tip.day_asc" : "ui.dh.tip.day_desc").replace("%s", dhTipDay(dd))));
        });
        sr.appendChild(dhHint(el("button", { type: "button", "class": "dhtotsort" + (byTot ? " on" + (rankIdle ? " idle" : "") : ""),
          on: { click: rankClick("total") } },
          t("ui.total"), byTot ? " " : null, byTot ? marker(state.hdir) : null),
          t(byTot && (hname ? state.hdir === 1 : state.hdir === -1) ? "ui.dh.tip.tot_asc" : "ui.dh.tip.tot_desc")));
        main.appendChild(sr);

        var hmax = 0;
        heat.forEach(function (r) { r.values.forEach(function (x) { if (x != null && x > hmax) hmax = x; }); });
        // Colour scale top: the question's heat_max (values at or above it are the
        // darkest colour), else the next power of ten above the busiest wiki-day.
        var htop = q.heat_max > 0 ? q.heat_max
                 : Math.pow(10, Math.max(1, Math.ceil(Math.log10(hmax + 1))));
        var hclip = hmax >= htop;
        var hm = el("div", { "class": "dhheat" });
        rows.forEach(function (r) {
          var hr = row("dhhrow" + (r.entity === one ? " sel" : ""));
          hr.appendChild(dhHint(el("div", { "class": "dhwiki", text: r.entity }), function () {
            return (wikiNames && wikiNames[r.entity]) || r.entity;   // full name; code if unknown
          }));
          r.values.forEach(function (x, i) {
            hr.appendChild(el("div", { "class": "dhcell", "data-e": r.entity, "data-i": i,
              style: x == null ? null : "background:" + heatColor(x, htop) }));
          });
          var rt = rowTotal(r.values);
          hr.appendChild(el("div", { "class": "dhtot" + (rt == null ? " muted" : ""),
            text: rt == null ? "·" : fmt(rt) }));
          hm.appendChild(hr);
        });
        // Cell tooltip: Wiki, Day, the cell's value, then (Total tab) each link type.
        var byEnt = {};
        heat.forEach(function (r) { byEnt[r.entity] = r.values; });
        dhTipBind(hm, function (tg) {
          var c = tg.closest && tg.closest(".dhcell");
          if (!c) return null;
          var e = c.getAttribute("data-e"), i = +c.getAttribute("data-i"), x = byEnt[e][i];
          var tip = dhTipWiki(e).concat([[t("ui.dh.day"), dhTipDay(days[i])],
                     [state.tab === "total" ? t("ui.dh.tab.total") : layers[0].label,
                      x == null ? t("ui.no_data") : fmt(x)]]);
          if (state.tab === "total" && shown.length > 1) tip.push([]);
          if (state.tab === "total" && shown.length > 1) shown.forEach(function (m) {
            var v = M[m].rows[e] ? M[m].rows[e][i] : null;
            tip.push([metLabel(q.source, { slug: m }), v == null ? "·" : fmt(v)]);
          });
          return tip;
        });
        main.appendChild(hm);
        if (pick.length > N) {
          main.appendChild(el("div", { "class": "dhmore" },
            el("button", { type: "button", "class": "expand", on: { click: function () {
              state.hall = !state.hall; draw();
            } } }, state.hall ? t("ui.dh.show_top").replace("%d", N)
                              : t("ui.dh.show_all").replace("%d", fmt(pick.length)))));
        }

        // colour legend for the heatmap (log scale), to the right
        var lg = el("div", { "class": "dhscale" },
          el("div", { "class": "dhscaletitle", text: layers.length > 1 || state.tab === "total"
            ? t("ui.dh.tab.total") : layers[0].label }));
        var bar2 = el("div", { "class": "dhscalebar" });
        bar2.style.background = "linear-gradient(to top," + [0, 0.1, 0.2, 0.3, 0.45, 0.6, 0.75, 0.875, 1].map(function (f) {
          return heatColor(Math.pow(htop + 1, f) - 1, htop) + " " + (f * 100) + "%";
        }).join(",") + ")";
        for (var p10 = 1; p10 <= htop * 1.0001; p10 *= 10) {
          [p10 === 1 ? 0 : p10].forEach(function (tv) {
            bar2.appendChild(el("span", { style: "bottom:" + (Math.log10(tv + 1) / Math.log10(htop + 1) * 100) + "%",
              text: fmt(tv) + (hclip && tv >= htop ? "+" : "") }));
          });
        }
        lg.appendChild(bar2);
        wrap.appendChild(lg);
        // line the legend box's top up with the first wiki row
        lg.style.marginTop = Math.max(0, hm.getBoundingClientRect().top - main.getBoundingClientRect().top) + "px";
      }

      // --- Data tab: daily totals (day x table) + the heatmap numbers ---
      function drawData(heat) {
        var tot = sumOf(mets.map(function (m) { return comb(m); }));
        block.appendChild(el("h3", {}, el("span", { text: one
            ? t("ui.dh.daily_totals_for", "Daily totals for %w").replace("%w", oneName())
            : t("ui.dh.daily_totals") }),
          dhCopyBtn(function () {        // same rows as the table, newest first; ISO dates, raw numbers
            var out = [[t("ui.dh.day"), t("ui.total")].concat(mets.map(function (m) {
              return metLabel(q.source, { slug: m }); }))];
            for (var j = days.length - 1; j >= 0; j--)
              out.push([days[j], tot[j]].concat(mets.map(function (m) { return comb(m)[j]; })));
            return dhTsv(out);
          }, "ui.dh.copy_totals")));
        var table = el("table", { "class": "grid" });
        var hr = el("tr");
        hr.appendChild(el("th", { "class": "site", text: t("ui.dh.day") }));
        hr.appendChild(el("th", { "class": "num total", text: t("ui.total") }));
        mets.forEach(function (m) {
          hr.appendChild(el("th", { "class": "num", text: metLabel(q.source, { slug: m }) }));
        });
        table.appendChild(el("thead", {}, hr));
        var tb = el("tbody");
        for (var i = days.length - 1; i >= 0; i--) {         // newest first
          var tr = el("tr");
          tr.appendChild(el("th", { "class": "site", text: dhDayLabel(days[i]) }));
          tr.appendChild(el("td", { "class": "num total" }, fmt(tot[i])));
          mets.forEach(function (m) { tr.appendChild(cell(comb(m)[i])); });
          tb.appendChild(tr);
        }
        table.appendChild(tb);
        block.appendChild(el("div", { "class": "tablewrap" }, table));

        var hg = {
          _nofilter: true, grain: "day", value_type: "count", metric: "",
          buckets: days, all: tot,
          rows: heat.sort(function (a, b) { return a.entity < b.entity ? -1 : 1; })
        };
        // Copies every wiki (not just the rows shown) in long form, one line per
        // wiki per day: Wiki, Timestamp, then each link type. Wikis A->Z,
        // days newest first; a day with no data has empty values.
        var head = el("h3", {}, el("span", { text: t("ui.dh.heatmap_data") }),
          dhCopyBtn(function () {
            var out = [[t("ui.site"), t("ui.dh.col.ts")].concat(mets.map(function (m) {
              return t("ui.dh.col." + m, metLabel(q.source, { slug: m }).replace(/\s+/g, "")); }))];
            heat.map(function (r) { return r.entity; }).sort().forEach(function (e) {
              for (var j = days.length - 1; j >= 0; j--)
                out.push([e, days[j]].concat(mets.map(function (m) {
                  return M[m].rows[e] ? M[m].rows[e][j] : null; })));
            });
            return dhTsv(out);
          }, "ui.dh.copy_heat"));
        block.appendChild(head);
        var host = el("div", {});
        block.appendChild(host);
        renderGrid(host, hg, head);
      }

      loadWikiNames().then(draw);
      // Redraw on resize so the date-label thinning follows the column width
      // (the grid itself is responsive). Drops itself once this card is gone.
      var rt = null;
      function onResize() {
        if (!document.body.contains(block)) { window.removeEventListener("resize", onResize); return; }
        clearTimeout(rt); rt = setTimeout(draw, 150);
      }
      window.addEventListener("resize", onResize);
    }).catch(function (e) { status.textContent = "" + e; });
  }

  function init() {
    document.getElementById("title").textContent = t("ui.title");
    document.getElementById("subtitle").textContent = t("ui.subtitle");
    renderLangBar();
    readUrl();
    api("/catalog").then(function (cat) {
      CATALOG = cat;
      // append the curated Analysis-house questions as pseudo-groups
      (TSS.analysis || []).forEach(function (q) {
        CATALOG.push({ id: q.id, house: "analysis", source: null,
                       label_key: q.q, analysis: q });
      });
      renderControls();
      var g = curGroup();
      if (state.group && (state.metrics.length || (g && g.house === "analysis"))) run();
    }).catch(function (e) {
      document.getElementById("status").textContent = "" + e;
    });
  }

  function renderLangBar() {
    var bar = document.getElementById("langbar");
    bar.innerHTML = "";
    bar.appendChild(el("span", { "class": "muted", text: t("ui.language") + ": " }));
    (TSS.langs || ["en"]).forEach(function (lg, i) {
      if (i) bar.appendChild(document.createTextNode(" · "));
      if (lg === TSS.lang) bar.appendChild(el("strong", { text: lg }));
      else {
        var p = new URLSearchParams(location.search); p.set("lang", lg);
        bar.appendChild(el("a", { href: location.pathname + "?" + p.toString(), text: lg }));
      }
    });
  }

  init();
})();
