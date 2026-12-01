-- Clinical simulator: stations (with their stored answer bank) and the page.
-- Applied by `npm run db:create-new`; this file is the reversible SQL
-- equivalent. New tables only, nothing existing changes.

-- UP
CREATE TABLE IF NOT EXISTS simulator_stations (
  id VARCHAR(40) PRIMARY KEY,
  title VARCHAR(255) NOT NULL,
  data JSONB NOT NULL,
  bank JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS simulator_pages (
  id SERIAL PRIMARY KEY,
  html TEXT NOT NULL,
  station_count INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

-- DOWN
DROP TABLE IF EXISTS simulator_pages;
DROP TABLE IF EXISTS simulator_stations;
