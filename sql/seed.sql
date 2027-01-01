-- ============================================================================
-- Tarb Stats Server (TSS) — seed data
-- Registers sources (eventstreams, booksup, iabotapi, medic_iabotdb, medic_enwiki,
-- medic_intl) and their metrics.
-- Sources are named after the API/service the data comes FROM.
--
-- Re-runnable: every INSERT uses ON DUPLICATE KEY UPDATE, so running this again
-- updates labels/units in place rather than erroring or duplicating.
--
-- NOTE: this registers slugs by INSERT-or-update-on-slug. To RENAME an existing
-- source's slug, do it directly first (UPDATE source SET slug=... WHERE slug=...),
-- otherwise re-running this would create a second row.
--
-- API write tokens are NOT set here (never commit secrets). Set api_token_hash
-- out of band once tokens are issued, e.g.:
--   UPDATE source SET api_token_hash = SHA2('<plaintext-token>', 256)
--    WHERE slug = 'eventstreams';
--
-- Apply after schema.sql:
--   USE `<your-tool-db-prefix>__tss`;
--   SOURCE sql/seed.sql;
-- ============================================================================

SET NAMES utf8mb4;


-- ----------------------------------------------------------------------------
-- Source: eventstreams  (archive-link activity observed via Wikimedia
--   EventStreams: all actors — IABot, users, other bots — imperfect, 2020->).
--   Drill-through resolves a revid to its diff. The {entity} (wiki) -> domain
--   mapping is mostly *.wikipedia.org; non-wikipedia projects (commons,
--   wiktionary, ...) are resolved by the producer before display.
-- ----------------------------------------------------------------------------
INSERT INTO source (slug, name, description, ref_url_tpl)
VALUES (
    'eventstreams',
    'Wikimedia EventStreams',
    'Wayback/archive.org link additions across Wikimedia projects, observed via EventStreams (all actors; since 2020).',
    'https://{entity}.wikipedia.org/w/index.php?diff={ref_id}'
)
ON DUPLICATE KEY UPDATE
    name        = VALUES(name),
    description = VALUES(description),
    ref_url_tpl = VALUES(ref_url_tpl);

SET @es = (SELECT source_id FROM source WHERE slug = 'eventstreams');

-- The 6 counters (db field order 3..8 in the EventStreams pipeline db/YYYY/NNN.txt)
INSERT INTO metric (source_id, slug, label, unit, value_type, default_agg, category) VALUES
    (@es, 'iabot_wayback',    'Wayback URLs added by IABot',                 'links', 'count', 'sum', 'IABot'),
    (@es, 'iabot_details',    'archive.org/details links added by an IA bot','links', 'count', 'sum', 'IABot'),
    (@es, 'other_details',    'archive.org/details links added by other means','links','count','sum', 'Other'),
    (@es, 'user_wayback',     'Wayback URLs added by Users',                 'links', 'count', 'sum', 'Users'),
    (@es, 'otherbot_wayback', 'Wayback URLs added by other bots',            'links', 'count', 'sum', 'Other bots'),
    (@es, 'iabot_sim',        'sim_ books added by IABot',                   'links', 'count', 'sum', 'IABot')
ON DUPLICATE KEY UPDATE
    label       = VALUES(label),
    unit        = VALUES(unit),
    value_type  = VALUES(value_type),
    default_agg = VALUES(default_agg),
    category    = VALUES(category);


-- ----------------------------------------------------------------------------
-- Source: booksup  (daily pre-aggregated usage stats; no entity, no drill-through)
--   Note: the derived 'urls_added' field is NOT stored as a metric — it is
--   webtool_urls + gadget_urls and is computed on read.
-- ----------------------------------------------------------------------------
INSERT INTO source (slug, name, description, ref_url_tpl)
VALUES (
    'booksup',
    'BooksUp',
    'Daily usage counts for the BooksUp web tool, on-wiki gadget, and API.',
    NULL
)
ON DUPLICATE KEY UPDATE
    name        = VALUES(name),
    description = VALUES(description),
    ref_url_tpl = VALUES(ref_url_tpl);

SET @bup = (SELECT source_id FROM source WHERE slug = 'booksup');

