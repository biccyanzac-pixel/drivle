-- D1 schema for Drivle's leaderboard. It lives in the shared `words-leaderboard` database (the free plan has no D1
-- slot left; Lettrle, Groupyle and Stretchle use it too). Every table here starts with `drivle_`; no other game
-- touches them, and Drivle touches no other table.
--
-- The race is timed by the server: started at /api/start (the player's GO), stopped at /api/finish.

CREATE TABLE IF NOT EXISTS drivle_players (
  id         TEXT PRIMARY KEY,   -- server-generated UUID
  token_hash TEXT NOT NULL,      -- SHA-256 of a server-issued session token
  created_at TEXT NOT NULL
);

-- One row per player per puzzle day, made at the start (the hub counts plays from here: rowid, player_id, day_key,
-- is_late, started_at).
CREATE TABLE IF NOT EXISTS drivle_games (
  player_id    TEXT NOT NULL REFERENCES drivle_players (id),
  day_key      TEXT NOT NULL,                  -- puzzle's UTC day, YYYY-MM-DD
  is_late      INTEGER NOT NULL DEFAULT 0,     -- 1 = started after its day (archive replay), decided by the server
  display_name TEXT NOT NULL,
  finished     INTEGER NOT NULL DEFAULT 0,
  gave_up      INTEGER NOT NULL DEFAULT 0,
  spins        INTEGER NOT NULL DEFAULT 0,     -- spin-outs (client-reported, for show)
  driven       INTEGER NOT NULL DEFAULT 0,     -- metres driven (client-reported, for show)
  ms           INTEGER,                        -- server-timed, start to finish
  started_at   TEXT NOT NULL,
  finished_at  TEXT,
  UNIQUE (player_id, day_key)
);
CREATE INDEX IF NOT EXISTS drivle_games_board ON drivle_games (day_key, is_late, finished, gave_up, ms, finished_at);

-- Per-day counters for the board header and the archive list (keep running totals, don't scan).
CREATE TABLE IF NOT EXISTS drivle_day_stats (
  day_key  TEXT NOT NULL,
  is_late  INTEGER NOT NULL,
  players  INTEGER NOT NULL DEFAULT 0,   -- started
  finished INTEGER NOT NULL DEFAULT 0,   -- reached the finish (not giving up)
  best     INTEGER,                      -- fastest ms
  PRIMARY KEY (day_key, is_late)
);
