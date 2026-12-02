# DATA GURU — Indian Mandi Price Portal

Ask a question in plain English (or by voice) about Indian agricultural wholesale mandi prices (`₹/quintal`) and get a streamed AI answer, key price takeaways, interactive charts, a sortable table, and a wholesale lot calculator — all backed by your own local SQLite database.

**Runs with zero API keys out of the box.** Add a free Groq key to unlock live LLM → SQL generation, token-by-token SSE streaming, and Groq Whisper voice search — or plug in `data.gov.in` to sync live AGMARKNET mandi rates.

## Demo Video

Watch the walkthrough of the portal — direct city price lookups, interactive Bar/Line chart switching, multi-turn conversational follow-ups, and the wholesale quintal-only policy:

https://github.com/user-attachments/assets/b0ad6837-6f30-4018-8179-5c75465f9fd0

*Prefer the raw file? [Download docs/demo.mp4](docs/demo.mp4)*

---

## Screenshots

![Home — Obsidian Dark Studio](docs/v2-home.png)

![Market Rate Breakdown & Chart](docs/v2-result.png)

![21-Day Price Trend](docs/v2-trend.png)

![Multi-Turn Follow-Up Conversation](docs/v2-followup.png)

---

## Quick Start (One Command — Windows, macOS & Linux)

**Prerequisites:** Python 3.10+, Node.js 18+, Git.

```bash
git clone https://github.com/Anirudh1017/data-guru.git
cd data-guru
npm start
```

Open **http://127.0.0.1:5173** in your browser.

### What `npm start` does automatically on any machine
- **Adapts to your Python environment:** automatically finds a local `.venv` / `venv` (Windows `Scripts/python.exe` or POSIX `bin/python`) or `python3` / `python` / `py -3` on `PATH`.
- **Auto-installs missing dependencies:** installs `backend/requirements.txt` and `frontend/node_modules` if they aren't present yet.
- **Auto-seeds the database:** runs `backend/seed_data.py` if `backend/data_guru.db` does not exist yet (924 records across 21 days, 12 states, 6 commodities).
- **Runs both servers in one terminal:** launches FastAPI (`127.0.0.1:8000`) and Vite (`127.0.0.1:5173`) together with prefixed `[backend]` / `[frontend]` logs. Press **`Ctrl+C`** once to stop both cleanly.

> **Other launcher options:**
> - `npm run setup` — install dependencies & seed SQLite without starting servers.
> - `node scripts/start.mjs --no-reload` — run backend without auto-reload.
> - `run.bat` — Windows double-click wrapper around `node scripts/start.mjs`.
> - Custom ports: set `API_PORT=8000` / `WEB_PORT=5173` before running `npm start`.

<details>
<summary>Manual two-terminal setup (optional)</summary>

```bash
# Terminal 1 — Backend
cd backend
pip install -r requirements.txt
python seed_data.py          # 924 rows, 21 days, 6 commodities -> data_guru.db (gitignored)
python -m uvicorn main:app --host 127.0.0.1 --port 8000 --reload

# Terminal 2 — Frontend
cd frontend
npm install
npm run dev -- --host 127.0.0.1 --port 5173
```

</details>

> **Note:** `backend/data_guru.db` and `backend/.env` are **gitignored** and never pushed to GitHub. `npm start` automatically regenerates `data_guru.db` on first run, and you can optionally create `backend/.env` for live AI & voice (see below).

---

## API Keys — Optional Upgrades

Copy the template and fill in what you need (all keys are optional — the app runs immediately with local deterministic rules):

```bash
# Windows (PowerShell / CMD)
copy backend\.env.example backend\.env

# macOS / Linux
cp backend/.env.example backend/.env
```

**Never commit `backend/.env`** — it is already in `.gitignore`.

### 1. Groq (LLM + Voice Transcription) — Recommended, Free Tier