INSERT INTO metric (source_id, slug, label, unit, value_type, default_agg, category) VALUES
    (@bup, 'webtool_edits', 'Web-tool edits',         'edits', 'count', 'sum', 'Web tool'),
    (@bup, 'webtool_urls',  'Web-tool links added',   'links', 'count', 'sum', 'Web tool'),
    (@bup, 'gadget_edits',  'Gadget edits',           'edits', 'count', 'sum', 'Gadget'),
    (@bup, 'gadget_urls',   'Gadget links added',     'links', 'count', 'sum', 'Gadget'),
    (@bup, 'api_page',      'API calls: page',        'calls', 'count', 'sum', 'API'),
    (@bup, 'api_random',    'API calls: random',      'calls', 'count', 'sum', 'API'),
    (@bup, 'api_worklist',  'API calls: worklist',    'calls', 'count', 'sum', 'API'),
    (@bup, 'api_pages',     'API calls: pages',       'calls', 'count', 'sum', 'API')
ON DUPLICATE KEY UPDATE
    label       = VALUES(label),
    unit        = VALUES(unit),
    value_type  = VALUES(value_type),
    default_agg = VALUES(default_agg),
    category    = VALUES(category);


-- ----------------------------------------------------------------------------
-- Source: iabotapi  (authoritative IABot activity from its own statistics API,
--   action=statistics; per-wiki daily; bot-only; since 2015). No drill-through.
--   Stored metrics are the API "key" fields EXCEPT the derived TotalEdits /
--   TotalLinks (= sums of the parts), which are computed on read.
-- ----------------------------------------------------------------------------
INSERT INTO source (slug, name, description, ref_url_tpl)
VALUES (
    'iabotapi',
    'InternetArchiveBot API',
    'Authoritative per-wiki daily activity from IABot''s own statistics API (action=statistics); since 2015.',
    NULL
)
ON DUPLICATE KEY UPDATE
    name        = VALUES(name),
    description = VALUES(description),
    ref_url_tpl = VALUES(ref_url_tpl);

SET @iab = (SELECT source_id FROM source WHERE slug = 'iabotapi');

INSERT INTO metric (source_id, slug, label, unit, value_type, default_agg, category) VALUES
    (@iab, 'dead_links',      'Dead links',       'links', 'count', 'sum', 'Links'),
    (@iab, 'live_links',      'Live links',       'links', 'count', 'sum', 'Links'),
    (@iab, 'tag_links',       'Tagged links',     'links', 'count', 'sum', 'Links'),
    (@iab, 'unknown_links',   'Unknown links',    'links', 'count', 'sum', 'Links'),
    (@iab, 'dead_edits',      'Dead-link edits',  'edits', 'count', 'sum', 'Edits'),
    (@iab, 'proactive_edits', 'Proactive edits',  'edits', 'count', 'sum', 'Edits'),
    (@iab, 'reactive_edits',  'Reactive edits',   'edits', 'count', 'sum', 'Edits'),
    (@iab, 'unknown_edits',   'Unknown edits',    'edits', 'count', 'sum', 'Edits')
ON DUPLICATE KEY UPDATE
    label       = VALUES(label),
    unit        = VALUES(unit),
    value_type  = VALUES(value_type),
    default_agg = VALUES(default_agg),
    category    = VALUES(category);


