import type { AiProvider } from './aiProfiles.js'

export type MiniMaxM31Protocol = 'anthropic' | 'openai'

/**
 * Match only MiniMax's documented first-party M3.1 Flash endpoints. A matching
 * model name behind a compatibility gateway does not prove that gateway
 * preserves MiniMax's private reasoning fields or advertised limits.
 */
export function miniMaxM31Protocol(
  config: { provider: AiProvider; baseURL?: string; model: string },
): MiniMaxM31Protocol | undefined {
  if (config.model.trim().toLowerCase() !== 'minimax-m3.1-flash' || !config.baseURL) return
  let url: URL
  try {
    url = new URL(config.baseURL.trim())
  } catch {
    return
  }
  if (url.protocol !== 'https:' || (url.hostname !== 'api.minimax.io' && url.hostname !== 'api.minimax.cn') || url.port
    || url.username || url.password || url.search || url.hash) return
  const path = url.pathname.replace(/\/+$/, '')
  if (config.provider === 'anthropic' && path === '/anthropic') return 'anthropic'
  if (config.provider === 'openai' && path === '/v1') return 'openai'
}
