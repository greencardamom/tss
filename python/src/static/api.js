/* Developer API page (/api). Fills in what the server-rendered page leaves to
 * live data, from the public read API itself:
 *  - the "Try it" links: each a.apiex has a data-tpl path with {source}
 *    {metric} {date} placeholders, replaced by a real source/metric that has
 *    data (and the latest day with data, for /events);
 *  - the Sources and metrics section: per source, its description (from /sources)
 *    and a collapsible table of its metrics.
 * Text comes from TSS.i18n (messages/<lang>.json), like tss.js. */
(function () {
  "use strict";
  var I = TSS.i18n || {};
  function t(k, fb) { return I[k] != null ? I[k] : (fb != null ? fb : k); }
  function el(tag, attrs) {
    var e = document.createElement(tag), a = attrs || {};
    for (var k in a) {
      if (k === "text") e.textContent = a[k];
      else if (a[k] != null) e.setAttribute(k, a[k]);
    }
    for (var i = 2; i < arguments.length; i++) {
      var ch = arguments[i];
      if (ch != null) e.appendChild(typeof ch === "string" ? document.createTextNode(ch) : ch);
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
  function isoDaysAgo(n) {
    var d = new Date(); d.setUTCDate(d.getUTCDate() - n);
    return d.toISOString().slice(0, 10);
  }

  // Descriptions are extra: if /sources fails, the metric tables are still drawn.
  var descs = api("/sources").then(function (list) {
    var d = {};
    list.forEach(function (s) { d[s.slug] = s.description; });
    return d;
  }).catch(function () { return {}; });

  api("/catalog").then(function (groups) {
    // one entry per source (groups.json may split a source into several groups)
    var bySrc = {}, order = [];
    groups.forEach(function (g) {
      if (!bySrc[g.source]) { bySrc[g.source] = { house: g.house, metrics: [], seen: {} }; order.push(g.source); }
      g.metrics.forEach(function (m) {
        if (!bySrc[g.source].seen[m.slug]) { bySrc[g.source].seen[m.slug] = 1; bySrc[g.source].metrics.push(m); }
      });
    });
    fillExamples(groups);
    return descs.then(function (d) { drawSources(order, bySrc, d); });
  }).catch(function (e) {
    document.getElementById("apisources").textContent = String(e);
  });

  // Example source/metric: the first Activity group (a per-wiki flow source, so
  // /entities and /events have something to show), else the first group.
  function fillExamples(groups) {
    var g = groups.filter(function (x) { return x.house === "activity" && x.metrics.length; })[0] ||
            groups.filter(function (x) { return x.metrics.length; })[0];
    if (!g) return;
    var src = g.source, met = g.metrics[0].slug;
    function apply(date) {
      Array.prototype.forEach.call(document.querySelectorAll("a.apiex"), function (a) {
        var p = a.getAttribute("data-tpl")
          .replace(/\{source\}/g, encodeURIComponent(src))
          .replace(/\{metric\}/g, encodeURIComponent(met))
          .replace(/\{date\}/g, date);
        a.href = TSS.apiBase + p;
        a.textContent = TSS.apiBase + p;
      });
    }
    apply(isoDaysAgo(2));                    // placeholder until the real latest day is known
    api("/series?source=" + encodeURIComponent(src) + "&metric=" + encodeURIComponent(met) +
        "&entity=_all&grain=day&from=" + isoDaysAgo(120))
      .then(function (d) {
        var p = d.points || [];
        if (p.length) apply(p[p.length - 1].bucket.slice(0, 10));
      }).catch(function () {});
  }

  function drawSources(order, bySrc, descs) {
    var host = document.getElementById("apisources");
    host.textContent = ""; host.className = "";
    order.sort().forEach(function (slug) {
      var s = bySrc[slug];
      var det = el("details", { "class": "apisrc" });
      det.appendChild(el("summary", {},
        el("code", { text: slug }), " — " + t("source." + slug, slug) + " ",
        el("span", { "class": "muted", text: "(" + t("ui.house." + s.house, s.house).replace(/\s*\(.*\)$/, "") +
          ", " + s.metrics.length + " " + t("api.metrics", "metrics") + ")" })));
      if (descs[slug]) det.appendChild(el("p", { "class": "apidesc", text: descs[slug] }));
      var table = el("table", { "class": "grid apimetrics" });
      table.appendChild(el("thead", {}, el("tr", {},
        el("th", { text: t("api.col.metric", "Metric") }),
        el("th", { text: t("api.col.label", "Label") }),
        el("th", { text: t("api.col.unit", "Unit") }),
        el("th", { text: t("api.col.type", "Type") }),
        el("th", { text: t("api.col.category", "Category") }))));
      var tb = el("tbody");
      s.metrics.forEach(function (m) {
        tb.appendChild(el("tr", {},
          el("td", {}, el("code", { text: m.slug })),
          el("td", { text: t("metric." + slug + "." + m.slug, m.label || m.slug) }),
          el("td", { text: m.unit || "" }),
          el("td", { text: m.value_type + " / " + m.default_agg }),
          el("td", { text: m.category || "" })));
      });
      table.appendChild(tb);
      det.appendChild(table);
      host.appendChild(det);
    });
  }
})();