-- ----------------------------------------------------------------------------
-- Source: medic_iabotdb  (WaybackMedic's work in the IABot DB; global, no entity)
--   Per iabget.done line (one IABot-DB update) -> one archive-op metric + one
--   status metric. Bucketed by the project-name date in each line's IMPID.
--   Non-modifyurl/unparseable lines are trapped (logged) by the adapter, not
--   stored. "permadead"/"permalive" = IABot's blacklist(6)/whitelist(7).
--   records_added = urls new to IABot, inserted by MedicI (pull_medic_intl_iabotdb.py);
--   each also counts under the status it was given.
-- ----------------------------------------------------------------------------
INSERT INTO source (slug, name, description, ref_url_tpl)
VALUES (
    'medic_iabotdb',
    'WaybackMedic — IABot DB',
    'Per-day counts of WaybackMedic''s updates to the IABot DB since 2016: archive add/modify/delete, URL status changes and (since December 2026) new records. Each records_added is also counted in set_permadead or set_paywall, so do not add them together.',
    NULL
)
ON DUPLICATE KEY UPDATE
    name        = VALUES(name),
    description = VALUES(description),
    ref_url_tpl = VALUES(ref_url_tpl);

SET @med = (SELECT source_id FROM source WHERE slug = 'medic_iabotdb');

INSERT INTO metric (source_id, slug, label, unit, value_type, default_agg, category) VALUES
    (@med, 'archive_add',    'Archives added',       'urls', 'count', 'sum', 'Archive'),
    (@med, 'archive_modify', 'Archives modified',    'urls', 'count', 'sum', 'Archive'),
    (@med, 'archive_delete', 'Archives deleted',     'urls', 'count', 'sum', 'Archive'),
    (@med, 'archive_unchanged', 'Archive unchanged',  'urls', 'count', 'sum', 'Archive'),
    (@med, 'set_dead',       'Set dead',             'urls', 'count', 'sum', 'Status'),
    (@med, 'set_alive',      'Set alive',            'urls', 'count', 'sum', 'Status'),
    (@med, 'set_paywall',    'Set paywall',          'urls', 'count', 'sum', 'Status'),
    (@med, 'set_permadead',  'Set permadead',        'urls', 'count', 'sum', 'Status'),
    (@med, 'set_permalive',  'Set permalive',        'urls', 'count', 'sum', 'Status'),
    (@med, 'records_added',  'Records added',        'urls', 'count', 'sum', 'Records')
ON DUPLICATE KEY UPDATE
    label       = VALUES(label),
    unit        = VALUES(unit),
    value_type  = VALUES(value_type),
    default_agg = VALUES(default_agg),
    category    = VALUES(category);


-- ----------------------------------------------------------------------------
-- Source: medic_enwiki  (WaybackMedic's dead-link REPAIRS on English Wikipedia;
--   global, no entity). One project = a ~/wm/meta/<name>.<range>/ directory; its
--   work-date is the mtime of discovered.orig (the push script writes that file
--   only after edits land on enwiki, so it doubles as the "project finished"
--   signal). Counts are computed straight from the project's logs on `rabbit`
--   (the SAME numbers the per-project tcsh `stats` script reports), NOT via stats.
--
--   File-presence = data-presence: a metric is recorded only when its source log
--   exists; an absent log (older projects predate that feature) is NO DATA, not a
--   zero. So back through time, pages_edited/archives_* reach ~2015, while the
--   urlchanger metrics (~2021+), the syslog ones (softredir era ~Nov-2024+) and
--   refs_converted/usurped/templates_converted only appear once their logs exist.
--
--   archives_added = archives_reactive + archives_proactive. Proactive (archive
--   added to a LIVE link) starts 2026-09-25; before it there is no proactive
--   data (a gap, not 0). Id/text-matched metrics have start dates too (START in
--   the loader). status_to_live excludes the rows a cs12 make-live writes;
--   make-live is an intermediary step, not work done, and is not a metric.
--   (made_live existed briefly on 2026-11-26; its rows were deleted.)
-- ----------------------------------------------------------------------------
INSERT INTO source (slug, name, description, ref_url_tpl)
VALUES (
    'medic_enwiki',
    'WaybackMedic — English Wikipedia',
    'Per-day counts of WaybackMedic''s link repairs on English Wikipedia (links moved to new URLs, archive URLs added, soft-404s resolved, url-status flips, dead-link tags, pages edited); since 2015.',
    NULL
)
ON DUPLICATE KEY UPDATE
    name        = VALUES(name),
    description = VALUES(description),
    ref_url_tpl = VALUES(ref_url_tpl);

SET @mew = (SELECT source_id FROM source WHERE slug = 'medic_enwiki');

INSERT INTO metric (source_id, slug, label, unit, value_type, default_agg, category) VALUES
    (@mew, 'links_moved',     'Links moved to new URL',     'links', 'count', 'sum', 'Links'),
    (@mew, 'archives_added',  'Archive URLs added',         'urls',  'count', 'sum', 'Archive'),
    (@mew, 'status_to_live',  'Switched dead -> live',      'links', 'count', 'sum', 'Status'),
    (@mew, 'status_to_dead',  'Switched live -> dead',      'links', 'count', 'sum', 'Status'),
    (@mew, 'pages_edited',    'Pages edited',               'pages', 'count', 'sum', 'Pages'),
    (@mew, 'archives_reactive',   'Reactive archives',         'urls',  'count', 'sum', 'Archive'),
    (@mew, 'archives_proactive',  'Proactive archives',        'urls',  'count', 'sum', 'Archive'),
    (@mew, 'soft404_resolved',    'Soft-404s resolved',        'links', 'count', 'sum', 'Links'),
    (@mew, 'usurped',             'Switched to usurped',       'links', 'count', 'sum', 'Status'),
    (@mew, 'deadlink_removed',    '{{dead link}} removed',     'links', 'count', 'sum', 'Tags'),
    (@mew, 'deadlink_added',      '{{dead link}} added',       'links', 'count', 'sum', 'Tags'),
    (@mew, 'refs_converted',      'References converted',      'refs',  'count', 'sum', 'Citations'),
    (@mew, 'metadata_changed',    'Citation metadata changed', 'refs',  'count', 'sum', 'Citations'),
    (@mew, 'templates_converted', 'Templates converted',       'templates', 'count', 'sum', 'Citations'),
    (@mew, 'access_status_added', 'Access status added',       'refs',  'count', 'sum', 'Citations')
ON DUPLICATE KEY UPDATE
    label       = VALUES(label),
    unit        = VALUES(unit),
    value_type  = VALUES(value_type),
    default_agg = VALUES(default_agg),
    category    = VALUES(category);


-- ----------------------------------------------------------------------------
-- Source: medic_intl  (MedicI, WaybackMedic's international version: its edits on
--   every wiki except enwiki; entity = dbname). One event per project (a domain on
--   one wiki) and metric, dated by the project's first push, loaded once the domain
--   has closed. Its IABot-DB work is in medic_iabotdb, not here. MedicI does less
--   than Medic: what it can't do has no metric. Since 2026-12.
-- ----------------------------------------------------------------------------
INSERT INTO source (slug, name, description, ref_url_tpl)
VALUES (
    'medic_intl',
    'WaybackMedic — other wikis',
    'Per-wiki, per-day counts of WaybackMedic''s edits on wikis other than English Wikipedia, since December 2026. A website''s edits are added once it is finished on all wikis, under their original dates, so counts for past days can change.',
    NULL
)
ON DUPLICATE KEY UPDATE
    name        = VALUES(name),
    description = VALUES(description),
    ref_url_tpl = VALUES(ref_url_tpl);

SET @min = (SELECT source_id FROM source WHERE slug = 'medic_intl');

INSERT INTO metric (source_id, slug, label, unit, value_type, default_agg, category) VALUES
    (@min, 'pages_edited',      'Pages edited',           'pages', 'count', 'sum', 'Pages'),
    (@min, 'links_moved',       'Links moved to new URL', 'links', 'count', 'sum', 'Links'),
    (@min, 'status_to_live',    'Switched dead -> live',  'links', 'count', 'sum', 'Status'),
    (@min, 'status_live_added', 'Live status added',      'links', 'count', 'sum', 'Status'),
    (@min, 'status_to_dead',    'Switched live -> dead',  'links', 'count', 'sum', 'Status'),
    (@min, 'deadlink_added',    '{{dead link}} added',    'links', 'count', 'sum', 'Tags')
ON DUPLICATE KEY UPDATE
    label       = VALUES(label),
    unit        = VALUES(unit),
    value_type  = VALUES(value_type),
    default_agg = VALUES(default_agg),
    category    = VALUES(category);


-- ----------------------------------------------------------------------------
-- Source: arcstat  (Archive-URL inventory across wikis; the FIRST gauge source).
--   Unlike the others, these are LEVELS/snapshots ("as of date D, site X holds N
--   wayback links"), not work-done-per-period. So value_type='gauge',
--   default_agg='last': across time the rollup takes the latest reading in the
--   period; the combined ('') total SUMS each wiki's last reading (the dashboard
--   "all wikis" total). Per-site (entity = wiki), irregular cadence (monthly /
--   quarterly / gaps). Fed from quepasa:~/toolforge/arcstat/db/master.db; one
--   line per (site, reading) -> up to 17 metric events. "Monthly change" is a
--   delta derived on read, not stored. Since 2019.
--
--   IMPORTANT: gauge metrics are only rolled up correctly by rebuild_source
--   (defer + rebuild), NOT the live per-write recompute path. The loader always
--   posts with ?rollup=defer and then rebuilds.
-- ----------------------------------------------------------------------------
INSERT INTO source (slug, name, description, ref_url_tpl)
VALUES (
    'arcstat',
    'Archive URL counts',
    'Inventory of web-archive URLs present across Wikipedias (per-site snapshots: wayback/alt-archive/archive.is/webcite links, pages-with-each, and archive.org media counts); since 2019.',
    NULL
)
ON DUPLICATE KEY UPDATE
    name        = VALUES(name),
    description = VALUES(description),
    ref_url_tpl = VALUES(ref_url_tpl);

SET @arc = (SELECT source_id FROM source WHERE slug = 'arcstat');

-- All gauge / 'last'. Field numbers refer to master.db column order (the leading
-- standalone count is content_pages; then the 16 pipe-delimited positions 1..16).
INSERT INTO metric (source_id, slug, label, unit, value_type, default_agg, category) VALUES
    (@arc, 'content_pages',      'Content pages on the wiki',          'pages', 'gauge', 'last', 'Coverage'),
    (@arc, 'wayback_links',      'Wayback links',                      'links', 'gauge', 'last', 'Links'),
    (@arc, 'altarchive_links',   'Alt-archive links',                  'links', 'gauge', 'last', 'Links'),
    (@arc, 'archiveis_links',    'Archive.is links',                   'links', 'gauge', 'last', 'Links'),
    (@arc, 'webcite_links',      'WebCite links',                      'links', 'gauge', 'last', 'Links'),
    (@arc, 'googlebooks_links',  'Google Books links (cite w/ ISBN)',  'links', 'gauge', 'last', 'Media'),
    (@arc, 'pages_wayback',      'Pages with >=1 Wayback link',        'pages', 'gauge', 'last', 'Pages with'),
    (@arc, 'pages_altarchive',   'Pages with >=1 alt-archive link',    'pages', 'gauge', 'last', 'Pages with'),
    (@arc, 'pages_archiveis',    'Pages with >=1 Archive.is link',     'pages', 'gauge', 'last', 'Pages with'),
    (@arc, 'pages_webcite',      'Pages with >=1 WebCite link',        'pages', 'gauge', 'last', 'Pages with'),
    (@arc, 'media_texts',        'IA media: texts',                    'items', 'gauge', 'last', 'Media'),
    (@arc, 'media_audio',        'IA media: audio',                    'items', 'gauge', 'last', 'Media'),
    (@arc, 'media_movies',       'IA media: movies',                   'items', 'gauge', 'last', 'Media'),
    (@arc, 'media_image',        'IA media: image',                    'items', 'gauge', 'last', 'Media'),
    (@arc, 'media_other',        'IA media: other/none',               'items', 'gauge', 'last', 'Media'),
    (@arc, 'media_texts_paged',  'IA media: texts with page numbers',  'items', 'gauge', 'last', 'Media'),
    (@arc, 'media_dark',         'IA media: dark items',               'items', 'gauge', 'last', 'Media')
ON DUPLICATE KEY UPDATE
    label       = VALUES(label),
    unit        = VALUES(unit),
    value_type  = VALUES(value_type),
    default_agg = VALUES(default_agg),
    category    = VALUES(category);


-- ----------------------------------------------------------------------------
-- Source: numberofurl  (external-URL inventory across ALL Wikimedia wikis; gauge).
--   Sibling of arcstat: per-site LEVELS (value_type='gauge', default_agg='last'),
--   but more wikis (~850), shorter history (first reliable snapshot 2025-10-18,
--   then monthly on the 15th), no book/media — instead total/unique/pages-with
--   triples for all-external / Internet-Archive / Wayback / Archive.today / WebCite.
--   Source data is the Commons tabular page Data:Wikipedia_statistics/exturls.tab
--   (a JSON object), regenerated every ~30 days by the numberofurl bot on acre;
--   the loader backfills from the page's Commons REVISIONS and goes forward from
--   acre's local datau.tab. Metric slugs == the .tab schema field names. The
--   total.* aggregate rows are skipped (TSS computes the combined total itself).
--   Same gauge rule as arcstat: load deferred + rebuild (NOT live recompute).
--
--   CAVEAT on the 5 uniq* metrics: per-site values are unique-WITHIN-that-wiki
--   (correct). The combined _all (sum of per-site lasts) is therefore "sum of
--   per-wiki uniques", an OVERCOUNT vs true cross-wiki unique (~+40%: the same
--   URL recurs on many wikis). True global-dedup uniques exist only in the file's
--   total.all row and are NOT loaded -- computing them across wikis is expensive
--   and out of scope here. So read uniq* per-site; treat their _all as an upper
--   bound. The 11 non-uniq metrics aggregate cleanly (their _all == total.all).
-- ----------------------------------------------------------------------------
INSERT INTO source (slug, name, description, ref_url_tpl)
VALUES (
    'numberofurl',
    'External URL counts',
    'Inventory of external + web-archive URLs across all Wikimedia wikis (per-site snapshots: total/unique/pages-with for all-external, Internet Archive, Wayback, Archive.today, WebCite); monthly since Oct 2025.',
    NULL
)
ON DUPLICATE KEY UPDATE
    name        = VALUES(name),
    description = VALUES(description),
    ref_url_tpl = VALUES(ref_url_tpl);

