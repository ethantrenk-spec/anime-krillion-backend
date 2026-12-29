const Database = require("better-sqlite3");
const path = require("path");

const DB_PATH = process.env.DB_PATH || path.join(__dirname, "anime_krillion.db");
const db = new Database(DB_PATH);

// Enable WAL mode for fast concurrent reads & live pick-count updates
db.pragma("journal_mode = WAL");
db.pragma("synchronous = NORMAL");

db.exec(`
  CREATE TABLE IF NOT EXISTS media (
    id INTEGER PRIMARY KEY,
    title_romaji TEXT NOT NULL,
    title_english TEXT,
    title_native TEXT,
    norm_romaji TEXT NOT NULL,
    norm_english TEXT,
    synonyms TEXT DEFAULT '[]',
    popularity INTEGER DEFAULT 0,
    favourites INTEGER DEFAULT 0,
    picks INTEGER DEFAULT 0
  );

  CREATE INDEX IF NOT EXISTS idx_media_norm_romaji ON media(norm_romaji);
  CREATE INDEX IF NOT EXISTS idx_media_norm_english ON media(norm_english);

  CREATE TABLE IF NOT EXISTS characters (
    id INTEGER PRIMARY KEY,
    name_full TEXT NOT NULL,
    norm_full TEXT NOT NULL,
    aliases TEXT DEFAULT '[]',
    favourites INTEGER DEFAULT 0,
    picks INTEGER DEFAULT 0
  );

  CREATE INDEX IF NOT EXISTS idx_characters_norm_full ON characters(norm_full);

  CREATE TABLE IF NOT EXISTS character_aliases (
    norm_alias TEXT NOT NULL,
    character_id INTEGER NOT NULL,
    PRIMARY KEY (norm_alias, character_id),
    FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_char_alias_norm ON character_aliases(norm_alias);

  CREATE TABLE IF NOT EXISTS media_characters (
    media_id INTEGER NOT NULL,
    character_id INTEGER NOT NULL,
    PRIMARY KEY (media_id, character_id),
    FOREIGN KEY (media_id) REFERENCES media(id) ON DELETE CASCADE,
    FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_mc_media ON media_characters(media_id);
  CREATE INDEX IF NOT EXISTS idx_mc_char ON media_characters(character_id);

  CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`);

function normalize(str) {
  if (typeof str !== "string") return "";
  return str
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

module.exports = { db, normalize, DB_PATH };
