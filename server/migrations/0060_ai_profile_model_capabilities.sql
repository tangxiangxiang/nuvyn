ALTER TABLE ai_profiles ADD COLUMN context_window_tokens INTEGER
  CHECK (context_window_tokens BETWEEN 16384 AND 4000000);
ALTER TABLE ai_profiles ADD COLUMN max_output_tokens INTEGER
  CHECK (max_output_tokens BETWEEN 256 AND 262144);
