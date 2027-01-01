# Tarb Stats Server (TSS)

A multi-source time-series data platform on Toolforge. Applications ("sources")
POST raw measurements ("events") to a write API; the server rolls them up into
Day / Month / Year summaries that drive graphs. 

Live URL: `https://tss.toolforge.org` — API under `/api/v1`.

New to TSS? Start with the **[Overview](docs/Overview.md)** — an introduction to TSS.

Sources are named after the API/service the data comes from:
- **iabotapi** — authoritative per-wiki daily IABot activity pulled daily from IABot's own
  statistics API (2015→).
- **eventstreams** — Links added across Wikimedia projects,
  observed via Wikimedia EventStreams and fed live. Comprises 6 datasets (2019→).
- **booksup** — daily BooksUp usage counts, pulled daily from BooksUp's statistics API (2026→).
- **medic_iabotdb** — WaybackMedic's edits to the IABot DB (archive add/modify/
  delete + URL status changes) from medic's logs (2017→).
- **medic_enwiki** — WaybackMedic's link repairs on English Wikipedia (15 metrics, incl.
  reactive vs proactive archives), computed from medic's logs (2015→).
- **medic_intl** — WaybackMedic's edits on every other wiki, per wiki (6 metrics), computed
  from the logs of MedicI, its international version (2026-12→).
- **arcstat** — archive-URL *inventory* per-site (~66 largest) monthly (2019→).
- **numberofurl** — archive-URL *inventory* across **all** Wikimedia wikis (~850) monthly since (Oct 2025→).
- **iabotdb_dumps** — "Internet Archive Bot DB stats": point-in-time levels of the IABot URL
  database (URLs by status, archive URLs by provider) from its dumps, about every 45 days (2017→).

---

