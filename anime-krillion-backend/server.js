const express = require("express");
const { db, normalize } = require("./db");

const app = express();
app.use(express.json());

const PORT = process.env.PORT || 3000;

// Map Roblox questionId/category -> AniList media filter keywords
const QUESTION_MEDIA_FILTERS = {
  naruto_char: ["naruto", "naruto shippuden", "boruto"],
  onepiece_char: ["one piece"],
  dragonball_char: ["dragon ball", "dragon ball z", "dragon ball super", "dragon ball gt"],
  jjk_char: ["jujutsu kaisen"],
  demonslayer_char: ["kimetsu no yaiba", "demon slayer"],
  aot_char: ["shingeki no kyojin", "attack on titan"],
  mha_char: ["boku no hero academia", "my hero academia"],
  bleach_char: ["bleach"],
  jojo_char: ["jojo", "bizarre adventure"],
  csm_char: ["chainsaw man"],
  sololeveling_char: ["solo leveling"],
  fma_char: ["fullmetal alchemist"],
  blackclover_char: ["black clover"],
  ghibli_movies: ["spirited away", "totoro", "mononoke", "howl", "ponyo", "kiki", "laputa"],
  tokyoghoul_char: ["tokyo ghoul"],
  fairytail_char: ["fairy tail"],
  bluelock_char: ["blue lock"],
  haikyuu_char: ["haikyuu", "haikyu"],
  opm_char: ["one punch man"],
  hxh_char: ["hunter x hunter"],
};

// Classic 6-tier scoring system (no percents!)
const TIER_POINTS = {
  Common: 100,
  Uncommon: 200,
  Rare: 350,
  Epic: 550,
  Legendary: 850,
  Mythic: 1250,
};

/**
 * Computes rarity tier & points combining:
 *  - Global obscurity (AniList favourites / popularity)
 *  - Live player pick rate (how many times this answer was picked in our game)
 */
function calculateTier(globalPopularity, livePicks, isAnimeTitle = false) {
  // Base obscurity score: 0 (mega-popular) -> 100 (super obscure)
  const pop = Math.max(0, Number(globalPopularity) || 0);
  let obscurity;
  if (isAnimeTitle) {
    // Anime popularity typically ranges 1,000 - 800,000+
    if (pop >= 300000) obscurity = 10;
    else if (pop >= 150000) obscurity = 30;
    else if (pop >= 70000) obscurity = 50;
    else if (pop >= 25000) obscurity = 70;
    else if (pop >= 8000) obscurity = 86;
    else obscurity = 96;
  } else {
    // Character favourites typically range 0 - 80,000+
    if (pop >= 25000) obscurity = 10;
    else if (pop >= 8000) obscurity = 30;
    else if (pop >= 2500) obscurity = 50;
    else if (pop >= 700) obscurity = 70;
    else if (pop >= 150) obscurity = 86;
    else obscurity = 96;
  }

  // Live pick penalty: popular answers in our game drop toward Common
  const pickPenalty = Math.min(40, Math.floor(Math.log2(1 + (livePicks || 0)) * 7));
  const finalScore = Math.max(0, obscurity - pickPenalty);

  let tier = "Common";
  if (finalScore >= 90) tier = "Mythic";
  else if (finalScore >= 75) tier = "Legendary";
  else if (finalScore >= 58) tier = "Epic";
  else if (finalScore >= 40) tier = "Rare";
  else if (finalScore >= 22) tier = "Uncommon";

  // Small live-pick variance inside the tier
  const bonus = Math.max(0, Math.min(40, Math.round((finalScore % 15) * 2)));
  return {
    tier,
    points: TIER_POINTS[tier] + bonus,
  };
}

// Fast Levenshtein distance for typo tolerance (small strings)
function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const dp = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = 0; i <= a.length; i++) dp[i][0] = i;
  for (let j = 0; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[a.length][b.length];
}

// SQL helpers
const findCharExact = db.prepare(`
  SELECT c.id, c.name_full, c.favourites, c.picks
  FROM character_aliases a
  JOIN characters c ON c.id = a.character_id
  WHERE a.norm_alias = ?
  ORDER BY c.favourites DESC
  LIMIT 1
`);

const findCharPrefix = db.prepare(`
  SELECT c.id, c.name_full, c.favourites, c.picks
  FROM characters c
  WHERE c.norm_full LIKE ?
  ORDER BY c.favourites DESC
  LIMIT 1
`);

const findCharInMediaExact = db.prepare(`
  SELECT c.id, c.name_full, c.favourites, c.picks
  FROM character_aliases a
  JOIN characters c ON c.id = a.character_id
  JOIN media_characters mc ON mc.character_id = c.id
  JOIN media m ON m.id = mc.media_id
  WHERE a.norm_alias = ? AND (m.norm_romaji LIKE ? OR m.norm_english LIKE ?)
  ORDER BY c.favourites DESC
  LIMIT 1
`);

