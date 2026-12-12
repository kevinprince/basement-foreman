-- Photos (files live in R2; this is the index)
CREATE TABLE photos (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  r2_key       TEXT NOT NULL UNIQUE,
  content_type TEXT NOT NULL,
  size         INTEGER NOT NULL,
  width        INTEGER,
  height       INTEGER,
  caption      TEXT NOT NULL DEFAULT '',
  area         TEXT,
  task_id      INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
  fixture_id   INTEGER REFERENCES fixtures(id) ON DELETE SET NULL,
  author       TEXT NOT NULL DEFAULT 'user',
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_photos_task ON photos(task_id);
CREATE INDEX idx_photos_fixture ON photos(fixture_id);
CREATE INDEX idx_photos_area ON photos(area);