SET @nou = (SELECT source_id FROM source WHERE slug = 'numberofurl');

-- All gauge / 'last'. Slugs are the exutil.tab schema field names verbatim.
INSERT INTO metric (source_id, slug, label, unit, value_type, default_agg, category) VALUES
    (@nou, 'pages',                 'Content pages on the wiki',          'pages', 'gauge', 'last', 'Coverage'),
    (@nou, 'urls',                  'External URLs',                      'urls',  'gauge', 'last', 'All external'),
    (@nou, 'uniqurls',              'External URLs (unique per wiki)',             'urls',  'gauge', 'last', 'All external'),
    (@nou, 'pagesurls',             'Pages with external URLs',           'pages', 'gauge', 'last', 'All external'),
    (@nou, 'ialiburls',             'Internet Archive URLs',              'urls',  'gauge', 'last', 'Internet Archive'),
    (@nou, 'uniqialiburls',         'Internet Archive URLs (unique per wiki)',     'urls',  'gauge', 'last', 'Internet Archive'),
    (@nou, 'pagesialiburls',        'Pages with Internet Archive URLs',   'pages', 'gauge', 'last', 'Internet Archive'),
    (@nou, 'waybackurls',           'Wayback URLs',                       'urls',  'gauge', 'last', 'Wayback'),
    (@nou, 'uniqwaybackurls',       'Wayback URLs (unique per wiki)',              'urls',  'gauge', 'last', 'Wayback'),
    (@nou, 'pageswaybackurls',      'Pages with Wayback URLs',            'pages', 'gauge', 'last', 'Wayback'),
    (@nou, 'archivetodayurls',      'Archive.today URLs',                 'urls',  'gauge', 'last', 'Archive.today'),
    (@nou, 'uniqarchivetodayurls',  'Archive.today URLs (unique per wiki)',        'urls',  'gauge', 'last', 'Archive.today'),
    (@nou, 'pagesarchivetodayurls', 'Pages with Archive.today URLs',      'pages', 'gauge', 'last', 'Archive.today'),
    (@nou, 'webciteurls',           'WebCite URLs',                       'urls',  'gauge', 'last', 'WebCite'),
    (@nou, 'uniqwebciteurls',       'WebCite URLs (unique per wiki)',              'urls',  'gauge', 'last', 'WebCite'),
    (@nou, 'pageswebciteurls',      'Pages with WebCite URLs',            'pages', 'gauge', 'last', 'WebCite')
