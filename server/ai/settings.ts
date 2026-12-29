// Profile-aware settings entry point. Credentials and legacy slots are owned by
// settingsStorage, which must not import profiles or this module.
import type { Database as DatabaseT } from 'better-sqlite3'
import { activeProfileRuntime, profilesImported, saveLegacyProfile, clearLegacyProfileKey, legacySettingsSnapshot } from './profiles.js'
import {
  readLegacyAiSettings, saveLegacyAiSettings, clearLegacyAiApiKey, getLegacyAiCredentialStatus,
  type StoredAiSettings, type SaveAiSettingsInput, type Provider,
  type AiCredentialStatus, type AiRuntimeConfig, type AiSettingsView,
} from './settingsStorage.js'

export {
  SUPPORTED_PROVIDERS, AiKeyConfigurationError, AiSettingsValidationError,
  DEFAULT_ANTHROPIC_MODEL, DEFAULT_OPENAI_MODEL, MAX_AI_API_KEY_LENGTH, MAX_AI_BASE_URL_LENGTH, MAX_AI_MODEL_LENGTH,
  normalizeOpenAiBaseURL, resolveExistingMasterKey, assertStoredMasterKeyCompatibility, resolveOrCreateMasterKey,
  readStoredAiSettingsReadOnly,
} from './settingsStorage.js'
export type {
  Provider, AiSettingsSource, StoredProviderConfig, StoredAiSettings, AiRuntimeConfig, AiSettingsView,
  AiCredentialStatus, AiKeyConfigurationCode, AiCompatibilityCode, AiErrorCode, SaveAiSettingsInput,
} from './settingsStorage.js'

export function readStoredAiSettings(db: DatabaseT): StoredAiSettings {
  if (profilesImported(db)) return legacySettingsSnapshot(db)
  return readLegacyAiSettings(db)
}

export function saveAiSettings(db: DatabaseT, input: SaveAiSettingsInput): StoredAiSettings {
  if (profilesImported(db)) {
    // Validate the old slot-shaped response before any mutation. With multiple
    // same-protocol profiles that shape is ambiguous even when the default is known.
    legacySettingsSnapshot(db)
    saveLegacyProfile(db, input)
    return legacySettingsSnapshot(db)
  }
  // Read/migrate before changing the active provider, so a bad master key
  // cannot leave a partially applied settings update behind.
  const current = readStoredAiSettings(db)
  saveLegacyAiSettings(db, input, current)
  return readStoredAiSettings(db)
}

/**
 * Explicitly forget exactly one provider credential. This is intentionally a
 * raw row deletion: recovery must remain possible even when no master key is
 * available to decrypt another provider's credential (or this one).
 */
export function clearAiApiKey(
  db: DatabaseT,
  provider?: Provider,
): { cleared: true; provider: Provider } {
  if (profilesImported(db)) return clearLegacyProfileKey(db, provider)
  return clearLegacyAiApiKey(db, provider)
}

/**
 * Read non-sensitive credential metadata without resolving or decrypting a
 * master key. This lets the settings UI offer a provider-specific recovery
 * action after a master-key-required response.
 */
export function getAiCredentialStatus(db: DatabaseT): AiCredentialStatus {
  if (profilesImported(db)) {
    const stored = legacySettingsSnapshot(db, false)
    return { provider: stored.provider, providers: {
      anthropic: { stored: Boolean(stored.anthropic.apiKey) },
      openai: { stored: Boolean(stored.openai.apiKey) },
    } }
  }
  return getLegacyAiCredentialStatus(db)
}

export function maskKey(key: string): string {
  if (!key) return ''
  if (key.length <= 16) return '••••••••'
  return `${key.slice(0, 8)}...${key.slice(-8)}`
}

export function getAiRuntimeConfig(db: DatabaseT): AiRuntimeConfig {
  return activeProfileRuntime(db)
}

export function getAiSettingsView(db: DatabaseT): AiSettingsView {
  const active = getAiRuntimeConfig(db)
  return {
    provider: active.provider,
    configured: Boolean(active.apiKey),
    source: active.apiKey ? 'db' : 'none',
    maskedKey: maskKey(active.apiKey ?? ''),
    baseURL: active.baseURL ?? '',
    model: active.model,
  }
}
