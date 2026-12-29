# Anime Krillion 1v1 — Hybrid External Trivia Backend

Lightweight **Node.js + Express + SQLite** backend powered by the **AniList GraphQL API** so tens of thousands of anime characters, shows, aliases, and live pick counts live **outside** Roblox.

## Setup

```bash
cd anime-krillion-backend
npm install
```

## 1. Bulk-Import Anime Data from AniList

```bash
# Imports 20 pages (~1,000 top anime + up to 25 characters each)
npm run import

# Or import more (e.g. 100 pages = ~5,000 anime + tens of thousands of characters)
node import-anilist.js --pages=100
```

Data is stored locally in `anime_krillion.db` (SQLite WAL mode) with indexed normalized names, nicknames/aliases, global popularity/favourites, and live pick counters.

## 2. Start the API Server

```bash
npm start
```

### Endpoints

- `GET /health` — returns `{ ok, mediaCount, charCount }`.
- `POST /api/check` — body: `{ questionId, category, answer, userId }`.
  - Normalizes punctuation, accents, casing, and nicknames.
  - Validates against the requested anime prompt (with prefix & typo fallback).
  - Increments the live `picks` count in SQLite.
  - Calculates rarity tier (`Common`, `Uncommon`, `Rare`, `Epic`, `Legendary`, `Mythic`) and point score from **both** global AniList obscurity and live player pick rate.

## 3. Connect Roblox Studio

1. Deploy this folder to a host with HTTPS (Render, Railway, Fly.io, VPS, etc.).
2. In Roblox Studio, enable **Game Settings → Security → Allow HTTP Requests**.
3. Open `ServerScriptService.TriviaBackend` and set `API_BASE_URL` to your deployed HTTPS URL.
4. `TriviaBackend` automatically caches popular answers in memory (`CACHE_TTL_SECONDS = 300`), wraps every `HttpService` call in `pcall`, and falls back cleanly to local `TriviaDatabase` if the backend is ever unreachable.
5. Roblox `DataStoreService` stays strictly for player Cash, Wins, Streak, Best Score, owned Custom Chairs, and owned Kill Effects.