ON DUPLICATE KEY UPDATE
    label       = VALUES(label),
    unit        = VALUES(unit),
    value_type  = VALUES(value_type),
    default_agg = VALUES(default_agg),
    category    = VALUES(category);


-- ----------------------------------------------------------------------------
-- Source: iabotdb_dumps  (IABot URL database snapshots; gauge). GENERATED by
--   loaders/pull_iabotdb_dumps.py --print-seed : edit the loader's tables, not this block.
--   Point-in-time levels of the IABot DB from impdump's dumps (about every 45 days):
--   URL totals, URLs by status, and archive URLs by provider and provider x status.
--   Stats TSVs come from WaybackMedic's iabotdb_dumpstats (rabbit). Load deferred + rebuild.
-- ----------------------------------------------------------------------------
INSERT INTO source (slug, name, description, ref_url_tpl)
VALUES (
    'iabotdb_dumps',
    'Internet Archive Bot DB stats',
    'Snapshots of the IABot URL database (from impdump dumps, ~45 days apart since 2017): URLs by status, archive URLs by provider.',
    NULL
)
ON DUPLICATE KEY UPDATE
    name        = VALUES(name),
    description = VALUES(description),
    ref_url_tpl = VALUES(ref_url_tpl);

SET @iad = (SELECT source_id FROM source WHERE slug = 'iabotdb_dumps');

