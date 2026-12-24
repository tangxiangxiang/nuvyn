-- Retain the three active projects already displayed on Home.
-- Ended projects keep their pin preference; only excess active pins change.
UPDATE projects SET pinned = 0
WHERE status = 'active' AND pinned = 1 AND id NOT IN (
  SELECT id FROM projects WHERE status = 'active' AND pinned = 1
  ORDER BY updated_at DESC, id LIMIT 3
);
