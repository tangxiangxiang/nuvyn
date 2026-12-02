import { isAiReasoningEffort } from '../../shared/aiProfiles.js'
import { miniMaxM31Protocol } from '../../shared/aiProviderCompatibility.js'
import type { AiRuntimeConfig } from './settings.js'

export { miniMaxM31Protocol }

export function resolveReasoningEffort(config: AiRuntimeConfig, model: string, finance = false) {
  const protocol = miniMaxM31Protocol({ ...config, model })
  if (!protocol) return { source: 'provider-default' as const }
  if (model === config.model && isAiReasoningEffort(config.reasoningEffort)) {
    return { protocol, effort: config.reasoningEffort, source: 'profile' as const }
  }
  if (finance) return { protocol, effort: 'medium' as const, source: 'finance-auto' as const }
  return { protocol, source: 'provider-default' as const }
}
