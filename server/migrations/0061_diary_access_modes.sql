-- Diary access may be protected by an independent password or by the
-- persistent Nuvyn server master key. Existing installations stay protected.
-- Keep the two envelope formats mutually exclusive so Standard Mode cannot
-- retain a usable password-wrapped DEK.

ALTER TABLE diary_access_config RENAME TO diary_access_config_v60;

CREATE TABLE diary_access_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  format_version INTEGER NOT NULL,
  access_mode TEXT NOT NULL CHECK (access_mode IN ('protected', 'standard')),
  kdf_algorithm TEXT,
  kdf_version INTEGER,
  kdf_n INTEGER,
  kdf_r INTEGER,
  kdf_p INTEGER,
  kdf_maxmem INTEGER,
  salt BLOB,
  wrap_algorithm TEXT,
  wrap_version INTEGER,
  wrap_nonce BLOB,
  wrapped_dek BLOB,
  wrap_tag BLOB,
  server_wrap_algorithm TEXT,
  server_wrap_version INTEGER,
  server_wrap_nonce BLOB,
  server_wrapped_dek BLOB,
  server_wrap_tag BLOB,
  vault_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (
    (access_mode = 'protected'
      AND kdf_algorithm IS NOT NULL AND kdf_version IS NOT NULL
      AND kdf_n IS NOT NULL AND kdf_r IS NOT NULL AND kdf_p IS NOT NULL
      AND kdf_maxmem IS NOT NULL AND salt IS NOT NULL
      AND wrap_algorithm IS NOT NULL AND wrap_version IS NOT NULL
      AND wrap_nonce IS NOT NULL AND wrapped_dek IS NOT NULL AND wrap_tag IS NOT NULL
      AND server_wrap_algorithm IS NULL AND server_wrap_version IS NULL
      AND server_wrap_nonce IS NULL AND server_wrapped_dek IS NULL AND server_wrap_tag IS NULL)
    OR
    (access_mode = 'standard'
      AND kdf_algorithm IS NULL AND kdf_version IS NULL
      AND kdf_n IS NULL AND kdf_r IS NULL AND kdf_p IS NULL
      AND kdf_maxmem IS NULL AND salt IS NULL
      AND wrap_algorithm IS NULL AND wrap_version IS NULL
      AND wrap_nonce IS NULL AND wrapped_dek IS NULL AND wrap_tag IS NULL
      AND server_wrap_algorithm IS NOT NULL AND server_wrap_version IS NOT NULL
      AND server_wrap_nonce IS NOT NULL AND server_wrapped_dek IS NOT NULL AND server_wrap_tag IS NOT NULL)
  )
);

INSERT INTO diary_access_config (
  id, format_version, access_mode,
  kdf_algorithm, kdf_version, kdf_n, kdf_r, kdf_p, kdf_maxmem, salt,
  wrap_algorithm, wrap_version, wrap_nonce, wrapped_dek, wrap_tag,
  server_wrap_algorithm, server_wrap_version, server_wrap_nonce,
  server_wrapped_dek, server_wrap_tag, vault_id, created_at, updated_at
)
SELECT
  id, format_version, 'protected',
  kdf_algorithm, kdf_version, kdf_n, kdf_r, kdf_p, kdf_maxmem, salt,
  wrap_algorithm, wrap_version, wrap_nonce, wrapped_dek, wrap_tag,
  NULL, NULL, NULL, NULL, NULL, vault_id, created_at, updated_at
FROM diary_access_config_v60;

DROP TABLE diary_access_config_v60;
