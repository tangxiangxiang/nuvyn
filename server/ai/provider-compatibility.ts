import { isAiReasoningEffort } from '../../shared/aiProfiles.js'
import { miniMaxM31Protocol } from '../../shared/aiProviderCompatibility.js'
import type { AiRuntimeConfig } from './settings.js'

export { miniMaxM31Protocol }

export function resolveReasoningEffort(config: AiRuntimeConfig, model: string, finance: boolean | 'final-recovery' = false) {
  const protocol = miniMaxM31Protocol({ ...config, model })
  if (!protocol) return { source: 'provider-default' as const }
  // Thinking and visible text share the output cap. Recovery only synthesizes
  // checked facts, so reserve more of that cap for the answer.
  if (finance === 'final-recovery') return { protocol, effort: 'low' as const, source: 'finance-recovery' as const }
  if (model === config.model && isAiReasoningEffort(config.reasoningEffort)) {
    return { protocol, effort: config.reasoningEffort, source: 'profile' as const }
  }
  if (finance) return { protocol, effort: 'medium' as const, source: 'finance-auto' as const }
  return { protocol, source: 'provider-default' as const }
}
