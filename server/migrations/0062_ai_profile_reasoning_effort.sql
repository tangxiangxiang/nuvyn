ALTER TABLE ai_profiles ADD COLUMN reasoning_effort TEXT
  CHECK (reasoning_effort IN ('low', 'medium', 'high', 'xhigh', 'max'));
