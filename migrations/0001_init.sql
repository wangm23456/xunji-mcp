-- Local copy of Xunji reads. Wrangler records applied files in d1_migrations.
-- This file does not create that bookkeeping table.
--
-- body_days is the raw payload for one successfully fetched day, including a day
-- with zero measurements. body_records.type keeps the upstream spelling: waist
-- circumference is `weist`, not `waist`.
-- sync_state is the single-row cursor (recent refresh vs historical backfill).

CREATE TABLE workout_days (
  date TEXT PRIMARY KEY,
  raw_json TEXT NOT NULL,
  fetched_at TEXT NOT NULL
);

-- One row per parent set. Drop-set `items` stay inside workout_days.raw_json.
-- workout_index / exercise_index / set_index are positions in that day's payload.
CREATE TABLE sets (
  date TEXT NOT NULL,
  workout_index INTEGER NOT NULL,
  exercise_index INTEGER NOT NULL,
  exercise TEXT NOT NULL,
  set_index INTEGER NOT NULL,
  weight_kg REAL,
  reps REAL,
  completed INTEGER CHECK (completed IS NULL OR completed IN (0, 1)),
  PRIMARY KEY (date, workout_index, exercise_index, set_index)
);

CREATE TABLE diet_days (
  date TEXT PRIMARY KEY,
  calories REAL,
  protein REAL,
  fat REAL,
  carbs REAL,
  record_count INTEGER NOT NULL,
  raw_json TEXT NOT NULL,
  fetched_at TEXT NOT NULL
);

CREATE TABLE body_days (
  date TEXT PRIMARY KEY,
  raw_json TEXT NOT NULL,
  fetched_at TEXT NOT NULL
);

CREATE TABLE body_records (
  date TEXT NOT NULL,
  seq INTEGER NOT NULL,
  type TEXT NOT NULL,
  value REAL,
  unit TEXT,
  PRIMARY KEY (date, seq)
);

CREATE TABLE sync_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trigger TEXT NOT NULL CHECK (trigger IN ('cron', 'manual')),
  date TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ok', 'partial', 'rate_limited', 'error')),
  error TEXT,
  detail_json TEXT NOT NULL
);

CREATE TABLE sync_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  phase TEXT NOT NULL CHECK (phase IN ('recent', 'backfill')),
  recent_slot INTEGER NOT NULL CHECK (recent_slot >= 0),
  backfill_date TEXT,
  resume_date TEXT,
  resume_phase TEXT CHECK (resume_phase IS NULL OR resume_phase IN ('recent', 'backfill')),
  resume_sources TEXT,
  resume_attempts INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

-- Report generation is a later step. Rows are replaced by type + period start.
CREATE TABLE reports (
  type TEXT NOT NULL CHECK (type IN ('daily', 'weekly', 'monthly')),
  period_start TEXT NOT NULL,
  generated_at TEXT NOT NULL,
  content_json TEXT NOT NULL,
  completeness_json TEXT NOT NULL,
  PRIMARY KEY (type, period_start)
);
