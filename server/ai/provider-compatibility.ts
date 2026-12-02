import type { AiRuntimeConfig } from './settings.js'

export type MiniMaxM31Protocol = 'anthropic' | 'openai'

/**
 * Match only MiniMax's documented first-party M3.1 Flash endpoints. A matching
 * model name behind a compatibility gateway does not prove that gateway
 * preserves MiniMax's private reasoning fields or advertised limits.
 */
export function miniMaxM31Protocol(
  config: Pick<AiRuntimeConfig, 'provider' | 'baseURL' | 'model'>,
): MiniMaxM31Protocol | undefined {
  if (config.model.toLowerCase() !== 'minimax-m3.1-flash' || !config.baseURL) return
  let url: URL
  try {
    url = new URL(config.baseURL)
  } catch {
    return
  }
  if (url.protocol !== 'https:' || url.hostname !== 'api.minimax.io' || url.port
    || url.username || url.password || url.search || url.hash) return
  const path = url.pathname.replace(/\/+$/, '')
  if (config.provider === 'anthropic' && path === '/anthropic') return 'anthropic'
  if (config.provider === 'openai' && path === '/v1') return 'openai'
}
