# TSS Overview

What TSS is and where its figures come from

(as of 31 December 2026\)

This short (mostly tables) introduction is for someone new to TARB who is meeting TSS for the first time.

## What TSS is

TSS (TARB Stats Server) is a data platform designed to store values over time. It collects 17 datasets from other programs that record the work done on wikis by TARB tools and other editors. It then computes and serves daily, monthly, and yearly figures for each one through a dashboard ([tss.toolforge.org](https://tss.toolforge.org)) and a public API.

Eleven **activity** datasets track the work done by bots and users, on each wiki and across all covered wikis. These figures measure actions, like links added or page edits, which can be summed over a time period.

Six **inventory** datasets offer snapshots: three of the archive links and archive.org media on the covered wikis, and three of the links stored in IABot’s own database. These measure only what links were present, not when or how they got there. Like bank statements, they should be compared, not added.

## The activity being tracked

Three of the eleven activity datasets track links added by human editors or bots other than TARB’s. The other eight track the work of four TARB tools:

| Working tool | What it does |
| :---- | :---- |
| InternetArchiveBot (IABot) | Adds archived copies to broken and working links, on more than 400 wikis |
| WaybackMedic | Fixes link problems IABot misses, on English Wikipedia, on more than 150 other wikis, and in IABot’s database of links and their archived copies |
| LAMP | A bot that links citations to books and other items held at archive.org, on over 200 wikis |
| BooksUp | A website and gadget (an add-on to the Wikipedia edit window) that let human editors add LAMP’s suggested book and journal links |

## The raw data pipelines

TSS does not produce any of its raw data. It relies on other programs, most of which run on external servers, to record the raw data it stores. Each recording tool has a loader script (WaybackMedic has five) that sends its records on a schedule to TSS’s write API. Every raw record is stored in an event table, and TSS computes daily, monthly, and yearly figures into a rollup table, which the dashboard and the public API read.

The recording tools listed below only partially overlap with the working tools above. IABotWatch, arcstat, and Numberofurl only record so they are new in this list. Meanwhile, LAMP has no loader of its own: its links are counted by IABotWatch. Despite its name, IABotWatch continuously watches Wikimedia’s edit stream (EventStreams), and records six datasets, only one of which covers IABot.

| Recording tool | Loader script |
| :---- | :---- |
| **InternetArchiveBot** (IABot) → | pull\_iabotapi.py |
| **WaybackMedic** (English Wikipedia) → | pull\_medic\_enwiki.py |
| **WaybackMedic** (other wikis) → | pull\_medic\_intl.py |
| **WaybackMedic** (IABot’s database) → | sync\_medic\_iabotdb.sh |
| **WaybackMedic** (IABot’s database, from its work on other wikis) → | pull\_medic\_intl\_iabotdb.py |
| **BooksUp** → | pull\_booksup.py |
| **IABotWatch** (reads the edit stream) \- six datasets → | upload\_outbox\_iabw.py |
| **arcstat** \- two datasets → | pull\_arcstat.py |
| **Numberofurl** → | pull\_numberofurl.py |
| **WaybackMedic** (IABot database dumps) → | pull\_iabotdb\_dumps.py |

## The 17 datasets

The tables below list the 17 datasets by the names TSS uses, grouped by where their figures come from.

### Tools that keep their own statistics (activity)

IABot, WaybackMedic, and BooksUp each record their own work, and their loaders copy those figures to TSS once a day.

| Dataset | Dataset ID | What it counts |
| :---- | :---- | :---- |
| Internet Archive Bot (via bot API) | iabotapi | Links and edits by the IABot account, on all wikis |
| WaybackMedic on English Wikipedia | medic\_enwiki | WaybackMedic’s repairs on English Wikipedia |
| WaybackMedic on other wikis | medic\_intl | WaybackMedic’s repairs on wikis other than English Wikipedia, by wiki |
| WaybackMedic on IABot DB | medic\_iabotdb | WaybackMedic’s changes to IABot’s database |
| BooksUp website and gadget | booksup | Edits, links and API calls through BooksUp |

### Counted from the edit stream (activity)

IABotWatch records edits where a bot or user adds a Wayback link (a link to a page saved in the Internet Archive’s Wayback Machine) or an archive.org link. Its loader sends these counts to TSS every 15 minutes. The IABot row here is a second count of IABot’s work; the TSS site points to iabotapi for more precision.

| Dataset | Dataset ID | What it counts |
| :---- | :---- | :---- |
| Internet Archive Bot (via EventStream API) | es\_iabot\_wayback | Wayback links added by IABot |
| Wayback links added by Users | es\_user\_wayback | Wayback links added by human editors |
| Wayback links added by User Bots | es\_otherbot\_wayback | Wayback links added by bots other than IABot |
| Book links added by LAMP | es\_lamp | archive.org book links added by LAMP bot |
| Journal links added by LAMP | es\_lamp\_sim | Serials in Microform (SIM) links added by LAMP bot |
| Book & Journal links added by Users | es\_media\_users | archive.org book and journal links added by other editors (not LAMP) |

### Snapshots of what’s on the wikis (inventory)

Two programs count the links present on the wikis. arcstat scans live pages on \~66 of the largest wikis since 2019\. Numberofurl counts links on all \~850 Wikimedia wikis since October 2025, using Wikimedia’s replica databases (public copies of each wiki’s database). A month’s figure is the last reading in that month.

| Dataset | Dataset ID | What it counts |
| :---- | :---- | :---- |
| Archive URL Counts (version 1\) | arcstat\_links | Archive links (Wayback and other archives) on \~66 large wikis |
| Archive URL Counts (version 2\) | numberofurl | Archive links and other external links on \~850 wikis |
| Book and Journal Counts | arcstat\_media | archive.org texts, audio, movies, etc., plus Google Books links, cited on \~66 large wikis |

### Snapshots of IABot’s database (inventory)

IABot keeps a database of the links it has checked, with each link’s status and its archived copy, if it has one. About every 45 days, a copy of that database is downloaded and WaybackMedic scripts count what it holds. These figures cover the whole database, not single wikis, and go back to 2017.

| Dataset | Dataset ID | What it counts |
| :---- | :---- | :---- |
| IABot DB (totals) | iabotdb\_totals | Links in IABot’s database, with and without an archived copy, by status (alive, dead, dying, unknown, paywalled, permadead, permalive) |
| IABot DB (providers) | iabotdb\_providers | Archived copies in the database, by archive (Wayback Machine, archive.today, Archive-It, WebCite, Perma.cc, Ghostarchive, Wikiwix, other) |
| IABot DB (providers x status) | iabotdb\_provstatus | Archived copies by archive and link status |

## Getting the numbers

* **Dashboard ([tss.toolforge.org](https://tss.toolforge.org)):** choose the Activity or Inventory view, pick a dataset, and see its metrics as a table by wiki and period, a trend chart, or a ranking. A third view, Analysis, has cross-tool reports that combine datasets.  
* **API ([https\://tss.toolforge.org/api/v1](https://tss.toolforge.org/api/v1), no login):** the API offers the same figures as the dashboard with some added functionality. It is possible to query any desired date range, and it is also possible to query /events for raw records. Its documentation page is at [tss.toolforge.org/api](https://tss.toolforge.org/api), linked at the top right of the home page.

## Where to go next

* **Code:** TSS’s code is public at [github.com/greencardamom/tss](https://github.com/greencardamom/tss).

