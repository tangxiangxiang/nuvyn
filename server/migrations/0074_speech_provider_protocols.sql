ALTER TABLE speech_profiles RENAME TO speech_profiles_v73;

CREATE TABLE speech_profiles (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('minimax', 'openai')),
  encrypted_api_key TEXT NOT NULL DEFAULT '',
  base_url TEXT NOT NULL,
  tts_model TEXT,
  tts_voice TEXT,
  asr_model TEXT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK ((tts_model IS NULL) = (tts_voice IS NULL))
);

INSERT INTO speech_profiles (id, name, provider, encrypted_api_key, base_url, tts_model, tts_voice,
  asr_model, version, created_at, updated_at)
SELECT id, name, provider, encrypted_api_key, base_url, tts_model, tts_voice,
  asr_model, version, created_at, updated_at
FROM speech_profiles_v73;

DROP TABLE speech_profiles_v73;
