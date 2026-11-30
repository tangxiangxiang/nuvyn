import type { LedgerAccount } from './domain.js'

const sensitiveFinanceText = [
  /(?:\d[\s-]?){13,}/u,
  /\b(?:api[ _-]?key|password|passcode|access[ _-]?token|private[ _-]?key|client[ _-]?secret|secret|cvv)\b\s*(?:is\s|[:=：])\s*\S/iu,
  /(?:密码|验证码|银行卡号|卡号|安全码|密钥|令牌)\s*(?:是|为|[:=：])?\s*\S/u,
  /\b(?:Bearer\s+[\w.-]+|(?:sk|rk|gh[pousr]|github_pat|xox[baprs])[-_][\w-]{12,}|(?:AKIA|ASIA)[A-Z0-9]{16})\b/u,
  /-----BEGIN [^-]+PRIVATE KEY-----|\w+:\/\/[^\s/@]+:[^\s/@]+@/u,
]

export function createFinanceTextPolicy(accounts: Iterable<LedgerAccount>, providerCredential?: string) {
  const cardNumbers = [...accounts].flatMap(({ cardNumber }) => {
    const digits = cardNumber?.replace(/[\s-]/gu, '')
    return digits ? [digits] : []
  })

  function canDisclose(value: string): boolean {
    if (providerCredential && value.includes(providerCredential)) return false
    if (sensitiveFinanceText.some((pattern) => pattern.test(value))) return false
    if (cardNumbers.length === 0) return true
    const compact = value.replace(/[\s-]/gu, '')
    return !cardNumbers.some((number) => compact.includes(number))
  }

  function label(value: string): string {
    return canDisclose(value) ? value.slice(0, 80) : '[redacted]'
  }

  return { canDisclose, label }
}

export type FinanceTextPolicy = ReturnType<typeof createFinanceTextPolicy>
