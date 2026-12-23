-- All Board creations in Nuvyn count equally. Keep v83 readable for existing
-- databases and packages, then discard only its redundant provenance column.
ALTER TABLE boards DROP COLUMN creation_source;
