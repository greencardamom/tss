/* Developer API page (/api). Fills in what the server-rendered page leaves to
 * live data, from the public read API itself:
 *  - the "Try it" links: each a.apiex has a data-tpl path with {source}
 *    {metric} {date} placeholders, replaced by a real source/metric that has
 *    data (and the latest day with data, for /events);
 *  - the Sources and metrics section, one collapsible table per source.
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
  function api(path) {
    return fetch(TSS.apiBase + path).then(function (r) {
      if (!r.ok) throw new Error(path + " -> " + r.status);
      return r.json();
    });
  }
  function isoDaysAgo(n) {
    var d = new Date(); d.setUTCDate(d.getUTCDate() - n);
    return d.toISOString().slice(0, 10);
  }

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
    drawSources(order, bySrc);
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

  function drawSources(order, bySrc) {
    var host = document.getElementById("apisources");
    host.textContent = ""; host.className = "";
    order.sort().forEach(function (slug) {
      var s = bySrc[slug];
      var det = el("details", { "class": "apisrc" });
      det.appendChild(el("summary", {},
        el("code", { text: slug }), " — " + t("source." + slug, slug) + " ",
        el("span", { "class": "muted", text: "(" + t("ui.house." + s.house, s.house).replace(/\s*\(.*\)$/, "") +
          ", " + s.metrics.length + " " + t("api.metrics", "metrics") + ")" })));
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
