/**
 * Bulk-imports popular & obscure anime series + characters from the AniList GraphQL API into SQLite.
 *
 * Usage:
 *   node import-anilist.js               (defaults to 20 pages = ~1,000 top anime + their characters)
 *   PAGES=100 node import-anilist.js     (imports ~5,000 anime + tens of thousands of characters)
 *   node import-anilist.js --pages=50
 */

const { db, normalize } = require("./db");

const ANILIST_URL = "https://graphql.anilist.co";
const DEFAULT_PAGES = 20;
const PER_PAGE = 50;
const DELAY_MS = 750; // Respect AniList rate limit (~90 req/min)

const pagesArg = process.argv.find((a) => a.startsWith("--pages="));
const MAX_PAGES = pagesArg
  ? Math.max(1, parseInt(pagesArg.split("=")[1], 10) || DEFAULT_PAGES)
  : Math.max(1, parseInt(process.env.PAGES, 10) || DEFAULT_PAGES);

const QUERY = `
query ($page: Int, $perPage: Int) {
  Page(page: $page, perPage: $perPage) {
    pageInfo {
      hasNextPage
    }
    media(type: ANIME, sort: POPULARITY_DESC) {
      id
      popularity
      favourites
      title {
        romaji
        english
        native
      }
      synonyms
      characters(sort: FAVOURITES_DESC, perPage: 25) {
        nodes {
          id
          favourites
          name {
            full
            alternative
          }
        }
      }
    }
  }
}
`;

const upsertMedia = db.prepare(`
  INSERT INTO media (id, title_romaji, title_english, title_native, norm_romaji, norm_english, synonyms, popularity, favourites)
  VALUES (@id, @title_romaji, @title_english, @title_native, @norm_romaji, @norm_english, @synonyms, @popularity, @favourites)
  ON CONFLICT(id) DO UPDATE SET
    title_romaji = excluded.title_romaji,
    title_english = excluded.title_english,
    title_native = excluded.title_native,
    norm_romaji = excluded.norm_romaji,
    norm_english = excluded.norm_english,
    synonyms = excluded.synonyms,
    popularity = excluded.popularity,
    favourites = excluded.favourites
`);

const upsertCharacter = db.prepare(`
  INSERT INTO characters (id, name_full, norm_full, aliases, favourites)
  VALUES (@id, @name_full, @norm_full, @aliases, @favourites)
  ON CONFLICT(id) DO UPDATE SET
    name_full = excluded.name_full,
    norm_full = excluded.norm_full,
    aliases = excluded.aliases,
    favourites = excluded.favourites
`);

const insertAlias = db.prepare(`
  INSERT OR IGNORE INTO character_aliases (norm_alias, character_id)
  VALUES (?, ?)
`);

const linkMediaChar = db.prepare(`
  INSERT OR IGNORE INTO media_characters (media_id, character_id)
  VALUES (?, ?)
`);

const saveBatch = db.transaction((mediaList) => {
  let charCount = 0;
  for (const m of mediaList) {
    const romaji = m.title?.romaji || m.title?.english || "Unknown";
    const english = m.title?.english || romaji;
    const normSynonyms = Array.isArray(m.synonyms)
      ? m.synonyms.map((s) => normalize(s)).filter((s) => s.length >= 2)
      : [];

    upsertMedia.run({
      id: m.id,
      title_romaji: romaji,
      title_english: english,
      title_native: m.title?.native || null,
      norm_romaji: normalize(romaji),
      norm_english: normalize(english),
      synonyms: JSON.stringify(normSynonyms),
      popularity: m.popularity || 0,
      favourites: m.favourites || 0,
    });

    const chars = m.characters?.nodes || [];
    for (const c of chars) {
      if (!c?.name?.full) continue;
      const full = c.name.full.trim();
      const normFull = normalize(full);
      if (normFull.length < 2) continue;

      const aliasSet = new Set();
      aliasSet.add(normFull);

      // Add first/last name tokens as convenient aliases (e.g. "Naruto" for "Naruto Uzumaki")
      const parts = normFull.split(" ").filter((p) => p.length >= 3);
      for (const p of parts) {
        aliasSet.add(p);
      }

      // Add AniList alternative names/nicknames
      if (Array.isArray(c.name.alternative)) {
        for (const alt of c.name.alternative) {
          const na = normalize(alt);
          if (na.length >= 2) aliasSet.add(na);
        }
      }

      const aliasList = Array.from(aliasSet);
      upsertCharacter.run({
        id: c.id,
        name_full: full,
        norm_full: normFull,
        aliases: JSON.stringify(aliasList),
        favourites: c.favourites || 0,
      });

      for (const a of aliasList) {
        insertAlias.run(a, c.id);
      }
      linkMediaChar.run(m.id, c.id);
      charCount++;
    }
  }
  return charCount;
});

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchPage(page) {
  const res = await fetch(ANILIST_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      query: QUERY,
      variables: { page, perPage: PER_PAGE },
    }),
  });

  if (res.status === 429) {
    const retryAfter = parseInt(res.headers.get("retry-after") || "10", 10);
    console.warn(`Rate limited on page ${page}. Waiting ${retryAfter}s...`);
    await sleep(retryAfter * 1000);
    return fetchPage(page);
  }

  if (!res.ok) {
    throw new Error(`AniList HTTP ${res.status}: ${await res.text()}`);
  }
  return res.json();
}

async function main() {
  console.log(`Starting AniList bulk import: up to ${MAX_PAGES} pages (${MAX_PAGES * PER_PAGE} anime)...`);
  let totalAnime = 0;
  let totalChars = 0;

  for (let page = 1; page <= MAX_PAGES; page++) {
    try {
      const json = await fetchPage(page);
      const data = json?.data?.Page;
      const media = data?.media || [];
      if (media.length === 0) break;

      const addedChars = saveBatch(media);
      totalAnime += media.length;
      totalChars += addedChars;
      console.log(`[Page ${page}/${MAX_PAGES}] Imported ${media.length} anime (${addedChars} character links).`);

      if (!data.pageInfo?.hasNextPage) break;
      await sleep(DELAY_MS);
    } catch (err) {
      console.error(`Error on page ${page}:`, err.message);
      await sleep(2500);
    }
  }

  const uniqueMedia = db.prepare("SELECT COUNT(*) AS c FROM media").get().c;
  const uniqueChars = db.prepare("SELECT COUNT(*) AS c FROM characters").get().c;
  console.log(`\nDone! DB now holds ${uniqueMedia} unique anime and ${uniqueChars} unique characters.`);
}

main();
