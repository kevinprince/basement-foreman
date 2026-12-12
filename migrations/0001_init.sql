-- Basement renovation tracker schema

CREATE TABLE tasks (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  title           TEXT NOT NULL,
  description     TEXT NOT NULL DEFAULT '',
  status          TEXT NOT NULL DEFAULT 'todo'
                  CHECK (status IN ('todo','in_progress','blocked','done','cancelled')),
  priority        TEXT NOT NULL DEFAULT 'medium'
                  CHECK (priority IN ('low','medium','high','urgent')),
  area            TEXT,              -- room / zone, e.g. "Bathroom", "Rec room"
  trade           TEXT,              -- phase / trade, e.g. "electrical", "drywall"
  assignee        TEXT,              -- "us", a contractor's name, ...
  parent_id       INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
  start_date      TEXT,              -- YYYY-MM-DD
  due_date        TEXT,              -- YYYY-MM-DD
  estimated_hours REAL,
  actual_hours    REAL,
  estimated_cost  REAL,
  actual_cost     REAL,
  blocked_reason  TEXT,
  tags            TEXT NOT NULL DEFAULT '[]',  -- JSON array of strings
  sort_order      INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  completed_at    TEXT
);
CREATE INDEX idx_tasks_status ON tasks(status);
CREATE INDEX idx_tasks_area   ON tasks(area);
CREATE INDEX idx_tasks_parent ON tasks(parent_id);

-- "task_id cannot start until depends_on_id is done"
CREATE TABLE task_dependencies (
  task_id       INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  depends_on_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, depends_on_id),
  CHECK (task_id <> depends_on_id)
);
CREATE INDEX idx_deps_on ON task_dependencies(depends_on_id);

CREATE TABLE notes (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id    INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  author     TEXT NOT NULL DEFAULT 'user',
  body       TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_notes_task ON notes(task_id);

-- Shopping / materials list, optionally tied to a task
CREATE TABLE materials (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  task_id     INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
  quantity    REAL,
  unit        TEXT,
  status      TEXT NOT NULL DEFAULT 'needed'
              CHECK (status IN ('needed','ordered','have','installed','returned')),
  unit_cost   REAL,
  total_cost  REAL,
  vendor      TEXT,
  url         TEXT,
  notes       TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_materials_task ON materials(task_id);

-- Who changed what (you, Claude, another agent)
CREATE TABLE activity (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  actor      TEXT NOT NULL,
  action     TEXT NOT NULL,
  entity     TEXT NOT NULL,   -- task | material | note
  entity_id  INTEGER,
  detail     TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_activity_entity ON activity(entity, entity_id);