- Sign up / sign in: https://console.groq.com
- Create an API key: https://console.groq.com/keys (starts with `gsk_`)
- In `backend/.env`:
  ```ini
  LLM_PROVIDER=groq
  LLM_API_KEY=gsk_xxxxxx...
  LLM_MODEL=openai/gpt-oss-120b
  LLM_SUMMARY=true
  ```
- This single key powers **both** LLM SQL + streamed answers (`openai/gpt-oss-120b`) and voice search (`whisper-large-v3-turbo`).

### 2. Other OpenAI-Compatible LLM Providers

| Provider | Sign up / key | Default model |
|---|---|---|
| `groq` | https://console.groq.com/keys | `openai/gpt-oss-120b` |
| `openai` | https://platform.openai.com/api-keys | `gpt-4o-mini` |
| `together` | https://api.together.ai/settings/api-keys | `meta-llama/Llama-3.3-70B-Instruct-Turbo` |
| `openrouter` | https://openrouter.ai/keys | `openai/gpt-4o-mini` |
| `gemini` | https://aistudio.google.com/app/apikey | `gemini-2.0-flash` |
| `ollama` | Local (no key required) | `llama3.1` |

### 3. Live AGMARKNET Mandi Prices (`data.gov.in`, optional)

- Register at https://data.gov.in → **My Account → API Key**
- Add `DATA_GOV_API_KEY=xxxxxx` to `backend/.env`
- Sync live rates: `cd backend && python fetch_daily.py` (date-scoped upserts; safe to run daily via Task Scheduler / cron).

### Which keys do I need?

| Goal | Keys to add |
|---|---|
| Instant local mandi lookups & charts | None — works out of the box |
| Live AI SQL + streamed plain-English summaries | `LLM_API_KEY` (Groq or any provider above) |
| Voice search (mic button) | Groq key (`whisper-large-v3-turbo`) — otherwise falls back to browser Web Speech (`en-IN`) |
| Live daily AGMARKNET data sync | `DATA_GOV_API_KEY` |

---

## Key Features

| Feature | Details |
|---|---|
| **Obsidian Dark & Gallery Light Themes** | High-contrast dark studio default with a one-click topbar Light/Dark toggle and theme-calibrated Recharts charts |
| **Async SSE Streaming & SQL Caching** | `POST /api/ask/stream` delivers structured highlights, charts, and tables immediately, then streams crisp AI summaries token-by-token (repeat SQL queries serve data in ~2ms via LRU+TTL cache) |
| **Live Crop Snapshot Tray** | Hover/click **Tracked Crops** to see all 6 crops' latest average modal price (`₹/qtl`) and 21-day movement (`%`) via cached `GET /api/snapshot` |
| **Quick State & Crop Comparison** | **Compare** popover supports **By States** (2–3 states + one-click swap) and **By Crops** (2–4 crops, All India or state-scoped) with automatic **Price spread** takeaways |
| **Wholesale Lot Calculator** | On-demand quintal (`₹/qtl`) calculator on every result sheet with `1 / 5 / 10 / 25 / 50 qtl` presets, transport/fee deductions, net realization, and spread savings |
| **Sortable & Filterable Tables + CSV** | Click any column header to sort, filter rows inline on larger tables, and export the active view to CSV |
| **Saved Watchlist, Share & Print/PDF** | Pin recurring queries to **Saved**, copy direct `?q=...` share links, copy summaries, or print/save a clean formal wholesale report (`@media print`) |
| **Voice Search (Groq Whisper + Fallback)** | One-click mic with VAD silence detection via `POST /api/transcribe` (`whisper-large-v3-turbo`), primed with Indian mandi vocabulary |
| **Conversational Follow-Ups** | Multi-turn context ("And in Kerala?") inherits commodity and intent while collapsing previous turns cleanly |
| **Wholesale Quintal-Only Guardrail** | Consistently quotes wholesale AGMARKNET rates in `₹/quintal` and clarifies that retail `kg`/`gms` rates are only offered by retail stores |

---

## Architecture & Safety Model

