-- Existing rows have no persisted provenance. Do not infer it from timestamps
-- or scenes. New native creations and standalone imports record their source.
ALTER TABLE boards ADD COLUMN creation_source TEXT
  CHECK (creation_source IN ('native', 'imported-scene'));
