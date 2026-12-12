-- Physical items to check off room by room: outlets, switches, lights, detectors, registers...
CREATE TABLE fixtures (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  area       TEXT NOT NULL,
  type       TEXT NOT NULL,              -- outlet, switch, light, smoke/CO alarm, ...
  location   TEXT NOT NULL DEFAULT '',   -- "north wall by couch", "#3"
  rough_in   INTEGER NOT NULL DEFAULT 0 CHECK (rough_in IN (0,1)),
  inspected  INTEGER NOT NULL DEFAULT 0 CHECK (inspected IN (0,1)),
  finished   INTEGER NOT NULL DEFAULT 0 CHECK (finished IN (0,1)),
  note       TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_fixtures_area ON fixtures(area, type);