## Contents
- [Repo layout](#repo-layout)
- [Data model](#data-model)
- [API (v1)](#api-v1)
- [Front-end (dashboard)](#front-end-dashboard)
- [Setup (one-time)](#setup-one-time)
- [Cron jobs / scheduled jobs](#cron-jobs--scheduled-jobs)
- [Operations](#operations)
- [Gotchas](#gotchas)

---

## Repo layout

The repo root is checked out as `~/www` on Toolforge (so the app lands at
`~/www/python/src`, where the python webservice looks for `app`).

```
sql/
  schema.sql              4 tables: source, metric, event (partitioned by year), rollup
  seed.sql                registers every source and its metrics (idempotent; apply on Toolforge)
python/src/               (served by the webservice; DB scripts run as py3.11 jobs)
  app.py                  WSGI entry (exposes `app`)
  config.py               DB config (reads ~/replica.my.cnf; db name <dbuser>__tss)
  db.py                   per-request ToolsDB connection
  auth.py                 bearer-token auth for writes
  rollup.py               recompute() per-write + rebuild_source() set-based
  rebuild_rollups.py      standalone full rollup rebuild for a source (run as job)
  monitor_tss.py          data-freshness check; exits non-zero if a source is stale
  api/read.py             public read API (catalog, /series, /events, /grid)
  api/write.py            POST /events, registration, /sources/<slug>/rebuild-rollups
  web.py                  dashboard route ("/") — renders the shell + injects i18n
  i18n.py                 message-catalog loader (messages/<lang>.json)
  messages/en.json        all UI + data-label text (the only place strings live)
  templates/dashboard.html  dashboard shell (bootstraps catalog, loads tss.js + uPlot)
  static/tss.js,tss.css   data-driven dashboard (control panel, grids, uPlot charts)
  static/uPlot.*          vendored chart lib (no CDN at runtime)
  requirements.txt        pinned to the Toolforge python3.11 runtime
loaders/                  (clients/adapters; stdlib only)
  tss_http.py             shared hardened POST-with-retry helper
  tss_token.py            token resolution (--token-file / ~/.config/tss/token / env; no --token, see P6)
  iabw_parse.py           shared IABW db-file parser (heals NUL corruption)
  backfill_iabw.py        one-time IABW history load (run on acre)
  upload_outbox_iabw.py   live IABW uploader: byte-offset tail of db files (slater cron)
  pull_booksup.py         daily BooksUp pull from its JSONL (Toolforge job)
  pull_iabotapi.py        IABot API pull: paced backfill + daily (Toolforge job)
  pull_medic_iabotdb.py   WaybackMedic IABot-DB log parser (--local-dir, dry-run, checkpointed)
  sync_medic_iabotdb.sh   slater cron: rsync iabget.done from rabbit + ingest new projects
  pull_medic_enwiki.py    WaybackMedic enwiki-repair stats: remote-ssh compute on rabbit
                          (no file transfer), dry-run + --since-days, checkpointed
  pull_medic_intl.py      MedicI's edits per wiki (not enwiki): remote-ssh compute on rabbit,
                          finished domains only; dry-run, re-sends changed projects
  pull_medic_intl_iabotdb.py  MedicI's IABot-DB inserts + set-alive -> medic_iabotdb; dry-run
  pull_arcstat.py         archive-URL inventory (GAUGE) from quepasa's master.db:
                          posts deferred + triggers gauge rebuild; dry-run
  pull_numberofurl.py     external-URL inventory (GAUGE) from the Commons .tab page:
                          revisions backfill + local datau.tab forward; dry-run
  pull_iabotdb_dumps.py   IABot-DB dump stats (GAUGE, global) from rabbit's dumpstats TSVs
                          over ssh: posts deferred + rebuild; dry-run, --hosts, --print-seed
  tss_wiki.py             MediaWiki API reads for loaders (WMF good citizen): policy
                          User-Agent + escalating maxlag (ported from bup's wiki.py)
docs/
  Overview.md             introduction for newcomers (datasets, tools, pipelines)
logs/                     cron/job logs on both hosts (gitignored; only .gitignore is tracked)
tsssave.sh                deploy: copy to acre → acre commits + pushes → pull on Toolforge → restart
```

---

## Data model

Four tables (`sql/schema.sql`):

- **`source`** — one row per app (slug, name, `ref_url_tpl` for drill-through,
  `api_token_hash`).
- **`metric`** — one row per kind of number a source measures (slug, label,
  unit, `value_type`, `default_agg`, `category`).
- **`event`** — raw measurements: `source_id, metric_id, entity, ts, value,
  ref_id, dims (JSON), ext_key`. Partitioned by `YEAR(ts)`. `entity` = the one
  fast slice (the wiki, for IABW); `ext_key` is the idempotency key.
- **`rollup`** — permanent Day/Month/Year summaries (`entity=''` = all-combined
  total). `samples` distinguishes a real zero from "no data".

Resolution is Day / Month / Year only (no sub-daily).

**Flows vs gauges.** A metric's `default_agg` decides how it consolidates when rolling
up over time. Most sources are **flows** (`sum`) — work done per period, additive
(links added, pages edited). `arcstat` is a **gauge** (`last`) — an inventory *level*
("as of date D, site X holds N links"), so across time the rollup keeps the **last**
reading of the period, and the combined `_all` total **sums** each entity's last reading.
A gauge source may also be **global** (events with no entity, like `iabotdb_dumps`): its
entity-less events are one series in that sum, so it gets only the `_all` row.
Only the set-based `rebuild_source` implements gauges (window functions); the live
per-write `recompute()` is sum-only, so gauge sources load via `?rollup=defer` + rebuild.
avg/max/min/counter aren't implemented yet (`rebuild_source` raises if it sees one).

---

## API (v1)

Base: `https://tss.toolforge.org/api/v1`

**Read (public):**
- `GET /health`
- `GET /sources`
- `GET /sources/<slug>/metrics`
- `GET /sources/<slug>/entities?metric=<slug>`
- `GET /series?source=&metric=&entity=&grain=day|month|year&from=&to=`
  — `entity=_all` for the combined total. The graph engine.
- `GET /events?source=&metric=&entity=&date=&page=&limit=` — drill-through to raw rows.
- `GET /catalog` — every source with its metrics + derived `house` (activity/inventory);
  powers the dashboard control panel in one call.
- `GET /grid?source=&metric=&grain=&from=&to=` — all entities × periods in one response (`grain=day` requires `from`/`to`, ≤ 366 days; dates `YYYY-MM-DD`)
  (the spreadsheet matrix; `/series` is per-entity). `null` cells = no data; the combined
  `_all` row is returned separately.

**Write (per-source `Authorization: Bearer <token>`):**
- `POST /events?rollup=defer` — body `{ "events": [ {metric, ts, value, ext_key, entity?, ref_id?, dims?} ] }`.
  `?rollup=defer` skips per-batch rollup recompute (for bulk loads); omit it for
  live updates. Checked per event, 422 naming the event on failure: `ts` a real date
  (stored as `YYYY-MM-DD`); `value` a number, ≤ 16 digits before the point and 4 after,
  not a boolean; `ext_key` 1–120 characters; `entity` and `ref_id` ≤ 64; `dims` a JSON
  object ≤ 4 KB. One bad event rejects the whole batch.
- `POST /sources/<slug>/rebuild-rollups` — rebuild this source's rollups (fast
  for small sources; for a large initial rebuild use the job below instead).

Every route in the write blueprint must carry `require_source_token`; one added
without it answers 403 (deny by default). Errors under `/api/v1` are JSON
`{"error": ...}`, 405 included. Reads send `Access-Control-Allow-Origin: *`; writes do
not. Every response carries `X-Content-Type-Options: nosniff`,
`Referrer-Policy: strict-origin-when-cross-origin` and `frame-ancestors 'none'` (no
page of this tool can be framed by another site).

**Inactive sources** (`source.is_active = 0`) are retired, not private: they leave
`/sources`, `/catalog` and the dashboard pulldown and lose write access, but their
data stays readable by direct URL. To hide data, delete it.

**Registration** has no HTTP endpoint: sources and metrics are added with SQL
(`sql/seed.sql`), and write tokens are set, rotated or revoked with
`python/src/manage_tokens.py` on Toolforge.

---

## Front-end (dashboard)

Served at `/` (https://tss.toolforge.org/). A single page, **data-driven** entirely
from the read API — it reads nothing source-specific in code, so new sources/metrics
appear automatically.

- **Two data houses**, derived from `value_type`: **Activity** (flow — work by tools/bots)
  vs **Inventory** (gauge — URL state on the wikis). A source is Inventory if *all*
  its metrics are gauges. A third house, **Analysis**, holds curated questions from
  `analysis.json` (its `_doc` key documents the format): side-by-side series cards, the
  `daily_heatmap` view (IABot Daily Insights) and the `share_bars` view (100% stacked bars
  per year, e.g. "IABot DB stats").
- **Control panel → Go → result below.** Pick house → source → tables (metrics,
  multi-select) → grain (D/M/Y) → display (grid | chart), plus a single-wiki filter and
  a "summary only" (combined `_all`) toggle.
- **Grid** = wiki × period (sortable columns, per-wiki row + a combined row). Flow shows
  a row **Total**; gauge shows **Latest** (a period-sum of a level is meaningless). A
  `null` cell (no data) renders as `·`, distinct from a real `0`. uniq\* gauges show the
  per-wiki-sum caveat.
- **Chart** = uPlot: **bars** for flow, **line** for gauge (combined, or the filtered wiki).
- **i18n / labels:** every string — UI chrome *and* source/metric labels — comes from
  `messages/<lang>.json` via a `t()` lookup (DB label is the fallback). Change a label =
  edit `en.json`; add a language = add `fr.json`/`de.json` (auto-listed). Locale via
  `?lang=`; numbers are locale-formatted. **Permalinks:** the full control-panel state is
  encoded in the URL.
- Backed by `GET /catalog` (control panel) + `GET /grid` (the matrix).

**Not yet:** the dashboard is currently **unauthenticated** (it reads the already-public
API) — gating it behind login/Wikimedia OAuth, and adding `fr`/`de` catalogs, are future layers.

---

## Setup (one-time)

Run on a Toolforge bastion unless noted. `<dbuser>` is the `user` in
`~/replica.my.cnf` (e.g. `s57719`); the database name is `<dbuser>__tss`.

### 1. Clone the repo as `~/www`
```bash
become tss
git clone https://github.com/greencardamom/tss ~/www
```

### 2. Create the database + load schema/seed
```bash
DB=$(awk -F'= *' '/^user/{print $2"__tss"}' ~/replica.my.cnf)
MY="mariadb --defaults-file=$HOME/replica.my.cnf -h tools.db.svc.wikimedia.cloud"
$MY -e "CREATE DATABASE IF NOT EXISTS \`$DB\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"
$MY "$DB" < ~/www/sql/schema.sql
$MY "$DB" < ~/www/sql/seed.sql
```

### 3. Build the venv (in the python3.11 image — NOT on the bastion)
```bash
toolforge jobs run venvbuild --image python3.11 --mount all --wait \
  --command 'python3 -m venv $HOME/www/python/venv && $HOME/www/python/venv/bin/pip install --no-cache-dir -r $HOME/www/python/src/requirements.txt'
```

### 4. Issue write tokens (store only the hash in the DB; plaintext in a 600 file)
```bash
mkdir -p ~/.config/tss && chmod 700 ~/.config/tss   # all tokens + loader state live here
# eventstreams — token also needed on acre (see step 7)
TOK=$(python3 -c "import secrets;print(secrets.token_hex(32))")
$MY "$DB" -e "UPDATE source SET api_token_hash='$(printf %s "$TOK"|sha256sum|cut -d' ' -f1)' WHERE slug='eventstreams';"
printf %s "$TOK" > ~/.config/tss/token; chmod 600 ~/.config/tss/token

# booksup — used by the pull job on Toolforge
TOK=$(python3 -c "import secrets;print(secrets.token_hex(32))")
$MY "$DB" -e "UPDATE source SET api_token_hash='$(printf %s "$TOK"|sha256sum|cut -d' ' -f1)' WHERE slug='booksup';"
printf %s "$TOK" > ~/.config/tss/token_booksup; chmod 600 ~/.config/tss/token_booksup

# iabotapi — used by the pull job on Toolforge
TOK=$(python3 -c "import secrets;print(secrets.token_hex(32))")
$MY "$DB" -e "UPDATE source SET api_token_hash='$(printf %s "$TOK"|sha256sum|cut -d' ' -f1)' WHERE slug='iabotapi';"
printf %s "$TOK" > ~/.config/tss/token_iabotapi; chmod 600 ~/.config/tss/token_iabotapi
```

The medic sources (`medic_iabotdb`, `medic_enwiki`, `medic_intl`) are loaded from `slater`, so their
tokens live there too (issue on Toolforge, copy down to `~/.config/tss/token_medic_*` on slater,
mode 600 — same pattern as eventstreams in step 6/7).

### 5. Start the webservice
```bash
toolforge jobs load $HOME/www/toolforge-jobs.yaml --job webservice
toolforge jobs show webservice
curl https://tss.toolforge.org/api/v1/health     # {"status":"ok"}
```

### 6. Backfill eventstreams history (on `acre`), then rebuild rollups (Toolforge)
```bash
# on acre — copy the eventstreams token down, then load all history
ssh tools 'become tss cat /data/project/tss/.config/tss/token' > ~/.config/tss/token; chmod 600 ~/.config/tss/token
cd /home/greenc/repos/gh/tss
./loaders/backfill_iabw.py            # ~31M events; resumable + idempotent
                                      # (the *_iabw loaders feed the 'eventstreams'
                                      #  source from acre's IABot EventStreams pipeline)

# on Toolforge — one rebuild over the full event table
toolforge jobs run rebuild-es --image python3.11 --mount all --wait \
  --command '$HOME/www/python/venv/bin/python $HOME/www/python/src/rebuild_rollups.py eventstreams'
```

### 7. Hand off to the live IABW uploader (on `acre`), then add its cron
```bash
cd /home/greenc/repos/gh/tss
./loaders/upload_outbox_iabw.py --init     # seed byte-offsets to current file sizes
# re-tail TODAY's file so rows added after the backfill snapshot aren't skipped
# (replace 158 with today's day-of-year):
python3 -c "import json,os;f=os.path.expanduser('~/.config/tss/outbox_iabw.state');d=json.load(open(f));d['offsets']['2026/158.txt']=0;json.dump(d,open(f,'w'))"
# then add the acre crontab entry from the table below.
```

### 8. BooksUp pull + freshness monitor (Toolforge scheduled jobs)
See the [scheduled jobs](#cron-jobs--scheduled-jobs) table below for the exact
`toolforge jobs run` commands.

---

## Cron jobs / scheduled jobs

Three places run scheduled work: **slater** (the loaders' host crontab — migrated
from acre 2026-09-20), **acre** (only `monitor_tss.awk`, kept on a different host from
the loaders on purpose) and **Toolforge** (the jobs framework). All of these must exist
for a full deployment. slater's crontab runs under tcsh, so redirects are `>>&`.

### slater — host crontab (loaders)

| Schedule | Command | Purpose |
|---|---|---|
| `5,20,35,50 * * * *` | `/home/greenc/repos/gh/tss/loaders/upload_outbox_iabw.py --token-file /home/greenc/.config/tss/token >>& /home/greenc/repos/gh/tss/logs/tss_upload.log` | Tail new eventstreams rows → POST to TSS (live). Runs 5 min after the IABW `cron-run` cycle. Must run where the live iabotwatch db is. |
| `35 3 * * *` | `/home/greenc/repos/gh/tss/loaders/sync_medic_iabotdb.sh >>& /home/greenc/repos/gh/tss/logs/medic_iabotdb.log` | rsync new iabget.done from rabbit's local disk + ingest newly-completed medic projects. |
| `50 3 * * *` | `/home/greenc/repos/gh/tss/loaders/pull_medic_enwiki.py --since-days 60 >>& /home/greenc/repos/gh/tss/logs/medic_enwiki.log` | Compute enwiki-repair stats on rabbit for projects finished in the last 60 days + ingest newly-finished ones. |
| `5 4 * * *` | `/home/greenc/repos/gh/tss/loaders/pull_medic_intl.py >>& /home/greenc/repos/gh/tss/logs/medic_intl.log` | Count MedicI's edits per wiki on rabbit, for finished domains + post new and changed projects. |
| `10 4 * * *` | `/home/greenc/repos/gh/tss/loaders/pull_medic_intl_iabotdb.py >>& /home/greenc/repos/gh/tss/logs/medic_intl_iabotdb.log` | Post MedicI's new IABot-DB inserts and set-alive rows, for finished domains, to `medic_iabotdb`. |
| `35 4 * * *` | `/home/greenc/repos/gh/tss/loaders/pull_arcstat.py --local-file /home/greenc/toolforge/arcstat/db/master.db >>& /home/greenc/repos/gh/tss/logs/arcstat.log` | Daily: re-post arcstat inventory from master.db (deferred) + trigger gauge rebuild. Sites update on their own cron throughout the day, often 1+/day. |
| `5 5 * * *` | `/home/greenc/repos/gh/tss/loaders/pull_numberofurl.py >>& /home/greenc/repos/gh/tss/logs/numberofurl.log` | Daily check: load the new monthly Commons snapshot from the local `datau.tab` (no-op if that snapshot date is already loaded) + gauge rebuild. |
| `30 9 * * *` | `/home/greenc/repos/gh/tss/loaders/pull_iabotdb_dumps.py >>& /home/greenc/repos/gh/tss/logs/iabotdb_dumps.log` | Daily check: post any new IABot-DB dump stats TSV from rabbit (no-op until a new dump lands, about every 45 days) + gauge rebuild. Runs after rabbit's 06:50 `iabotdb_dumpstats` job. |
| `5 3 * * *` | `/home/greenc/repos/gh/tss/scripts/pull_tss_backup.sh >> /home/greenc/repos/gh/tss/logs/backup_pull.log` | Off-site copy of the database dumps made by the Toolforge job `backup-tss` (see Backups). stdout only goes to the log, so problems (failed copy, bad checksum, dumps too old) mail via MAILTO. |

```cron
# TSS uploader — drain new eventstreams rows to TSS, 5 min after each cron-run cycle
5,20,35,50 * * * * /home/greenc/repos/gh/tss/loaders/upload_outbox_iabw.py --token-file /home/greenc/.config/tss/token >>& /home/greenc/repos/gh/tss/logs/tss_upload.log
# WaybackMedic IABot-DB daily sync (rabbit local disk -> TSS)
35 3 * * * /home/greenc/repos/gh/tss/loaders/sync_medic_iabotdb.sh >>& /home/greenc/repos/gh/tss/logs/medic_iabotdb.log
# WaybackMedic enwiki-repair daily sync (remote compute on rabbit -> TSS)
50 3 * * * /home/greenc/repos/gh/tss/loaders/pull_medic_enwiki.py --since-days 60 >>& /home/greenc/repos/gh/tss/logs/medic_enwiki.log
# MedicI edits per wiki, then its own IABot-DB rows (rabbit + sheep's closed list -> TSS)
5 4 * * * /home/greenc/repos/gh/tss/loaders/pull_medic_intl.py >>& /home/greenc/repos/gh/tss/logs/medic_intl.log
10 4 * * * /home/greenc/repos/gh/tss/loaders/pull_medic_intl_iabotdb.py >>& /home/greenc/repos/gh/tss/logs/medic_intl_iabotdb.log
# arcstat archive-URL inventory (gauge) daily sync (master.db -> TSS)
35 4 * * * /home/greenc/repos/gh/tss/loaders/pull_arcstat.py --local-file /home/greenc/toolforge/arcstat/db/master.db >>& /home/greenc/repos/gh/tss/logs/arcstat.log
# numberofurl external-URL inventory (gauge) daily check (Commons .tab -> TSS)
5 5 * * * /home/greenc/repos/gh/tss/loaders/pull_numberofurl.py >>& /home/greenc/repos/gh/tss/logs/numberofurl.log
# iabotdb_dumps IABot-DB dump stats (gauge) daily check (rabbit dumpstats TSVs -> TSS)
30 9 * * * /home/greenc/repos/gh/tss/loaders/pull_iabotdb_dumps.py >>& /home/greenc/repos/gh/tss/logs/iabotdb_dumps.log
# tss database dumps: off-site copy from Toolforge (stderr mails)
5 3 * * * /home/greenc/repos/gh/tss/scripts/pull_tss_backup.sh >> /home/greenc/repos/gh/tss/logs/backup_pull.log
```
The uploader holds a PID lockfile so runs never overlap.

### Toolforge — scheduled jobs (`toolforge jobs run`, as the `tss` tool)

| Job | Schedule | `--emails` | Purpose |
|---|---|---|---|
| `pull-booksup` | `0 2 * * *` | `onfailure` | Pull BooksUp's daily JSONL → TSS. Exits non-zero (→ email) if the source file is missing. |
| `pull-iabotapi` | `30 2 * * *` | `onfailure` (`--retry 3`) | Pull the recent 2 months from the IABot API → TSS (live). Paced at 5/min. |
| `monitor-tss` | `0 */4 * * *` | `onfailure` | Freshness check; emails if eventstreams stale >6h, or booksup/iabotapi >48h, or a source has no data. |
| `backup-tss` | `20 6 * * *` | `onfailure` | Database dump to `~/backups` (image `mariadb`; see Backups). |

```bash
# BooksUp daily pull (runs after BooksUp's own midnight stats job)
toolforge jobs run pull-booksup --image python3.11 --mount all \
  --schedule "0 2 * * *" --emails onfailure \
  --command 'python3 $HOME/www/loaders/pull_booksup.py >> $HOME/www/logs/pull_booksup.log 2>&1'

# IABot API daily pull (recent months, live; paced ~5/min by the adapter)
toolforge jobs run pull-iabotapi --image python3.11 --mount all \
  --schedule "30 2 * * *" --emails onfailure --retry 3 \
  --command 'python3 $HOME/www/loaders/pull_iabotapi.py >> $HOME/www/logs/pull_iabotapi.log 2>&1'

# Hourly freshness monitor (uses the venv python — it needs pymysql)
# --timeout 300 bounds a wedged run: a hung query once ran 2h (see exit codes below).
# No --retry on purpose — a STALE exit is deterministic, so retrying only doubles the
# alert mail; transient ToolsDB errors are already retried in-process.
toolforge jobs run monitor-tss --image python3.11 --mount all \
  --schedule "0 */4 * * *" --emails onfailure --timeout 300 \
  --command '$HOME/www/python/venv/bin/python $HOME/www/python/src/monitor_tss.py >> $HOME/www/logs/monitor_tss.log 2>&1'

# Daily database dump (see Backups)
toolforge jobs run backup-tss --image mariadb --mount all \
  --schedule "20 6 * * *" --emails onfailure --timeout 2400 \
  --command 'bash $HOME/www/scripts/backup_tss.sh >> $HOME/www/logs/backup_tss.log 2>&1'
```

### Job definitions are declarative: `toolforge-jobs.yaml`

The jobs above are defined in `toolforge-jobs.yaml` in this repo. The `toolforge jobs run`
commands shown are the equivalent one-liners, kept for reference. To apply the file:

```bash
become tss toolforge jobs load $HOME/www/toolforge-jobs.yaml
```

`load` updates the jobs in the file and leaves others alone (its help text still says it
flushes every job first, as it once did). Add `--job NAME` to load just one. It stops at the
first error. The file also defines the web service, as the job `webservice`.
`toolforge jobs dump` reads
the LIVE cluster, so if dump and the file disagree, reconcile deliberately rather than assuming
the file is what is running.

**2026-09 schedule/retry changes.** `monitor-tss` went `@hourly` -> every 4 hours: it alerts on a
condition that persists for hours or days, so hourly re-alerting produced ~24 emails/day for one
fault and buried the actionable root-cause email (`pull-iabotapi`, once daily) at a 24:1 ratio.
`pull-iabotapi` gained `--retry 3` for transient IABot blips -- note retry does NOT help a
sustained outage (the Sep 2026 `disabledinterface` case ran ~9 days), and during one it adds
failure events per run. `monitor-tss` still has no retry, deliberately; see the exit codes below.

`monitor-tss` exit codes: `0` fresh, `1` STALE (real data alert), `2` MONITOR ERROR
(ToolsDB unreachable — freshness not checked; infra, not data). It depends on the
`ix_event_freshness (source_id, created_at)` index — see `sql/schema.sql`.

`--emails onfailure` mails the tool's maintainers (registered in toolsadmin) when
the command exits non-zero. Failure-email recurs each run while a source stays
stale; widen the `monitor-tss` schedule if that's noisy.

To change the eventstreams staleness threshold X, recreate `monitor-tss` with
`… monitor_tss.py --eventstreams-hours N` (and `--booksup-hours` / `--iabotapi-hours`).

**One-off jobs** (not scheduled — note: one-off jobs reject `--timeout`):
- `rebuild-es` / `rebuild-iabotapi` — `--wait` rollup rebuilds; run after a
  backfill or whenever rollups need a full recompute.
- `iabotapi-backfill` — full 2015→present history load (paced ~28 min, resumable
  via `~/.config/tss/iabotapi.state`, rollups deferred). Run once, then `rebuild-iabotapi`:

  ```bash
  toolforge jobs run iabotapi-backfill --image python3.11 --mount all --emails onfailure \
    --command 'python3 $HOME/www/loaders/pull_iabotapi.py --backfill >> $HOME/www/logs/iabotapi_backfill.log 2>&1'
  ```

### WaybackMedic (medic_iabotdb)

medic's `iabget.done` logs live on host **rabbit** (local disk; `sheep` is a VM on
rabbit and reaches them via a slow shared-folder NFS — do NOT stream through sheep).
The logs total ~1.9 GB / ~4.8M lines, so always work from a **local copy** on acre.

**Dating is by RUN DATE, per project:** each project's events bucket to the mtime of
its `iabget.orig` (else `iabget.done`) — when the work *ran* — NOT the project-name
(IMPID) date, which is just when the import was created (often months earlier). So
the rsync must copy `iabget.orig` too.

Backfill (one-time), run on acre:
```bash
# copy iabget.done + iabget.orig from rabbit's local disk (fast)
mkdir -p /beater/medic_metaimp
rsync -rt --prune-empty-dirs --include='*/' --include='iabget.done' --include='iabget.orig' \
  --exclude='*' rabbit:/home/greenc/sharedNFS/medic/metaimp/ /beater/medic_metaimp/
# ALWAYS dry-run first (parse + breakdown, no upload, no state) — verify, then hot-run
./loaders/pull_medic_iabotdb.py --dry-run  --local-dir /beater/medic_metaimp
./loaders/pull_medic_iabotdb.py --backfill --local-dir /beater/medic_metaimp   # ~10 min
# rebuild rollups (Toolforge)
toolforge jobs run rebuild-medic --image python3.11 --mount all --wait \
  --command '$HOME/www/python/venv/bin/python $HOME/www/python/src/rebuild_rollups.py medic_iabotdb'
```
Ongoing: the `sync_medic_iabotdb.sh` slater cron (above) pulls a fresh copy from
rabbit (~1 min), ingests newly-completed projects (the per-project done-set in
`~/.config/tss/medic_iabotdb.state` — kept off /beater — skips the rest), and removes its
`/beater` scratch dir on exit so nothing stale is left behind. Not
freshness-monitored (sporadic manual batches would false-alarm). After a manual
backfill, `rm -rf /beater/medic_metaimp` when done (or just let the next sync clear it).

### WaybackMedic (medic_enwiki)

A *different* slice of medic from `medic_iabotdb`: the dead-link **repairs on English
Wikipedia**, one `rabbit:/home/greenc/sharedNFS/medic/meta/<name>.<range>/` directory
per project. A project is "finished" exactly when `discovered.orig` exists (the push
script writes it only after edits land on enwiki); that file's mtime (falling back to
`Documentation`'s) is the event date. Fifteen global metrics are computed straight from
each project's logs — the same numbers the per-project tcsh `stats` script reports, except
`links_moved`:

| metric | from | available since |
|---|---|---|
| `pages_edited` | `wc -l discovered.orig` | ~2015 |
| `archives_added` | `wc -l newialink` + `wc -l newaltarch` (all rows, so history stays continuous) | ~2015 |
| `archives_proactive` | `newialink` rows that, split on `" ---- "` (with the spaces), have 3+ fields and whose last field holds the tag `proactive` — archive added to a **live** link | 2026-09-25 |
| `archives_reactive` | `archives_added` − `archives_proactive`: untagged/old-format rows + all `newaltarch` — archive **repairs a dead link** | ~2015 |
| `status_to_live` | `grep 'url-status live' urlchanger`, **minus** rows ending `urlchanger1.54`/`1.56` (written by a cs12 make-live — an intermediary step, not work done, so not counted anywhere) | 2023-06-09 |
| `status_to_dead` | `grep -c 'url-status dead' urlchanger` | 2024-01-13 |
| `deadlink_removed` | `grep -c 'removed dead link' urlchanger` | 2024-04-12 |
| `deadlink_added` | `grep -Ec 'urlchangerL[.](4\|6)[A-Za-z]?$' urlchanger` (no domain grep: urlchangerL rows are domain-limited at log time) | 2019-11-16 |
| `metadata_changed` | `grep -Ec 'urlchanger5[.](4\|6)$' urlchanger` | 2020-05-03 |
| `links_moved` | URL replacements in `syslog` (see **Moves** below) | 2018-11-19 |
| `soft404_resolved` | `grep -Ec 'urlchanger7.1.[0-9]{1,2}(T\|S)' syslog` | 2024-07-17 |
| `refs_converted` | `grep -Ec 'llmconv1[.][12]$' logllmconv` | `logllmconv` present |
| `usurped` | `grep -Ec 'fixiats20[.][1246]' logiats` | 2020-06-16 |
| `templates_converted` | `wc -l unwindtl` | `unwindtl` present |
| `access_status_added` | `grep -Ec 'urlchangerSUB[.](4\|6)$' urlchanger` — `url-access=subscription/limited` or `{{subscription}}`/`{{limited access}}` added. Match the id only: the text `url-access` also appears in `urlchanger0.0` dumps and `5.7` enrich rows. Not SUB.5/5b, not logiats `iatsWebarchiveAccess` | 2026-09-25 |

**Reactive vs proactive** (the iabotapi terms). Each `newialink` row is
`article----wurl ---- location ---- tags`; `tags` is space-separated and `reactive` or
`proactive`. Old rows have no tags field and are reactive; `newaltarch` has its own
format and is always reactive. A replacement whose new URL is an archive (see **Moves**) is
also an archive added, and reactive, unless one of those two files already lists it. Proactive archives were not logged before tagging (41
closed projects were backfilled on 2026-11-25), so `archives_proactive` starts
2026-09-25 (the first finished projects with proactive rows). From then on an untagged
project is a real 0: only a module rebuilt from the SKELETON after 2026-11-25 writes
proactive rows itself, and the controller backfills every finished batch with
`newialinkbf`. Before the start, `archives_reactive` equals `archives_added`. The
Analysis question "Links fixed on Wikipedia" has two sections: "Dead links fixed"
(`archives_reactive + status_to_dead + usurped`, alongside IABot) and "Links updated
to a new URL" (`links_moved` on its own). `links_moved` counts every URL move: some
old URLs were dead, many still worked through a redirect, and the logs cannot split the
two (medic tries the mapped URL before following the old URL's own redirect), so it is
not counted as a dead-link fix.
Make-live (a cs12 step that undoes a medic error or prepares a cite for later work) is
not work done and is not counted; `status_to_live` excludes the url-status rows it writes.

**Moves** (rules since 2027-01-01). `links_moved` counts `syslog` rows `article----old ---- new
---- … ---- id` whose id is a step that writes the new URL into the article: `urlchanger` 1.1,
4.1, 8.1 (cite, square link, bare), 10.1, 11.3, 19.1 (official website, one-off templates,
match report) and 2.1, 2.1.1, 2.3, 3.1, 5.1, 5.1b, 5.3 (a citation whose archive was replaced
along with the URL). Each article + old + new counts once per project:
- old and new identical: not counted;
- new is an archive and old is not: an archive added, never a move;
- everything else is a move, http→https and one archive address to another (Pandora) included.

It used to count the `7.1.x` lookup rows ("Redirect found", "Found 200"; `stats`'s `convi`).
Those missed every project that maps old to new by rule or table (most of 2018-2024, e.g.
`factfinder`), and counted links that were only looked up: working links left alone
(`deadlinecom2`: 109,038 of 113,408) and redirects found but not used. So `links_moved` no
longer equals `convi`. A new step that writes URLs under another id must be added to the
loader's list.

**Start dates:** each id- or text-matched metric has a start date in the loader's
`START` table, with a one-line reason for each. Before it nothing is sent (a gap on the
chart); from it on, a 0 is a real 0. They are the first project whose logs hold the
feature's own rows. Before 2024, urlchanger/syslog ids were numbered per module and
could mean something else (e.g. 5.5 = "change ref name" in chartstats3), so each start
was checked against sampled rows.

**File-presence = data-presence:** a metric is emitted only when its source log
exists; an absent log (an older project predating that feature) is NO DATA, not a
zero. `links_moved` reads `syslog`, which contains only *this* project's enwiki moves
— the iabot-system moves (digit-prefixed entries in the per-domain softredir cache)
are logged elsewhere and counted under `medic_iabotdb`, so there's no double-count.
(We skip running `stats` itself because it needs sheep-only softredir rulesets + a
per-project arg, and the oldest projects predate `stats` entirely.)

Compute happens **on rabbit over a single `ssh … bash -s` stream** (the big
`syslog`/`urlchanger` files never cross the network and nothing is copied to /beater);
the adapter receives one compact summary line per project.

Backfill / full re-send, run on slater — ALWAYS dry-run first. Adding a metric means a
full re-send: apply `sql/seed.sql` on Toolforge FIRST (the API rejects the whole batch
with 422 on an unknown metric slug), then clear the done-set so every project is re-read:
```bash
cd /home/greenc/repos/gh/tss
./loaders/pull_medic_enwiki.py --dry-run --state ''    # per-metric x year table, no upload, ignores the done-set
rm ~/.config/tss/medic_enwiki.state                     # re-send every project
./loaders/pull_medic_enwiki.py --backfill              # all finished projects, rollups deferred
# rebuild rollups (Toolforge)
toolforge jobs run rebuild-medic-enwiki --image python3.11 --mount all --wait \
  --command '$HOME/www/python/venv/bin/python $HOME/www/python/src/rebuild_rollups.py medic_enwiki'
# only now deploy the web files (groups.json, en.json, analysis.json): tsssave.sh
```
A re-send updates rows in place: the unique key is `(source, ext_key, ts)`, `ext_key =
<project>:<metric>`, and `ts` is `discovered.orig`'s mtime. **Never touch
`discovered.orig`** — a new mtime is a new `ts`, which makes a second row instead of
an update.

Ongoing: the `pull_medic_enwiki.py --since-days 60` slater cron (above, 03:50) recomputes
only recently-finished projects and posts the new ones (per-project done-set in
`~/.config/tss/medic_enwiki.state` skips the rest). Idempotent and checkpointed, so a
crash/re-run re-reads the fast stream and re-sends nothing. Not freshness-monitored
(sporadic manual batches would false-alarm).

### WaybackMedic (medic_intl)

MedicI is WaybackMedic's international version: it edits every wiki except enwiki, and does
less than Medic. It has one folder per domain and wiki,
`rabbit:/home/greenc/sharedNFS/medici/meta/<id>/<id>.<range>.<wiki>/`. `pull_medic_intl.py`
counts them with the rules of WaybackMedic's `scripts/stats.medici`, but per wiki (`entity` =
dbname). Only rows of saved articles count:

| metric | from |
|---|---|
| `pages_edited` | names in `discovered.done` |
| `links_moved` | `move` rows in `medici.changes` + `medici.changes.saved` |
| `status_to_live` | `move` rows noted `status X to Y` or `status X removed` |
| `status_live_added` | `move` rows noted `status added...` |
| `status_to_dead` | `deadtag` rows noted `status set to ...` |
| `deadlink_added` | the other `deadtag` rows |

- **Finished domains only.** A project is loaded when it and its domain are both in
  `sheep:~/mi/midb/closed.tsv` (rabbit reads it over ssh). If the list can't be read or is
  empty, nothing is sent. A project whose counts change later (`midget redo`) is sent again.
- **Date** = the first `push2wiki end` in the project's `runlog`, never a file mtime: a redo
  moves mtimes, and a new date would make a second row (`ts` is in the unique key).
- **Wikis are not listed anywhere.** The end of the folder name gives the wiki: `es` =
  eswiki; `es.wikisource` or `eswikisource` = eswikisource; `commonswiki`. It must be in
  `wikinames.json`, or the project is held back with a warning until it is.
- **IABot DB.** MedicI's IMP batches are in Medic's `metaimp/`, so `medic_iabotdb` already has
  them: never add them here. Its other two IABot logs (`gapinsert.log`, urls new to IABot;
  `newalive.log`, urls set to alive) go to `medic_iabotdb` through
  `pull_medic_intl_iabotdb.py`, as `records_added` + `set_permadead`/`set_paywall`, and `set_alive`.

First load, on slater, after applying `sql/seed.sql` on Toolforge and issuing the token:
```bash
./loaders/pull_medic_intl.py --dry-run           # compare with stats.medici
./loaders/pull_medic_intl.py                     # about 7,000 events, live rollups
./loaders/pull_medic_intl_iabotdb.py --dry-run
./loaders/pull_medic_intl_iabotdb.py
# only now deploy the web files (groups.json, en.json, analysis.json): tsssave.sh
```
Not freshness-monitored (it depends on when domains close).

### arcstat (the gauge source)

Archive-URL **inventory** (levels, not work-per-period): one line per `(site, reading)`
in `quepasa:~/toolforge/arcstat/db/master.db` —
`<site> <YYYYMMDD> <content_pages> <v1|…|v16>`. The 16 pipe positions map (in order) to
`wayback_links, pages_wayback, altarchive_links, pages_altarchive, archiveis_links,
pages_archiveis, webcite_links, pages_webcite, googlebooks_links, media_texts,
media_audio, media_movies, media_image, media_other, media_texts_paged, media_dark`;
the leading count is `content_pages`. **Presence = data:** older rows have only 15
positions (field 16 `media_dark` was added later) → no `media_dark` event for those,
not a 0. Truncated lines (<15 positions) are skipped + reported.

**Gauge handling — the one thing that's different from every other source.** These are
`value_type=gauge, default_agg=last`. Two aggregation axes:
- across **time** (day→month→year): the **last** reading in the period (never sum — a
  level summed over months is nonsense);
- across **wikis** (the `_all` total): **sum** of each wiki's last reading.

Only `rebuild_source` honors this (`rollup._rebuild_last`, MariaDB window functions);
the live per-write `recompute()` path is **sum-only**. So gauge sources MUST post with
`?rollup=defer` and then rebuild — which `pull_arcstat.py` does automatically. (For an
all-`sum` source the rebuild SQL is byte-identical to the pre-gauge engine, so existing
sources are unaffected — verified by rebuild-and-compare.)

master.db is tiny (~4k lines), so there's **no checkpoint**: each run re-posts every
line (idempotent via `ext_key = <site>:<date>:<metric>`) and rebuilds the whole source.

Load (on acre) — dry-run prints a per-metric summary incl. "current inventory" (sum of
each site's latest reading) to eyeball against the dashboard totals:
```bash
cd /home/greenc/repos/gh/tss
./loaders/pull_arcstat.py --dry-run                 # parse + summary, no upload
./loaders/pull_arcstat.py --no-rebuild              # post (deferred); rebuild via the job:
toolforge jobs run rebuild-arcstat --image python3.11 --mount all --wait \
  --command '$HOME/www/python/venv/bin/python $HOME/www/python/src/rebuild_rollups.py arcstat'
```
Ongoing: the daily acre cron (above) runs `pull_arcstat.py` with no flags — post
(deferred) then trigger the gauge rebuild via the API. Not freshness-monitored.

### numberofurl (gauge, from Commons)

URL **inventory** across ~850 Wikimedia wikis — a gauge like arcstat, but the
data is a Commons **tabular** page, `Data:Wikipedia_statistics/exturls.tab` (a JSON
object: `schema.fields` + `data` rows), regenerated ~monthly (the 15th) by the
numberofurl bot on acre, which also drops a local copy at
`~/toolforge/numberofurl/datau.tab`. Metric slugs are the `.tab` field names verbatim.
There's no per-row date — a snapshot's date comes from the `.tab` description
("Last update: …") for the local file, or the revision timestamp when backfilling.
The `total.*` rows are aggregates and are **skipped** (TSS computes `_all`).

Reads of a *main* WMF API (commons.wikimedia.org) require a policy User-Agent or you
get HTTP 403 — handled by `loaders/tss_wiki.py` (policy UA + escalating `maxlag`,
ported from bup's `wiki.py`). 

**uniq\* caveat (5 metrics).** Per-site `uniq*` = unique-within-that-wiki (correct).
But unique counts **don't sum across wikis** (the same URL recurs on many), so the
combined `_all` for `uniq*` is a *sum of per-wiki uniques* — an overcount (~+40%) vs
true global-dedup. The real global uniques live only in the page's `total.all` row and
are deliberately **not** loaded (too expensive to compute cross-wiki; out of scope).
Read `uniq*` per-site; treat their `_all` as an upper bound. The other 11 metrics
aggregate cleanly (`_all` == the file's `total.all`).

Backfill (one-time), on acre — history is the Commons page's revisions, gated to the
first reliable snapshot (2025-10-18; earlier revisions are setup churn):
```bash
cd /home/greenc/repos/gh/tss
./loaders/pull_numberofurl.py --backfill --dry-run    # lists snapshots + parse check
./loaders/pull_numberofurl.py --backfill --no-rebuild # post all snapshots (deferred)
toolforge jobs run rebuild-numberofurl --image python3.11 --mount all --wait \
  --command '$HOME/www/python/venv/bin/python $HOME/www/python/src/rebuild_rollups.py numberofurl'
```
Ongoing: the daily acre cron runs `pull_numberofurl.py` (no flags) — reads the local
`datau.tab`, and if its snapshot date isn't already in `~/.config/tss/numberofurl.state`,
posts it (deferred) + triggers the gauge rebuild. So the daily run is a cheap no-op
until the monthly file changes. Not freshness-monitored.

### iabotdb_dumps (gauge, global, from IABot-DB dumps)

Point-in-time levels of the **IABot URL database**. `impdump` (sheep cron) downloads a dump
about every 45 days to `rabbit:~/sharedNFS/medic/metaimp/dat/imp<YYYYMMDD>{a,md}.dat.COMPLETE`:
`a` = URLs with no archive URL, `md` = URLs with one. The two halves of a snapshot can land
days apart. They are up to ~16 GB each (163 GB for the 22 dumps to 2026-11), so they are parsed **on rabbit** by WaybackMedic's
`iabotdb_dumpstats.awk` (authored on sheep, reaches rabbit through fleetsync). Its driver,
`iabotdb_dumpstats_cron.awk` (rabbit cron 06:50, one dump at a time, `nice 19`), reduces
each new dump to a small TSV in `dat/dumpstats/` (counts per status, per archive host,
per status x host). A dump that fails its checks gets a `.failed` marker and is not retried.
This loader reads those TSVs over one `ssh rabbit` stream. No dump crosses the network.

**Metrics (81, all `gauge`/`last`, no entity):**
- `total_urls`, `noarch_urls` (the `a` dump), `arch_urls` (the `md` dump);
- `noarch_<status>` and `arch_<status>` for the 7 statuses `alive dead dying unknown
  paywalled permadead permalive`. The dumps say `blacklisted`/`whitelisted`; the loader
  renames them to permadead/permalive, and the TSVs keep the raw words;
- `arch_<provider>` for `wayback archivetoday archiveit webcite permacc ghostarchive wikiwix
  other`, and `arch_<provider>_<status>` for each pair.

Hosts are grouped into providers **in the loader** (`PROVIDERS`: exact or subdomain match;
anything else is `other`), not in the parser. So splitting a provider out of `other` needs
no re-parse: add it to `PROVIDERS`, regenerate the seed, update `groups.json`, re-send.
`--hosts` shows which hosts currently land in `other`.

**Dates:** each snapshot's date is its dump date. A date with only an `md` dump (2017-2018,
2019-10) posts only the md metrics, so `total_urls`/`noarch_*` show a gap there, not a dip;
`total_urls` is posted once both halves exist. Year grain shows the last dump of the year,
so a short-lived value can hide at year grain: the 2018-05 wikiwix spike (1.44M) shows
only at month grain.

The seed block in `sql/seed.sql` is **generated**. Edit the loader's tables, not the SQL:
```bash
cd /home/greenc/repos/gh/tss/loaders
./pull_iabotdb_dumps.py --dry-run       # per-date table + checks (status/provider sums == total)
./pull_iabotdb_dumps.py --hosts         # hosts that land in 'other'
./pull_iabotdb_dumps.py --print-seed    # the seed.sql block
```
Full re-send (after adding a provider): apply `sql/seed.sql` on Toolforge first (422 on
an unknown slug), move `~/.config/tss/iabotdb_dumps.state` aside, run the loader with no
flags. It re-posts every TSV (`ext_key = <date>:<metric>`, so values are updated in place)
and rebuilds. Then deploy the web files (`groups.json`, `en.json`) with `tsssave.sh`.

Ongoing: the 09:30 slater cron (above) posts any TSV not in the state file, then triggers
the gauge rebuild. Not freshness-monitored (new dumps are irregular).

---

## Operations

**Redeploy code:** `./tsssave.sh "message"` — commits, pushes to GitHub, pulls on
Toolforge, restarts the web service. (One-time clone in setup step 1 first.)

**Web service:** a Toolforge webservice job named `webservice` (see `toolforge-jobs.yaml`).
Restart it with `become tss bash /data/project/tss/www/scripts/restart_web.sh`, which `tsssave.sh` and
`monitor_tss.awk` (acre) also use. A restart, so every deploy, takes the site down for about
30 seconds (measured 2027-01-01): a job stops the old pod before starting the new one. The script handles the older `webservice` command's setup too,
which Toolforge is retiring ([T431421](https://phabricator.wikimedia.org/T431421)). To switch
from that to the job: `webservice stop`, then the `load` command in setup step 5. To go back:
`toolforge jobs delete webservice`, then `webservice python3.11 start`.

**Token leak guard.** Everything in this directory is published: `tsssave.sh` and acre's
nightly push both commit the whole tree. The git hooks on acre (`Fleetsync/githooks`,
enabled for every repo by `core.hooksPath`) refuse a commit or push containing any value
from acre's `~/scripts/secrets`. The tss write tokens are not stored there: they live only
where their loaders run (`~/.config/tss/token*` on slater and on Toolforge), so the
hooks cannot know their values. Instead this repo, and only this repo, has a shape check
set in acre's `.git/config` (never pushed):

```bash
git config --add secretscan.pattern '[0-9a-fA-F]{64}'   # every write token is token_hex(32)
```

Any 64-hex-character string in a tracked file, or in a commit being pushed, blocks it and
emails an alert naming the file (never the value). Copying the tokens to acre was
considered and rejected: copies on a third host, kept current by hand or by a sync job,
to protect a secret whose leak is undone by one `manage_tokens.py rotate`.
If a real need for a 64-hex string in this repo arises (a checksum, say), write it
differently or drop the setting with `git config --unset-all secretscan.pattern`.
Check by hand: `python3 ~/repos/gh/Fleetsync/githooks/secretscan.py report ~/repos/gh/tss`.

**Backups.** WMCS keeps no backups of ToolsDB and advises keeping them off Toolforge
([ToolsDB help](https://wikitech.wikimedia.org/wiki/Help:Toolforge/ToolsDB), "Backups"). So:

- The Toolforge job `backup-tss` (`scripts/backup_tss.sh`, 06:20 UTC) dumps `source`,
  `metric` and `rollup` daily as `tss-core-DATE.sql.gz`, and `event` weekly (Sunday UTC)
  as `tss-event-DATE.sql.gz`. It reads from the read-only replica, writes `~/backups` mode
  600 with a `.sha256` per file, and keeps only the newest 2 core and 1 event dump there.
  Run `bash ~/www/scripts/backup_tss.sh --event` (as a `mariadb`-image job) to force an
  event dump.
- slater (`scripts/pull_tss_backup.sh`, 03:05 local) copies new dumps to
  `~/backups/tss`, checks each against its `.sha256`, keeps 7 core and 4 event dumps, and
  mails (stderr) if a copy fails or the newest core dump is over 2 days old, or the
  newest event dump over 8.
- Sizes, Dec 2026: core 18 MB (12 s), event 526 MB (207 s, 47.3M rows). A test restore
  of both into an empty MariaDB 10.6 took 41 s + 15 min and matched every row count.

The rollups can be rebuilt from `event` (`rebuild_rollups.py`); `event` cannot be rebuilt
from anything, which is why it is backed up too. The dumps hold `source.api_token_hash`,
not tokens. The write tokens themselves are not backed up: a lost token file is replaced
with `manage_tokens.py rotate` and a copy to the loader's host.

Restore (into the tool's database, or a new empty one; core first):

```bash
zcat tss-core-DATE.sql.gz  | mariadb --defaults-file=~/replica.my.cnf -h tools.db.svc.wikimedia.cloud DBNAME
zcat tss-event-DATE.sql.gz | mariadb --defaults-file=~/replica.my.cnf -h tools.db.svc.wikimedia.cloud DBNAME
```

Each dump drops and recreates its tables. Events posted after the event dump must be
re-sent by their loaders (`ext_key` makes re-sending safe): `pull_iabotapi` re-sends 2
months each run and `pull_medic_enwiki` 60 days; the IABW uploader can be rewound by its
outbox state offsets (see step 7). Then rebuild rollups.

**Rebuild rollups for a source** (set-based, fast; run as a job to avoid the HTTP
timeout on large sources):
```bash
toolforge jobs run rebuild-<src> --image python3.11 --mount all --wait \
  --command '$HOME/www/python/venv/bin/python $HOME/www/python/src/rebuild_rollups.py <slug>'
```

**Check freshness manually:**
```bash
toolforge jobs run monitor-once --image python3.11 --mount all --wait \
  --command '$HOME/www/python/venv/bin/python $HOME/www/python/src/monitor_tss.py'
# (then: toolforge jobs delete monitor-once)
```

**Backfill is resumable:** `backfill_iabw.py` records progress in
`~/.config/tss/backfill_iabw.state`; re-running skips finished files. The uploader
records byte offsets in `~/.config/tss/outbox_iabw.state`.

**Tokens:** each plaintext token lives only on the host whose loader uses it, mode 600,
never in git; the DB holds only its SHA-256 hash.
- tss tool on Toolforge: `~/.config/tss/token_booksup`, `~/.config/tss/token_iabotapi`.
- slater: `~/.config/tss/token` (eventstreams), `token_arcstat`, `token_medic_iabotdb`,
  `token_medic_enwiki`, `token_medic_intl`, `token_numberofurl`, `token_iabotdb_dumps`.

`manage_tokens.py rotate` writes the new token on Toolforge. For a slater source, copy it
down (`ssh tools 'become tss cat …' > ~/.config/tss/…`), confirm the loader works, then
delete the Toolforge copy (SCOPE-SECURITY N1, Dec 2026).

---

## Gotchas

- **Bastion is Python 3.13, the runtime is 3.11.** Anything using the venv
  (venv build, `rebuild_rollups.py`, `monitor_tss.py`) must run as a
  `toolforge jobs run --image python3.11` job, not directly on the bastion
  (the venv python won't import its packages there).
- **`toolforge jobs run --wait` can return before the job's DB transaction
  commits.** When verifying a rebuild, give it a moment / re-check; don't
  `jobs delete` a job you just `--wait`-ed on until it's confirmed done.
- **Adding a new source is data, not a migration:** register it in `source` +
  `metric` (`sql/seed.sql`), give it a token (`manage_tokens.py rotate`), and POST events — no schema
  change. BooksUp was added exactly this way.

---

## License

Code is GPL-3.0; documentation is CC BY-SA 4.0. See [LICENSE.md](LICENSE.md).