const findMediaExact = db.prepare(`
  SELECT id, title_english, title_romaji, popularity, picks
  FROM media
  WHERE norm_english = ? OR norm_romaji = ?
  ORDER BY popularity DESC
  LIMIT 1
`);

const findMediaPrefix = db.prepare(`
  SELECT id, title_english, title_romaji, popularity, picks
  FROM media
  WHERE norm_english LIKE ? OR norm_romaji LIKE ?
  ORDER BY popularity DESC
  LIMIT 1
`);

const incCharPick = db.prepare(`UPDATE characters SET picks = picks + 1 WHERE id = ?`);
const incMediaPick = db.prepare(`UPDATE media SET picks = picks + 1 WHERE id = ?`);

app.get("/health", (_req, res) => {
  const mediaCount = db.prepare("SELECT COUNT(*) AS c FROM media").get().c;
  const charCount = db.prepare("SELECT COUNT(*) AS c FROM characters").get().c;
  res.json({ ok: true, mediaCount, charCount });
});

app.post("/api/check", (req, res) => {
  const { questionId = "any_anime_char", answer = "" } = req.body || {};
  console.log(`[CHECK] q=${questionId} answer="${answer}"`);
  const norm = normalize(answer);
  if (norm.length < 2) {
    return res.json({ valid: false });
  }

  // Case 1: Anime series title prompt
  if (questionId === "anime_titles") {
    let media = findMediaExact.get(norm, norm) || findMediaPrefix.get(`${norm}%`, `${norm}%`);
    if (!media) {
      return res.json({ valid: false });
    }
    incMediaPick.run(media.id);
    const updatedPicks = (media.picks || 0) + 1;
    const { tier, points } = calculateTier(media.popularity, updatedPicks, true);
    return res.json({
      valid: true,
      name: media.title_english || media.title_romaji,
      tier,
      points,
      picks: updatedPicks,
    });
  }

  // Case 2: Specific franchise character prompt
  const mediaFilters = QUESTION_MEDIA_FILTERS[questionId];
  let charRow = null;

  if (mediaFilters && mediaFilters.length > 0) {
    for (const kw of mediaFilters) {
      const pattern = `%${kw}%`;
      charRow = findCharInMediaExact.get(norm, pattern, pattern);
      if (charRow) break;
    }
  } else {
    // General prompt (e.g., any_anime_char, anime_villains, sword_users)
    charRow = findCharExact.get(norm) || (norm.length >= 3 ? findCharPrefix.get(`${norm}%`) : null);
  }

  // Fuzzy fallback for small spelling typos on exact prompt match
  if (!charRow && !mediaFilters && norm.length >= 4) {
    const firstPrefix = `${norm.slice(0, 2)}%`;
    const candidates = db
      .prepare("SELECT id, name_full, norm_full, favourites, picks FROM characters WHERE norm_full LIKE ? ORDER BY favourites DESC LIMIT 40")
      .all(firstPrefix);
    let bestDist = 3; // allow max edit distance of 2
    for (const c of candidates) {
      const d = levenshtein(norm, c.norm_full);
      if (d < bestDist) {
        bestDist = d;
        charRow = c;
      }
    }
  }

  if (!charRow) {
    return res.json({ valid: false });
  }

  incCharPick.run(charRow.id);
  const updatedPicks = (charRow.picks || 0) + 1;
  const { tier, points } = calculateTier(charRow.favourites, updatedPicks, false);

  return res.json({
    valid: true,
    name: charRow.name_full,
    tier,
    points,
    picks: updatedPicks,
  });
});

app.listen(PORT, () => {
  console.log(`Anime Krillion 1v1 Backend listening on http://localhost:${PORT}`);

  // On fresh cloud deploys (like Render), auto-populate AniList data in the background if DB is empty
  const charCount = db.prepare("SELECT COUNT(*) AS c FROM characters").get().c;
  if (charCount === 0) {
    const pages = parseInt(process.env.AUTO_IMPORT_PAGES || "20", 10);
    console.log(`Database is empty — starting background AniList import (${pages} pages)...`);
    const { spawn } = require("child_process");
    const child = spawn(process.execPath, ["import-anilist.js", `--pages=${pages}`], {
      cwd: __dirname,
      stdio: "inherit",
    });
    child.on("close", (code) => {
      console.log(`Background AniList import finished (exit code ${code}).`);
    });
  } else {
    console.log(`Loaded existing DB with ${charCount} characters.`);
  }
});