-- All gauge / 'last', unit urls.
INSERT INTO metric (source_id, slug, label, unit, value_type, default_agg, category) VALUES
    (@iad, 'total_urls', 'URLs in the IABot database', 'urls', 'gauge', 'last', 'Totals'),
    (@iad, 'noarch_urls', 'URLs without an archive URL', 'urls', 'gauge', 'last', 'Totals'),
    (@iad, 'arch_urls', 'URLs with an archive URL', 'urls', 'gauge', 'last', 'Totals'),
    (@iad, 'noarch_alive', 'No archive URL: alive', 'urls', 'gauge', 'last', 'No archive URL by status'),
    (@iad, 'noarch_dead', 'No archive URL: dead', 'urls', 'gauge', 'last', 'No archive URL by status'),
    (@iad, 'noarch_dying', 'No archive URL: dying', 'urls', 'gauge', 'last', 'No archive URL by status'),
    (@iad, 'noarch_unknown', 'No archive URL: unknown', 'urls', 'gauge', 'last', 'No archive URL by status'),
    (@iad, 'noarch_paywalled', 'No archive URL: paywalled', 'urls', 'gauge', 'last', 'No archive URL by status'),
    (@iad, 'noarch_permadead', 'No archive URL: permadead', 'urls', 'gauge', 'last', 'No archive URL by status'),
    (@iad, 'noarch_permalive', 'No archive URL: permalive', 'urls', 'gauge', 'last', 'No archive URL by status'),
    (@iad, 'arch_alive', 'Has archive URL: alive', 'urls', 'gauge', 'last', 'Has archive URL by status'),
    (@iad, 'arch_dead', 'Has archive URL: dead', 'urls', 'gauge', 'last', 'Has archive URL by status'),
    (@iad, 'arch_dying', 'Has archive URL: dying', 'urls', 'gauge', 'last', 'Has archive URL by status'),
    (@iad, 'arch_unknown', 'Has archive URL: unknown', 'urls', 'gauge', 'last', 'Has archive URL by status'),
    (@iad, 'arch_paywalled', 'Has archive URL: paywalled', 'urls', 'gauge', 'last', 'Has archive URL by status'),
    (@iad, 'arch_permadead', 'Has archive URL: permadead', 'urls', 'gauge', 'last', 'Has archive URL by status'),
    (@iad, 'arch_permalive', 'Has archive URL: permalive', 'urls', 'gauge', 'last', 'Has archive URL by status'),
    (@iad, 'arch_wayback', 'Archive URLs at Wayback Machine (archive.org)', 'urls', 'gauge', 'last', 'Archive provider'),
    (@iad, 'arch_archivetoday', 'Archive URLs at archive.today', 'urls', 'gauge', 'last', 'Archive provider'),
    (@iad, 'arch_archiveit', 'Archive URLs at Archive-It', 'urls', 'gauge', 'last', 'Archive provider'),
    (@iad, 'arch_webcite', 'Archive URLs at WebCite', 'urls', 'gauge', 'last', 'Archive provider'),
    (@iad, 'arch_permacc', 'Archive URLs at Perma.cc', 'urls', 'gauge', 'last', 'Archive provider'),
    (@iad, 'arch_ghostarchive', 'Archive URLs at Ghostarchive', 'urls', 'gauge', 'last', 'Archive provider'),
    (@iad, 'arch_wikiwix', 'Archive URLs at Wikiwix', 'urls', 'gauge', 'last', 'Archive provider'),
    (@iad, 'arch_other', 'Archive URLs at Other archive hosts', 'urls', 'gauge', 'last', 'Archive provider'),
    (@iad, 'arch_wayback_alive', 'Archive URLs at Wayback Machine (archive.org): alive', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_wayback_dead', 'Archive URLs at Wayback Machine (archive.org): dead', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_wayback_dying', 'Archive URLs at Wayback Machine (archive.org): dying', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_wayback_unknown', 'Archive URLs at Wayback Machine (archive.org): unknown', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_wayback_paywalled', 'Archive URLs at Wayback Machine (archive.org): paywalled', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_wayback_permadead', 'Archive URLs at Wayback Machine (archive.org): permadead', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_wayback_permalive', 'Archive URLs at Wayback Machine (archive.org): permalive', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_archivetoday_alive', 'Archive URLs at archive.today: alive', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_archivetoday_dead', 'Archive URLs at archive.today: dead', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_archivetoday_dying', 'Archive URLs at archive.today: dying', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_archivetoday_unknown', 'Archive URLs at archive.today: unknown', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_archivetoday_paywalled', 'Archive URLs at archive.today: paywalled', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_archivetoday_permadead', 'Archive URLs at archive.today: permadead', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_archivetoday_permalive', 'Archive URLs at archive.today: permalive', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_archiveit_alive', 'Archive URLs at Archive-It: alive', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_archiveit_dead', 'Archive URLs at Archive-It: dead', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_archiveit_dying', 'Archive URLs at Archive-It: dying', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_archiveit_unknown', 'Archive URLs at Archive-It: unknown', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_archiveit_paywalled', 'Archive URLs at Archive-It: paywalled', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_archiveit_permadead', 'Archive URLs at Archive-It: permadead', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_archiveit_permalive', 'Archive URLs at Archive-It: permalive', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_webcite_alive', 'Archive URLs at WebCite: alive', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_webcite_dead', 'Archive URLs at WebCite: dead', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_webcite_dying', 'Archive URLs at WebCite: dying', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_webcite_unknown', 'Archive URLs at WebCite: unknown', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_webcite_paywalled', 'Archive URLs at WebCite: paywalled', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_webcite_permadead', 'Archive URLs at WebCite: permadead', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_webcite_permalive', 'Archive URLs at WebCite: permalive', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_permacc_alive', 'Archive URLs at Perma.cc: alive', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_permacc_dead', 'Archive URLs at Perma.cc: dead', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_permacc_dying', 'Archive URLs at Perma.cc: dying', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_permacc_unknown', 'Archive URLs at Perma.cc: unknown', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_permacc_paywalled', 'Archive URLs at Perma.cc: paywalled', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_permacc_permadead', 'Archive URLs at Perma.cc: permadead', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_permacc_permalive', 'Archive URLs at Perma.cc: permalive', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_ghostarchive_alive', 'Archive URLs at Ghostarchive: alive', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_ghostarchive_dead', 'Archive URLs at Ghostarchive: dead', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_ghostarchive_dying', 'Archive URLs at Ghostarchive: dying', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_ghostarchive_unknown', 'Archive URLs at Ghostarchive: unknown', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_ghostarchive_paywalled', 'Archive URLs at Ghostarchive: paywalled', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_ghostarchive_permadead', 'Archive URLs at Ghostarchive: permadead', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_ghostarchive_permalive', 'Archive URLs at Ghostarchive: permalive', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_wikiwix_alive', 'Archive URLs at Wikiwix: alive', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_wikiwix_dead', 'Archive URLs at Wikiwix: dead', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_wikiwix_dying', 'Archive URLs at Wikiwix: dying', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_wikiwix_unknown', 'Archive URLs at Wikiwix: unknown', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_wikiwix_paywalled', 'Archive URLs at Wikiwix: paywalled', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_wikiwix_permadead', 'Archive URLs at Wikiwix: permadead', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_wikiwix_permalive', 'Archive URLs at Wikiwix: permalive', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_other_alive', 'Archive URLs at Other archive hosts: alive', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_other_dead', 'Archive URLs at Other archive hosts: dead', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_other_dying', 'Archive URLs at Other archive hosts: dying', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_other_unknown', 'Archive URLs at Other archive hosts: unknown', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_other_paywalled', 'Archive URLs at Other archive hosts: paywalled', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_other_permadead', 'Archive URLs at Other archive hosts: permadead', 'urls', 'gauge', 'last', 'Archive provider by status'),
    (@iad, 'arch_other_permalive', 'Archive URLs at Other archive hosts: permalive', 'urls', 'gauge', 'last', 'Archive provider by status')
ON DUPLICATE KEY UPDATE
    label       = VALUES(label),
    unit        = VALUES(unit),
    value_type  = VALUES(value_type),
    default_agg = VALUES(default_agg),
    category    = VALUES(category);
