-- Locally assigned project import provenance belongs to the stable Note row.
-- Keep it nullable for existing Notes and legacy recovery snapshots.
ALTER TABLE documents ADD COLUMN note_bundle_origin TEXT;
