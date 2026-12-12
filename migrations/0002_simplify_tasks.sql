-- Simplify tasks: no dates, hours, tags, manual ordering, priority or assignee.
ALTER TABLE tasks DROP COLUMN start_date;
ALTER TABLE tasks DROP COLUMN due_date;
ALTER TABLE tasks DROP COLUMN estimated_hours;
ALTER TABLE tasks DROP COLUMN actual_hours;
ALTER TABLE tasks DROP COLUMN tags;
ALTER TABLE tasks DROP COLUMN sort_order;
-- Everything gets done, by us: no priority or assignee.
ALTER TABLE tasks DROP COLUMN priority;
ALTER TABLE tasks DROP COLUMN assignee;