```
POST /api/ask/stream  {question, history}
        │
        ├── LLM configured?  ── agenerate_sql (LRU cache + json_object + low reasoning)
        │                       ── sql_guard validates single read-only SELECT over
        │                          mandi_prices, LIMIT <= 200, step + time budget
        │                       ── execute on read-only SQLite connection
        │                       ── emit SSE `data` immediately (highlights, chart, table)
        │                       ── stream highlight-grounded summary via SSE `delta` -> `done`
        │
        └── No LLM / unsafe SQL / provider down
                                ▼
                      deterministic rule parser → query builder (instant fallback)
```

`sql_guard.py` rejects stacked statements, SQL comments, writes, DDL, `PRAGMA`, non-`mandi_prices` tables, and oversized `LIMIT`s, then executes on a `mode=ro` SQLite connection with step and timeout budgets.

---

## Tests

```bash
# Backend streaming, caching, snapshot & prompt sanitization tests
cd backend && python test_stream.py

# Backend V2 intents, trends, follow-ups, SQL guard, LLM fallback & Whisper STT
cd backend && python test_v2.py

# data.gov.in pagination & normalization tests
cd backend && python test_sync.py

# Frontend TypeScript + production bundle build
npm run build

# End-to-end 37-check headless browser verification (with servers running via `npm start`)
cd frontend && npm run verify
```

---

## Project Layout

```
package.json             Cross-platform root scripts (`npm start`, `npm run setup`, `npm run build`)
scripts/start.mjs        Cross-platform launcher (auto-detects Python/venv, seeds DB, runs API + Web)
run.bat                  Windows double-click wrapper for `scripts/start.mjs`
backend/
  main.py                FastAPI app: /api/ask/stream (SSE), /api/ask, /api/snapshot, /api/meta, /api/status, /api/transcribe
  llm.py                 Async/sync LLM → SQL (cached) + highlight-grounded streaming summary + Groq Whisper STT
  sql_guard.py           SQL validation + read-only SQLite execution
  parser.py              Rule-based NL parser with file-signature cached lookups
  queries.py             Rule query builders, catalog/snapshot caches, highlights & comparison spread
  db.py                  SQLite connection & file-signature helper
  settings.py            Environment-driven provider configuration
  fetch_daily.py         data.gov.in live AGMARKNET sync
  seed_data.py           Deterministic 21-day demo dataset (924 rows)
  test_stream.py  test_v2.py  test_sync.py
frontend/
  src/App.tsx, App.css, index.css, api.ts
  src/hooks/useSpeech.ts
  src/components/        ChartView, ResultsTable, LotCalculator, Icons
  scripts/verify.mjs     37-check Puppeteer verification suite
docs/
  V2-ROADMAP.md, screenshots, demo.mp4
```

---

## Changelog

- **v2.4.0:** Refined Obsidian Dark & Gallery Light studio themes (with topbar toggle and dark-calibrated charts), balanced top-to-bottom home rhythm, async SSE token streaming + SQL caching, live `Tracked Crops` snapshot tray (`/api/snapshot`), multi-mode **Compare** (`By States` up to 3 states + Swap, and `By Crops`) with **Price spread** metrics, **Wholesale Lot Calculator**, sortable/filterable tables, **Saved Watchlist**, **Share** & **Print/PDF** report, and single-command cross-platform `npm start` launcher.
- **v2.3.0:** Redesigned directory layout, compact centered search bar, coverage metrics, and uniform vertical rhythm across the single-frame home view.
- **v2.2.0:** Multi-series trend and comparison charts, category-wide aggregate query support, persistent commodity and state quick-filter directory, and wholesale quintal-only (`₹/quintal`) policy guidance.
- **v2.1.0:** Streamlined *Indian Mandi Price Portal* single-frame layout and interactive Bar/Line chart switcher.
- **v2.0.0:** Initial V2 release with LLM → SQL read-only guard, deterministic rules fallback, Groq Whisper voice search, multi-turn follow-ups, 21-day trend charts, and `data.gov.in` live sync.
